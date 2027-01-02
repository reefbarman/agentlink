import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  removeStalePrivateCommandFiles,
  runPrivateCommand,
  type PrivateCommandInput,
} from "./privateCommand.js";

const VALUE = "synthetic $(echo no) 'quoted' value\nsecond line";

// Commands use POSIX shell syntax.
describe.skipIf(process.platform === "win32")("runPrivateCommand", () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), "private-command-test-"));
  });
  afterEach(() => fs.rm(cwd, { recursive: true, force: true }));

  const run = (
    command: string,
    inputs: PrivateCommandInput[] = [],
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ) =>
    runPrivateCommand({
      command,
      cwd,
      inputs,
      timeoutMs: options.timeoutMs ?? 20_000,
      ...(options.signal ? { signal: options.signal } : {}),
    });

  it("delivers the exact value through stdin", async () => {
    const result = await run("cat > received", [{ as: "stdin", value: VALUE }]);
    expect(result).toMatchObject({ started: true, exitCode: 0, stdout: "" });
    expect(await fs.readFile(path.join(cwd, "received"), "utf8")).toBe(VALUE);
  });

  it("delivers the exact value through an environment variable", async () => {
    await run('printf %s "$TOKEN" > received', [
      { as: "env", envName: "TOKEN", value: VALUE },
    ]);
    expect(await fs.readFile(path.join(cwd, "received"), "utf8")).toBe(VALUE);
    expect(process.env.TOKEN).toBeUndefined();
  });

  it("delivers a private temporary file and removes it afterwards", async () => {
    const result = await run(
      'cp "$KEY_FILE" received; ls -l "$KEY_FILE"; printf %s "$KEY_FILE" > where',
      [{ as: "file", envName: "KEY_FILE", value: VALUE }],
    );
    expect(result.stdout).toMatch(/^-rw-------/);
    expect(await fs.readFile(path.join(cwd, "received"), "utf8")).toBe(VALUE);
    const where = await fs.readFile(path.join(cwd, "where"), "utf8");
    await expect(fs.stat(path.dirname(where))).rejects.toThrow("ENOENT");
  });

  it("reports failures, including a folder that does not exist", async () => {
    expect(await run("echo problem >&2; exit 3")).toMatchObject({
      exitCode: 3,
      stderr: "problem\n",
    });
    expect(
      await runPrivateCommand({
        command: "true",
        cwd: path.join(cwd, "missing"),
        inputs: [],
        timeoutMs: 1000,
      }),
    ).toMatchObject({ started: false, exitCode: null });
  });

  it("stops the command and its children on timeout and cancellation", async () => {
    expect(
      await run("sleep 60 & sleep 60", [], { timeoutMs: 100 }),
    ).toMatchObject({ timedOut: true });
    const controller = new AbortController();
    const pending = run("sleep 60", [], { signal: controller.signal });
    controller.abort();
    expect(await pending).toMatchObject({ cancelled: true });
  });

  it("marks oversized output as truncated", async () => {
    const result = await run("head -c 2000000 /dev/zero");
    expect(result.truncated).toBe(true);
  });

  it("sweeps only old leftovers", async () => {
    const stale = await fs.mkdtemp(path.join(cwd, "agentlink-held-secret-"));
    const fresh = await fs.mkdtemp(path.join(cwd, "agentlink-held-secret-"));
    const unrelated = path.join(cwd, "agentlink-held-secret-notes-2026");
    await fs.mkdir(unrelated);
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await fs.utimes(stale, old, old);
    await fs.utimes(unrelated, old, old);
    await removeStalePrivateCommandFiles(cwd);
    expect((await fs.readdir(cwd)).sort()).toEqual(
      [path.basename(fresh), path.basename(unrelated)].sort(),
    );
  });
});
