import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const MAX_OUTPUT_BYTES = 1024 * 1024;
const FORCE_KILL_DELAY_MS = 2_000;
/** How long to wait for output after the shell exits but a child lives on. */
const OUTPUT_DRAIN_MS = 1_000;
const TEMP_PREFIX = "agentlink-held-secret-";
/** The prefix followed by the six characters mkdtemp adds. */
const TEMP_NAME_PATTERN = /^agentlink-held-secret-[A-Za-z0-9]{6}$/;
/** Longer than any command may run, so a live command's file is never swept. */
const STALE_TEMP_MS = 60 * 60 * 1000;

/** How a command receives a secret. */
export type PrivateCommandInput =
  | { readonly as: "stdin"; readonly value: string }
  | { readonly as: "env"; readonly envName: string; readonly value: string }
  /** `envName` holds the path of a temporary file only this user can read. */
  | { readonly as: "file"; readonly envName: string; readonly value: string };

export interface PrivateCommandRequest {
  readonly command: string;
  readonly cwd: string;
  readonly inputs: readonly PrivateCommandInput[];
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
}

/** Raw output. The caller must mask it before anything else sees it. */
export interface PrivateCommandResult {
  /** False when the command never ran, so it cannot have received anything. */
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Output was cut short, possibly part-way through a secret. */
  readonly truncated: boolean;
  readonly timedOut: boolean;
  readonly cancelled: boolean;
}

/**
 * Runs a shell command in its own process with no terminal, so its input and
 * output never reach a shared terminal, its scrollback or a saved log.
 */
export async function runPrivateCommand(
  request: PrivateCommandRequest,
): Promise<PrivateCommandResult> {
  const env = privateEnvironment(request.env ?? process.env);
  let stdin = "";
  let tempDirectory: string | undefined;
  try {
    for (const [index, input] of request.inputs.entries()) {
      if (input.as === "stdin") {
        stdin = input.value;
      } else if (input.as === "env") {
        setVariable(env, input.envName, input.value);
      } else {
        // mkdtemp creates a directory only this user can open.
        tempDirectory ??= await fs.mkdtemp(path.join(os.tmpdir(), TEMP_PREFIX));
        const filePath = path.join(tempDirectory, `secret-${index}`);
        await fs.writeFile(filePath, input.value, { mode: 0o600, flag: "wx" });
        setVariable(env, input.envName, filePath);
      }
    }
    return await execute(request, env, stdin);
  } finally {
    if (tempDirectory) {
      // A failed removal must not hide whether the command succeeded;
      // removeStalePrivateCommandFiles tries again later.
      await fs
        .rm(tempDirectory, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }
}

/** Removes secret files left behind if the host stopped during a command. */
export async function removeStalePrivateCommandFiles(
  directory = os.tmpdir(),
): Promise<void> {
  const names = await fs.readdir(directory).catch(() => []);
  for (const name of names) {
    if (!TEMP_NAME_PATTERN.test(name)) continue;
    const target = path.join(directory, name);
    const stats = await fs.lstat(target).catch(() => undefined);
    if (
      stats?.isDirectory() &&
      (process.getuid === undefined || stats.uid === process.getuid()) &&
      Date.now() - stats.mtimeMs > STALE_TEMP_MS
    ) {
      await fs
        .rm(target, { recursive: true, force: true })
        .catch(() => undefined);
    }
  }
}

/** The host's environment without the variables that reconfigure Electron. */
function privateEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([name]) => !/^(?:ELECTRON_|VSCODE_)/.test(name),
    ),
  );
}

/** Windows ignores case in names, so an inherited `key` could win over `KEY`. */
function setVariable(
  env: NodeJS.ProcessEnv,
  name: string,
  value: string,
): void {
  if (process.platform === "win32") {
    for (const existing of Object.keys(env)) {
      if (existing.toUpperCase() === name.toUpperCase()) delete env[existing];
    }
  }
  env[name] = value;
}

function shellInvocation(
  command: string,
  env: NodeJS.ProcessEnv,
): { file: string; args: string[] } {
  if (process.platform === "win32") {
    return {
      file: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", command],
    };
  }
  const shell = env.SHELL ?? "";
  return {
    file: /\/(?:ba|z|da)?sh$/.test(shell) ? shell : "/bin/sh",
    args: ["-c", command],
  };
}

function execute(
  request: PrivateCommandRequest,
  env: NodeJS.ProcessEnv,
  stdin: string,
): Promise<PrivateCommandResult> {
  const { signal } = request;
  const stdout = new OutputBuffer();
  const stderr = new OutputBuffer();
  if (signal?.aborted) {
    return Promise.resolve({
      started: false,
      exitCode: null,
      stdout: "",
      stderr: "",
      truncated: false,
      timedOut: false,
      cancelled: true,
    });
  }
  return new Promise((resolve) => {
    const posix = process.platform !== "win32";
    const { file, args } = shellInvocation(request.command, env);
    const child = spawn(file, args, {
      cwd: request.cwd,
      env,
      // A process group, so stopping the shell also stops what it started.
      detached: posix,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let started = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let forceKill: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;

    const kill = (killSignal: NodeJS.Signals) => {
      try {
        if (!child.pid) return;
        if (posix) {
          process.kill(-child.pid, killSignal);
        } else {
          // Ending PowerShell alone would leave the program it started running.
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          })
            .on("error", () => child.kill())
            .on("exit", (code) => {
              if (code !== 0) child.kill();
            });
        }
      } catch {
        // The process has already gone.
      }
    };
    const stop = () => {
      kill("SIGTERM");
      forceKill ??= setTimeout(() => kill("SIGKILL"), FORCE_KILL_DELAY_MS);
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, request.timeoutMs);
    const abort = () => {
      cancelled = true;
      stop();
    };
    signal?.addEventListener("abort", abort, { once: true });

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(forceKill);
      clearTimeout(drain);
      signal?.removeEventListener("abort", abort);
      if (timedOut || cancelled) kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        started,
        exitCode,
        stdout: stdout.text(),
        stderr: stderr.text(),
        truncated: stdout.truncated || stderr.truncated,
        timedOut,
        cancelled,
      });
    };

    child.stdout.on("data", (chunk: Buffer) => stdout.append(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));
    child.once("spawn", () => {
      started = true;
    });
    child.once("error", () => finish(null));
    child.once("exit", (exitCode) => {
      drain = setTimeout(() => {
        // Nothing the command started should outlive it holding a secret.
        kill("SIGKILL");
        finish(exitCode);
      }, OUTPUT_DRAIN_MS);
    });
    child.once("close", (exitCode) => finish(exitCode));
    // A command may exit without reading its input; its exit code decides.
    child.stdin.on("error", () => undefined);
    child.stdin.end(stdin);
  });
}

class OutputBuffer {
  private readonly chunks: Buffer[] = [];
  private size = 0;
  truncated = false;

  append(chunk: Buffer): void {
    const remaining = MAX_OUTPUT_BYTES - this.size;
    if (chunk.length > remaining) this.truncated = true;
    if (remaining <= 0) return;
    this.chunks.push(chunk.subarray(0, remaining));
    this.size += Math.min(chunk.length, remaining);
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}
