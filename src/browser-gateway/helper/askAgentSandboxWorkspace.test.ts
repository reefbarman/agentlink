import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  ASK_AGENT_SANDBOX_DEFAULT_BACKGROUND_TIMEOUT_MS,
  ASK_AGENT_SANDBOX_MAX_BACKGROUND_COMMANDS,
  ASK_AGENT_SANDBOX_TOOLS,
  type AskAgentSandboxToolName,
  AskAgentSandboxWorkspace,
  askAgentCommandFoldersPrompt,
  findNestedRepository,
  type AskAgentCommandApprovalDecision,
  type AskAgentCommandApprovalProposal,
  type AskAgentEditApprovalProposal,
  type AskAgentNetworkApprovalProposal,
} from "./askAgentSandboxWorkspace.js";
import { createHash } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { pathToFileURL } from "node:url";

// Vitest runs from the repository root.
const REPO_ROOT = process.cwd();
const cleanups: Array<() => Promise<void>> = [];
beforeAll(async () => {
  // Keep cold SDK loading outside the small tool-contract assertion's deadline.
  await import("@agentlink/workspace-host");
}, 30_000);

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), prefix)),
  );
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

/** Runs commands unsandboxed so the composition is testable everywhere. */
async function localWorkspace(
  rootDirectory: string,
  hostEnvironment?: () => NodeJS.ProcessEnv,
) {
  const host = await import("@agentlink/workspace-host");
  const launches: Array<{
    workDirectory: string;
    denied: readonly string[];
    grantedRoot?: string;
    readOnly?: boolean;
    mode?: string;
  }> = [];
  /** Decisions for the destination each network-mode launch reports. */
  const networkDecisions: string[] = [];
  const launchedModes: Array<string | undefined> = [];
  const workspace = new AskAgentSandboxWorkspace({
    rootDirectory,
    extensionRoot: rootDirectory,
    platform: "darwin",
    homeDirectory: "/Users/example",
    ...(hostEnvironment ? { hostEnvironment } : {}),
    createProcessLauncher: ({
      workDirectory,
      deniedReadRoots,
      grantedRoot,
      readOnly,
      mode,
      onNetworkRequest,
    }) => {
      launches.push({
        workDirectory,
        denied: deniedReadRoots,
        ...(grantedRoot ? { grantedRoot } : {}),
        ...(readOnly ? { readOnly } : {}),
        ...(mode ? { mode } : {}),
      });
      const local = host.createLocalWorkspaceExecutionBackend();
      return {
        launchProcess: (launch) => {
          launchedModes.push(mode);
          if (onNetworkRequest) {
            // Stand in for the sandbox proxy pausing one destination.
            void onNetworkRequest(
              {
                requestId: `net-${launch.request.operationId}`,
                host: "registry.npmjs.org",
                protocol: "https",
                port: 443,
                address: "104.16.0.1",
                family: 4,
                dnsAnswers: [{ address: "104.16.0.1", family: 4 }],
                destinationClass: "public",
              },
              launch.request,
            ).then((decision) => networkDecisions.push(decision));
          }
          return local.launchProcess(launch);
        },
      };
    },
  });
  cleanups.push(() => workspace.dispose());
  return { workspace, launches, launchedModes, networkDecisions };
}

function parse(content: string): Record<string, unknown> {
  return JSON.parse(content) as Record<string, unknown>;
}

describe("AskAgentSandboxWorkspace", () => {
  it("advertises the command, file and present tools", () => {
    expect(ASK_AGENT_SANDBOX_TOOLS.map((tool) => tool.name)).toEqual([
      "execute_command",
      "get_terminal_output",
      "close_terminals",
      "write_file",
      "apply_diff",
      "present_files",
    ]);
    const execute = ASK_AGENT_SANDBOX_TOOLS[0]!;
    // VS Code's execute_command parameters, plus the sandbox's own.
    expect(
      Object.keys(
        (execute.input_schema as { properties: Record<string, unknown> })
          .properties,
      ),
    ).toEqual(
      expect.arrayContaining([
        "background",
        "timeout",
        "env",
        "output_grep",
        "output_tail",
        "sandbox_permissions",
      ]),
    );
  });

  it("advertises the same apply_diff contract the shared workspace file tools enforce", async () => {
    const root = await temporaryDirectory("al-ask-diff-");

    const { createWorkspaceFileTools } =
      await import("@agentlink/workspace-host");
    const shared = (
      await createWorkspaceFileTools({ projectRoot: root }).resolveTools({
        principal: { tenantId: "local", subjectId: "ask" },
        sessionId: "session",
        turnId: "turn",
        input: { text: "", attachments: undefined },
      })
    ).find((tool) => tool.definition.name === "apply_diff")!.definition
      .input_schema as { properties: object; required: string[] };
    const advertised = ASK_AGENT_SANDBOX_TOOLS.find(
      (tool) => tool.name === "apply_diff",
    )!.input_schema as { properties: object; required: string[] };
    expect(Object.keys(advertised.properties).sort()).toEqual(
      Object.keys(shared.properties).sort(),
    );
    expect(advertised.required).toEqual(shared.required);
    expect(advertised.required).not.toContain("expectedContentHash");
  });

  it("is unavailable on other hosts and without a staged helper", async () => {
    const root = await temporaryDirectory("al-ask-sbx-");
    for (const platform of ["win32", "linux", "darwin"] as const) {
      await expect(
        new AskAgentSandboxWorkspace({
          rootDirectory: root,
          extensionRoot: root,
          platform,
        }).isAvailable(),
      ).resolves.toBe(false);
    }
  });

  describe("on Linux", () => {
    const passing = (ripgrep: string) => ({
      available: true,
      checks: [
        { id: "platform" as const, status: "pass" as const, detail: "Linux" },
        { id: "ripgrep" as const, status: "pass" as const, detail: ripgrep },
      ],
    });

    async function linuxWorkspace(
      result: Awaited<
        ReturnType<
          NonNullable<
            ConstructorParameters<
              typeof AskAgentSandboxWorkspace
            >[0]["checkLinuxPrerequisites"]
          >
        >
      >,
      ripgrepPath?: string,
    ) {
      const root = await temporaryDirectory("al-ask-sbx-");
      const host = await import("@agentlink/workspace-host");
      const checks: unknown[] = [];
      const launches: Array<readonly string[]> = [];
      const trusted: Array<readonly string[]> = [];
      const workspace = new AskAgentSandboxWorkspace({
        rootDirectory: root,
        extensionRoot: root,
        platform: "linux",
        homeDirectory: "/home/example",
        ...(ripgrepPath ? { ripgrepPath } : {}),
        checkLinuxPrerequisites: async (options) => {
          checks.push(options);
          return result;
        },
        createProcessLauncher: ({ deniedReadRoots, trustedRuntimeRoots }) => {
          launches.push(deniedReadRoots);
          trusted.push(trustedRuntimeRoots);
          return host.createLocalWorkspaceExecutionBackend();
        },
      });
      cleanups.push(() => workspace.dispose());
      return { workspace, checks, launches, trusted, root };
    }

    it("is available only when the bubblewrap check passes, checking once", async () => {
      const ok = await linuxWorkspace(passing("/opt/rg"), "/opt/rg");
      await expect(ok.workspace.isAvailable()).resolves.toBe(true);
      await expect(ok.workspace.isAvailable()).resolves.toBe(true);
      expect(ok.checks).toEqual([
        {
          runtimeRoot: path.join(ok.root, "dist", "sandbox-runtime"),
          ripgrepPath: "/opt/rg",
        },
      ]);

      const missing = await linuxWorkspace({
        available: false,
        checks: [
          {
            id: "namespaces",
            status: "fail",
            detail: "AppArmor restricts unprivileged user namespaces.",
          },
        ],
      });
      await expect(missing.workspace.isAvailable()).resolves.toBe(false);
      await expect(
        missing.workspace.execute({
          sessionId: "chat-a",
          turnId: "turn-1",
          toolName: "execute_command",
          input: { command: "true" },
        }),
      ).resolves.toMatchObject({ isError: true });
    });

    it("hides /home and the user's home from commands", async () => {
      const test = await linuxWorkspace(passing("/usr/bin/rg"));
      await test.workspace.execute({
        sessionId: "chat-a",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "true" },
      });
      expect(test.launches).toEqual([["/home/example", "/home"]]);
      // Only apply-seccomp's directory stays readable, so a runtime under
      // /home (an extracted AppImage) still works.
      expect(test.trusted).toEqual([
        [
          path.join(
            test.root,
            "dist",
            "sandbox-runtime",
            "vendor",
            "seccomp",
            process.arch,
          ),
        ],
      ]);
    });
  });

  it("writes, runs and presents files inside one chat's work folder", async () => {
    const root = await temporaryDirectory("al-ask-sbx-");
    const { workspace, launches } = await localWorkspace(root);

    const written = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-1",
      toolName: "write_file",
      input: { path: "data/numbers.csv", content: "month,total\njan,3\n" },
    });
    expect(written.isError).toBe(false);
    expect(parse(written.content)).toMatchObject({
      ok: true,
      path: path.join("data", "numbers.csv"),
    });

    const ran = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-1",
      toolName: "execute_command",
      input: {
        command: "wc -l < data/numbers.csv && printf report > report.md && pwd",
      },
    });
    expect(ran.isError).toBe(false);
    const work = await fs.realpath(workspace.workDirectory("chat-1"));
    expect(ran.content).toContain(work);
    expect(launches).toEqual([
      { workDirectory: work, denied: ["/Users/example", "/Users"] },
    ]);

    // VS Code's execute_command result.
    const result = parse(ran.content) as {
      command_id: string;
      exit_code: number;
      output: string;
    };
    expect(result).toMatchObject({ exit_code: 0, state: "completed" });
    const observed = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-2",
      toolName: "get_terminal_output",
      input: { command_id: result.command_id, output_grep: "scratch|work" },
    });
    expect(observed.isError).toBe(false);
    expect(parse(observed.content)).toMatchObject({
      command_id: result.command_id,
      lines_shown: 1,
      total_lines: 2,
    });

    // env adds variables in the scratch folder but never replaces PATH.
    const withEnv = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-3",
      toolName: "execute_command",
      input: {
        command: 'printf "$SMOKE"',
        env: { SMOKE: "added" },
        timeout: 5,
      },
    });
    expect(parse(withEnv.content)).toMatchObject({ output: "added" });
    const replaced = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-3",
      toolName: "execute_command",
      input: { command: "true", env: { PATH: "/tmp" } },
    });
    expect(replaced.content).toContain("env_override_not_allowed");
    // Names the sandbox drops or sets itself are refused, not lost.
    for (const name of ["API_TOKEN", "HOME", "NODE_OPTIONS"]) {
      const managed = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-3",
        toolName: "execute_command",
        input: { command: "true", env: { [name]: "x" } },
      });
      expect(managed.content).toContain(`env_override_not_allowed`);
      expect(managed.content).toContain(name);
    }

    await fs.writeFile(
      path.join(work, "chart.png"),
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    const presented = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-2",
      toolName: "present_files",
      input: { paths: ["chart.png", "report.md"] },
    });
    expect(presented.isError).toBe(false);
    expect(presented.resultImages).toEqual([
      { mimeType: "image/png", data: "iVBORw==" },
    ]);
    expect(presented.resultDocuments).toEqual([
      {
        name: "report.md",
        mimeType: "text/markdown",
        data: Buffer.from("report").toString("base64"),
      },
    ]);
  });

  describe("in folders granted for commands", () => {
    function approver(decision: AskAgentCommandApprovalDecision) {
      return vi.fn(
        async (
          _proposal: AskAgentCommandApprovalProposal,
        ): Promise<AskAgentCommandApprovalDecision> => decision,
      );
    }

    it("runs a command there only after the user approves it", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      await fs.mkdir(path.join(project, "src"));
      const { workspace, launches } = await localWorkspace(root, () => ({
        PATH: process.env.PATH,
        CUSTOM_VAR: "kept",
        ELECTRON_RUN_AS_NODE: "1",
        NODE_PATH: "/helper/node_modules",
        AGENTLINK_BROWSER_GATEWAY_STANDALONE_MCP: "1",
      }));
      const requestApproval = approver({ decision: "run" });

      const ran = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: {
          command:
            'printf "%s|%s|%s|%s" "$CUSTOM_VAR" "$ELECTRON_RUN_AS_NODE" "$NODE_PATH" "$PWD" > out.txt',
          cwd: path.join(project, "src"),
        },
        commandRoots: [project],
        requestApproval,
      });

      expect(ran.isError).toBe(false);
      expect(requestApproval).toHaveBeenCalledTimes(1);
      expect(requestApproval.mock.calls[0]![0]).toMatchObject({
        cwd: path.join(project, "src"),
        root: project,
      });
      // Helper-only variables never reach the command.
      expect(
        await fs.readFile(path.join(project, "src", "out.txt"), "utf8"),
      ).toBe(`kept|||${path.join(project, "src")}`);
      expect(launches).toContainEqual({
        workDirectory: project,
        denied: [],
        grantedRoot: project,
      });

      // get_terminal_output finds granted-folder commands too.
      const commandId = (parse(ran.content) as { command_id: string })
        .command_id;
      const observed = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-2",
        toolName: "get_terminal_output",
        input: { command_id: commandId },
      });
      expect(observed.isError).toBe(false);

      // The approval card shows the command, not env, so env stays in the
      // scratch folder.
      const withEnv = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-3",
        toolName: "execute_command",
        input: { command: "true", cwd: project, env: { CI: "1" } },
        commandRoots: [project],
        requestApproval,
      });
      expect(withEnv.content).toContain("env_needs_scratch_folder");
      expect(requestApproval).toHaveBeenCalledTimes(1);
    });

    it("starts background commands that outlive the turn until stopped", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      const requestApproval = approver({ decision: "run" });
      const run = (
        input: Record<string, unknown>,
        extra: Partial<Parameters<typeof workspace.execute>[0]> = {},
      ) =>
        workspace.execute({
          sessionId: "chat-bg",
          turnId: "turn-1",
          toolName: "execute_command",
          input,
          commandRoots: [project],
          requestApproval,
          ...extra,
        });

      // Only in granted folders, never with per-destination network.
      const scratch = await run({ command: "sleep 30", background: true });
      expect(scratch.content).toContain("background_needs_granted_folder");
      const network = await run({
        command: "sleep 30",
        cwd: project,
        background: true,
        sandbox_permissions: "require_managed_network",
      });
      expect(network.content).toContain("background_network_unavailable");
      const tooLong = await run({
        command: "sleep 30",
        cwd: project,
        background: true,
        timeout: 9 * 60 * 60,
      });
      expect(tooLong.content).toContain("timeout must be at most");
      // timeoutMs from older chats is still checked.
      const foregroundTooLong = await run({
        command: "true",
        cwd: project,
        timeoutMs: 20 * 60 * 1_000,
      });
      expect(foregroundTooLong.content).toContain("timeout must be at most");
      expect(requestApproval).not.toHaveBeenCalled();

      const turn = new AbortController();
      const started = await run(
        { command: "echo started; sleep 30", cwd: project, background: true },
        { signal: turn.signal },
      );
      expect(started.isError).toBe(false);
      expect(requestApproval.mock.calls[0]![0]).toMatchObject({
        background: true,
        timeoutMs: ASK_AGENT_SANDBOX_DEFAULT_BACKGROUND_TIMEOUT_MS,
      });
      const record = parse(started.content) as {
        command_id: string;
        state: string;
      };
      expect(record).toMatchObject({
        state: "running",
        is_running: true,
        backgrounded: true,
      });
      // Stopping the turn that started it does not stop it.
      turn.abort();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const tool = (
        toolName: AskAgentSandboxToolName,
        input: Record<string, unknown> = {},
      ) =>
        workspace.execute({
          sessionId: "chat-bg",
          turnId: "turn-2",
          toolName,
          input,
        });
      const waited = parse(
        (
          await tool("get_terminal_output", {
            command_id: record.command_id,
            wait_seconds: 0.3,
          })
        ).content,
      );
      expect(waited).toMatchObject({ is_running: true, output: "started\n" });
      // Edits wait for it.
      const edit = await workspace.execute({
        sessionId: "chat-bg",
        turnId: "turn-2",
        toolName: "write_file",
        input: {
          path: path.join(project, "x.txt"),
          content: "x",
          expectedAbsent: true,
        },
        commandRoots: [project],
        requestEditApproval: async () => ({ decision: "run" }),
      });
      expect(edit.content).toContain("command_running");
      const stopped = await tool("close_terminals", {
        names: [record.command_id, "missing"],
      });
      expect(parse(stopped.content)).toEqual({
        closed: [record.command_id],
        not_found: ["missing"],
        remaining: [],
      });
      const output = await tool("get_terminal_output", {
        command_id: record.command_id,
      });
      expect(parse(output.content)).toMatchObject({
        state: "cancelled",
        output: "started\n",
      });
    });

    it("holds edits in a nested grant while a command from the enclosing grant runs", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const inner = path.join(project, "pkg");
      await fs.mkdir(inner);
      const { workspace } = await localWorkspace(root);
      const started = await workspace.execute({
        sessionId: "chat-outer",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "sleep 30", cwd: project, background: true },
        commandRoots: [project, inner],
        requestApproval: approver({ decision: "run" }),
      });
      expect(started.isError).toBe(false);
      // Another chat editing under the deeper grant still waits.
      const edit = await workspace.execute({
        sessionId: "chat-inner",
        turnId: "turn-1",
        toolName: "write_file",
        input: {
          path: path.join(inner, "x.txt"),
          content: "x",
          expectedAbsent: true,
        },
        commandRoots: [project, inner],
        requestEditApproval: async () => ({ decision: "run" }),
      });
      expect(edit.content).toContain("command_running");
      await expect(fs.stat(path.join(inner, "x.txt"))).rejects.toThrow();
    });

    it("refuses tools for a deleted chat instead of recreating its sandbox", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      const requestApproval = approver({ decision: "run" });
      await workspace.deleteChat("chat-gone");
      const late = await workspace.execute({
        sessionId: "chat-gone",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "sleep 30", cwd: project, background: true },
        commandRoots: [project],
        requestApproval,
      });
      expect(late.content).toContain("chat_deleted");
      expect(requestApproval).not.toHaveBeenCalled();
      const write = await workspace.execute({
        sessionId: "chat-gone",
        turnId: "turn-1",
        toolName: "write_file",
        input: { path: "a.txt", content: "a" },
      });
      expect(write.content).toContain("chat_deleted");
    });

    it("caps background commands per chat and stops them on revoke", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      const start = () =>
        workspace.execute({
          sessionId: "chat-cap",
          turnId: "turn-1",
          toolName: "execute_command",
          input: { command: "sleep 30", cwd: project, background: true },
          commandRoots: [project],
          requestApproval: approver({ decision: "run" }),
        });
      const commandIds: string[] = [];
      for (let i = 0; i < ASK_AGENT_SANDBOX_MAX_BACKGROUND_COMMANDS; i += 1) {
        const started = await start();
        expect(started.isError).toBe(false);
        commandIds.push(
          (parse(started.content) as { command_id: string }).command_id,
        );
      }
      expect((await start()).content).toContain("too_many_background_commands");
      await workspace.revokeCommandRoot(project);
      for (const commandId of commandIds) {
        const observed = await workspace.execute({
          sessionId: "chat-cap",
          turnId: "turn-2",
          toolName: "get_terminal_output",
          input: { command_id: commandId },
        });
        expect(parse(observed.content)).toMatchObject({ state: "cancelled" });
      }
      const closed = await workspace.execute({
        sessionId: "chat-cap",
        turnId: "turn-2",
        toolName: "close_terminals",
        input: {},
      });
      expect(closed.content).toBe("No running commands to close.");
    });

    it("does not run a declined command and runs an edited one as written", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);

      const declined = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "touch declined.txt", cwd: project },
        commandRoots: [project],
        requestApproval: approver({ decision: "reject", reason: "not now" }),
      });
      expect(declined.isError).toBe(true);
      expect(parse(declined.content)).toMatchObject({
        status: "rejected_by_user",
        reason: "not now",
      });
      await expect(
        fs.stat(path.join(project, "declined.txt")),
      ).rejects.toThrow();

      const edited = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-2",
        toolName: "execute_command",
        input: { command: "touch original.txt", cwd: project },
        commandRoots: [project],
        requestApproval: approver({
          decision: "edit",
          command: "touch edited.txt",
        }),
      });
      expect(edited.isError).toBe(false);
      await expect(
        fs.stat(path.join(project, "edited.txt")),
      ).resolves.toBeTruthy();
      await expect(
        fs.stat(path.join(project, "original.txt")),
      ).rejects.toThrow();
    });

    it("refuses folders that are not granted, and asks even without a rule", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const other = await temporaryDirectory("al-ask-other-");
      const { workspace } = await localWorkspace(root);

      const outside = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "touch x", cwd: other },
        commandRoots: [project],
        requestApproval: approver({ decision: "run" }),
      });
      expect(outside.isError).toBe(true);
      expect(outside.content).toContain("cwd_not_granted");

      // Without an approval channel a granted-folder command cannot run.
      const unattended = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "touch x", cwd: project },
        commandRoots: [project],
      });
      expect(unattended.isError).toBe(true);
      expect(unattended.content).toContain("command_requires_approval");
      await expect(fs.stat(path.join(project, "x"))).rejects.toThrow();
    });

    it("stops running commands and refuses new ones when the grant is revoked", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);

      const running = workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "touch started && sleep 30", cwd: project },
        commandRoots: [project],
        requestApproval: approver({ decision: "run" }),
      });
      await vi.waitFor(() => fs.stat(path.join(project, "started")), {
        timeout: 10_000,
        interval: 50,
      });
      await workspace.revokeCommandRoot(project);
      const stopped = await running;
      expect(parse(stopped.content)).toMatchObject({
        state: "cancelled",
      });

      // A stale caller that still lists the root cannot launch there.
      const requestApproval = approver({ decision: "run" });
      const later = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-2",
        toolName: "execute_command",
        input: { command: "touch later", cwd: project },
        commandRoots: [],
        requestApproval,
      });
      expect(later.isError).toBe(true);
      expect(requestApproval).not.toHaveBeenCalled();
      await expect(fs.stat(path.join(project, "later"))).rejects.toThrow();
    }, 20_000);

    it("refuses a command whose grant is revoked while it waits for approval", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      let granted = true;

      // The caller listed the folder before the user revoked it on the card.
      const result = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "touch stale", cwd: project },
        commandRoots: [project],
        requestApproval: async () => {
          granted = false;
          await workspace.revokeCommandRoot(project);
          return { decision: "run" };
        },
        isCommandRootGranted: async () => granted,
      });
      expect(result.isError).toBe(true);
      expect(result.content).toContain("cwd_not_granted");
      await expect(fs.stat(path.join(project, "stale"))).rejects.toThrow();

      // The same holds when only the revocation itself is known.
      const late = await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-2",
        toolName: "execute_command",
        input: { command: "touch late", cwd: project },
        commandRoots: [project],
        requestApproval: async () => {
          await workspace.revokeCommandRoot(project);
          return { decision: "run" };
        },
      });
      expect(late.isError).toBe(true);
      await expect(fs.stat(path.join(project, "late"))).rejects.toThrow();
    });

    it("does not run a command the policy denies", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      const requestApproval = approver({
        decision: "deny",
        reason: "forbidden by rule",
      });
      const denied = await workspace.execute({
        sessionId: "chat-7",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "touch denied", cwd: project },
        commandRoots: [project],
        requestApproval,
      });
      expect(parse(denied.content)).toMatchObject({
        status: "forbidden",
        error: "forbidden by rule",
      });
      expect(requestApproval.mock.calls[0]![0].sessionId).toBe("chat-7");
      await expect(fs.stat(path.join(project, "denied"))).rejects.toThrow();
    });

    it("reports the macOS sandbox's local-only network on the approval", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      const requestApproval = approver({ decision: "reject" });
      await workspace.execute({
        sessionId: "chat-1",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "true", cwd: project },
        commandRoots: [project],
        requestApproval,
      });
      expect(requestApproval.mock.calls[0]![0].network).toBe("loopback");
    });

    it("asks per destination for a command that asked for the network", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace, launchedModes, networkDecisions } =
        await localWorkspace(root);
      const requestApproval = approver({ decision: "run" });
      const requestNetworkApproval = vi.fn(
        async (
          _proposal: AskAgentNetworkApprovalProposal,
        ): Promise<"allow-once" | "reject"> => "allow-once",
      );

      const ran = await workspace.execute({
        sessionId: "chat-net",
        turnId: "turn-1",
        toolName: "execute_command",
        input: {
          command: "true",
          cwd: project,
          sandbox_permissions: "require_managed_network",
          reason: "install dependencies",
        },
        commandRoots: [project],
        requestApproval,
        requestNetworkApproval,
      });
      expect(ran.isError).toBe(false);
      expect(requestApproval.mock.calls[0]![0]).toMatchObject({
        network: "approved-destinations",
        sandbox: "workspace-write",
        reason: "install dependencies",
      });
      expect(launchedModes).toEqual(["network"]);
      await vi.waitFor(() => expect(networkDecisions).toEqual(["allow-once"]));
      expect(requestNetworkApproval.mock.calls[0]![0]).toMatchObject({
        sessionId: "chat-net",
        command: "true",
        cwd: project,
        root: project,
        reason: "install dependencies",
        destination: { host: "registry.npmjs.org", port: 443 },
      });

      // A later default command uses the offline launcher again.
      await workspace.execute({
        sessionId: "chat-net",
        turnId: "turn-2",
        toolName: "execute_command",
        input: { command: "true", cwd: project },
        commandRoots: [project],
        requestApproval,
        requestNetworkApproval,
      });
      expect(launchedModes).toEqual(["network", undefined]);
      expect(requestNetworkApproval).toHaveBeenCalledTimes(1);
    });

    it("withdraws a destination question when its command has finished", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace, networkDecisions } = await localWorkspace(root);
      const proposals: AskAgentNetworkApprovalProposal[] = [];
      // Answers "allow" only after the command is gone.
      const requestNetworkApproval = (
        proposal: AskAgentNetworkApprovalProposal,
      ) => {
        proposals.push(proposal);
        return new Promise<"allow-once" | "reject">((resolve) =>
          proposal.signal.addEventListener("abort", () =>
            resolve("allow-once"),
          ),
        );
      };
      const ran = await workspace.execute({
        sessionId: "chat-net",
        turnId: "turn-1",
        toolName: "execute_command",
        input: {
          command: "true",
          cwd: project,
          sandbox_permissions: "require_managed_network",
        },
        commandRoots: [project],
        requestApproval: approver({ decision: "run" }),
        requestNetworkApproval,
      });
      expect(ran.isError).toBe(false);
      await vi.waitFor(() => expect(networkDecisions).toEqual(["reject"]));
      expect(proposals[0]!.signal.aborted).toBe(true);
      const commandId = (parse(ran.content) as { command_id: string })
        .command_id;
      expect(proposals[0]!.commandId).toBe(commandId);
    });

    it("runs an escalated command outside the sandbox only after approval", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace, launchedModes } = await localWorkspace(root);

      const declined = await workspace.execute({
        sessionId: "chat-esc",
        turnId: "turn-1",
        toolName: "execute_command",
        input: {
          command: "touch declined",
          cwd: project,
          sandbox_permissions: "require_escalated",
        },
        commandRoots: [project],
        requestApproval: approver({ decision: "reject" }),
      });
      expect(parse(declined.content).status).toBe("rejected_by_user");
      expect(launchedModes).toEqual([]);

      const requestApproval = approver({ decision: "run" });
      const ran = await workspace.execute({
        sessionId: "chat-esc",
        turnId: "turn-2",
        toolName: "execute_command",
        input: {
          command: "touch escalated",
          cwd: project,
          sandbox_permissions: "require_escalated",
          reason: "needs the keychain",
        },
        commandRoots: [project],
        requestApproval,
      });
      expect(ran.isError).toBe(false);
      expect(requestApproval.mock.calls[0]![0]).toMatchObject({
        sandbox: "unsandboxed",
        network: "full",
        reason: "needs the keychain",
      });
      expect(launchedModes).toEqual(["unsandboxed"]);
      await expect(
        fs.stat(path.join(project, "escalated")),
      ).resolves.toBeTruthy();
    });

    it("keeps scratch-folder commands sandboxed whatever they ask for", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const { workspace } = await localWorkspace(root);
      for (const sandbox_permissions of [
        "require_escalated",
        "require_managed_network",
      ]) {
        const result = await workspace.execute({
          sessionId: "chat-scratch",
          turnId: "turn-1",
          toolName: "execute_command",
          input: { command: "true", sandbox_permissions },
          requestApproval: approver({ decision: "run" }),
          requestNetworkApproval: async () => "allow-once",
        });
        expect(result.isError).toBe(true);
        expect(result.content).toContain(
          "sandbox_permissions_need_granted_folder",
        );
      }
      const invalid = await workspace.execute({
        sessionId: "chat-scratch",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "true", sandbox_permissions: "root" },
      });
      expect(invalid.content).toContain("sandbox_permissions must be one of");
    });

    it("edits files in a granted folder only after approval, against the read baseline", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const target = path.join(project, "notes.txt");
      await fs.writeFile(target, "alpha\nbeta\n");
      const { workspace } = await localWorkspace(root);
      const hash = createHash("sha256").update("alpha\nbeta\n").digest("hex");
      const proposals: AskAgentEditApprovalProposal[] = [];
      const approve =
        (decision: AskAgentCommandApprovalDecision) =>
        async (proposal: AskAgentEditApprovalProposal) => {
          proposals.push(proposal);
          return decision;
        };
      const edit = (
        toolName: "write_file" | "apply_diff",
        input: Record<string, unknown>,
        decision: AskAgentCommandApprovalDecision = { decision: "run" },
      ) =>
        workspace.execute({
          sessionId: "chat-edit",
          turnId: "turn-1",
          toolName,
          input,
          commandRoots: [project],
          requestEditApproval: approve(decision),
        });

      const declined = await edit(
        "apply_diff",
        {
          path: target,
          diff: "<<<<<<< SEARCH\nbeta\n======= DIVIDER =======\nBETA\n>>>>>>> REPLACE",
          expectedContentHash: hash,
        },
        { decision: "reject", reason: "no" },
      );
      expect(declined).toMatchObject({
        content: expect.stringContaining("rejected_by_user"),
      });
      expect(await fs.readFile(target, "utf8")).toBe("alpha\nbeta\n");
      expect(proposals[0]).toMatchObject({
        sessionId: "chat-edit",
        toolName: "apply_diff",
        path: target,
        root: project,
        operation: "modified",
        protected: false,
      });
      expect(proposals[0]!.diff).toContain("+BETA");

      const applied = await edit("apply_diff", {
        path: target,
        diff: "<<<<<<< SEARCH\nbeta\n======= DIVIDER =======\nBETA\n>>>>>>> REPLACE",
        expectedContentHash: hash,
      });
      expect(applied.isError).toBe(false);
      expect(await fs.readFile(target, "utf8")).toBe("alpha\nBETA\n");

      // A stale baseline is refused before any card.
      const stale = await edit("write_file", {
        path: target,
        content: "overwrite",
        expectedContentHash: hash,
      });
      expect(stale.isError).toBe(true);
      expect(proposals).toHaveLength(2);

      const created = await edit("write_file", {
        path: path.join(project, "new.txt"),
        content: "new",
        expectedAbsent: true,
      });
      expect(created.isError).toBe(false);
      expect(proposals[2]).toMatchObject({ operation: "created" });
      expect(await fs.readFile(path.join(project, "new.txt"), "utf8")).toBe(
        "new",
      );
    });

    it("withdraws an open edit card when the folder's grant is revoked", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const { workspace } = await localWorkspace(root);
      let cardSignal: AbortSignal | undefined;
      let opened!: () => void;
      const cardOpen = new Promise<void>((resolve) => {
        opened = resolve;
      });
      const edit = workspace.execute({
        sessionId: "chat-edit",
        turnId: "turn-1",
        toolName: "write_file",
        input: {
          path: path.join(project, "late.txt"),
          content: "late",
          expectedAbsent: true,
        },
        commandRoots: [project],
        requestEditApproval: (proposal) => {
          cardSignal = proposal.signal;
          opened();
          // Approves only after the revoke, like a slow click.
          return new Promise((resolve) =>
            proposal.signal.addEventListener("abort", () =>
              resolve({ decision: "run" }),
            ),
          );
        },
      });
      await cardOpen;
      await workspace.revokeCommandRoot(project);
      const result = await edit;
      expect(cardSignal?.aborted).toBe(true);
      expect(result.isError).toBe(true);
      expect(result.content).toContain("cancelled");
      await expect(fs.stat(path.join(project, "late.txt"))).rejects.toThrow();
    });

    it("marks instruction files protected and refuses Git metadata and other folders", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const project = await temporaryDirectory("al-ask-project-");
      const other = await temporaryDirectory("al-ask-other-");
      await fs.mkdir(path.join(project, ".git"));
      const { workspace } = await localWorkspace(root);
      const proposals: AskAgentEditApprovalProposal[] = [];
      const edit = (filePath: string) =>
        workspace.execute({
          sessionId: "chat-edit",
          turnId: "turn-1",
          toolName: "write_file",
          input: { path: filePath, content: "x", expectedAbsent: true },
          commandRoots: [project],
          requestEditApproval: async (proposal) => {
            proposals.push(proposal);
            return { decision: "reject" };
          },
        });

      await edit(path.join(project, "AGENTS.md"));
      expect(proposals[0]).toMatchObject({ protected: true });
      const git = await edit(path.join(project, ".git", "config"));
      expect(git.isError).toBe(true);
      const outside = await edit(path.join(other, "x.txt"));
      expect(outside.content).toContain("path_not_granted");
      // Without an approval channel nothing is written.
      const unattended = await workspace.execute({
        sessionId: "chat-edit",
        turnId: "turn-1",
        toolName: "write_file",
        input: {
          path: path.join(project, "y.txt"),
          content: "y",
          expectedAbsent: true,
        },
        commandRoots: [project],
      });
      expect(unattended.content).toContain("edit_requires_approval");
      expect(proposals).toHaveLength(1);
      await expect(fs.stat(path.join(project, "y.txt"))).rejects.toThrow();
      // Scratch-folder writes keep their simple form.
      const scratch = await workspace.execute({
        sessionId: "chat-edit",
        turnId: "turn-1",
        toolName: "write_file",
        input: { path: "a.txt", content: "a", expectedAbsent: true },
      });
      expect(scratch.content).toContain("only for absolute paths");
    });

    it("finds repositories nested in a folder", async () => {
      const project = await temporaryDirectory("al-ask-project-");
      await fs.mkdir(path.join(project, ".git"));
      await fs.mkdir(path.join(project, "node_modules", "dep", ".git"), {
        recursive: true,
      });
      expect(await findNestedRepository(project)).toBeUndefined();
      await fs.mkdir(path.join(project, "packages", "inner", ".git"), {
        recursive: true,
      });
      expect(await findNestedRepository(project)).toBe(
        path.join(project, "packages", "inner", ".git"),
      );
    });

    it("lists granted folders in the prompt only when there are some", () => {
      expect(askAgentCommandFoldersPrompt([])).toBeUndefined();
      expect(askAgentCommandFoldersPrompt(["/work/app"])).toContain(
        "- /work/app",
      );
    });

    it("marks read-only command folders in the prompt without edit guidance", () => {
      const onlyReadOnly = askAgentCommandFoldersPrompt(["/work"], "darwin", [
        "/work",
      ])!;
      expect(onlyReadOnly).toContain("- /work (read-only)");
      expect(onlyReadOnly).not.toContain("apply_diff");
      const mixed = askAgentCommandFoldersPrompt(
        ["/work", "/work/app"],
        "darwin",
        ["/work"],
      )!;
      expect(mixed).toContain("- /work/app\n");
      expect(mixed).toContain("- /work (read-only)");
      expect(mixed).toContain("apply_diff");
    });

    it("runs read-only commands in a folder of repositories, without edits or escalation", async () => {
      const root = await temporaryDirectory("al-ask-sbx-");
      const workspaceFolder = await temporaryDirectory("al-ask-repos-");
      await fs.mkdir(path.join(workspaceFolder, "app", ".git"), {
        recursive: true,
      });
      await fs.writeFile(path.join(workspaceFolder, "app", "notes.txt"), "a");
      const { workspace, launches, launchedModes } = await localWorkspace(root);
      const requestApproval = approver({ decision: "run" });
      const grant = {
        commandRoots: [workspaceFolder],
        readOnlyCommandRoots: [workspaceFolder],
      };

      const ran = await workspace.execute({
        sessionId: "chat-ro",
        turnId: "turn-1",
        toolName: "execute_command",
        input: { command: "ls", cwd: path.join(workspaceFolder, "app") },
        ...grant,
        requestApproval,
      });
      expect(ran.isError).toBe(false);
      expect(requestApproval.mock.calls[0]![0]).toMatchObject({
        root: workspaceFolder,
        sandbox: "workspace-read",
      });
      // The launcher is built read-only; the real sandbox then denies writes.
      expect(launches).toContainEqual({
        workDirectory: workspaceFolder,
        denied: [],
        grantedRoot: workspaceFolder,
        readOnly: true,
      });

      const escalated = await workspace.execute({
        sessionId: "chat-ro",
        turnId: "turn-2",
        toolName: "execute_command",
        input: {
          command: "touch x",
          cwd: workspaceFolder,
          sandbox_permissions: "require_escalated",
          reason: "try",
        },
        ...grant,
        requestApproval,
      });
      expect(escalated.content).toContain(
        "escalation_unavailable_in_read_only_folder",
      );
      expect(requestApproval).toHaveBeenCalledTimes(1);
      expect(launchedModes).not.toContain("unsandboxed");

      const requestEditApproval = vi.fn(async () => ({
        decision: "run" as const,
      }));
      const edited = await workspace.execute({
        sessionId: "chat-ro",
        turnId: "turn-3",
        toolName: "write_file",
        input: {
          path: path.join(workspaceFolder, "app", "notes.txt"),
          content: "changed",
        },
        ...grant,
        requestEditApproval,
      });
      expect(edited.content).toContain("read_only_folder");
      expect(requestEditApproval).not.toHaveBeenCalled();
      expect(
        await fs.readFile(
          path.join(workspaceFolder, "app", "notes.txt"),
          "utf8",
        ),
      ).toBe("a");

      // Upgrading the same folder to commands builds a writable launcher.
      await workspace.revokeCommandRoot(workspaceFolder);
      const upgraded = await workspace.execute({
        sessionId: "chat-ro",
        turnId: "turn-4",
        toolName: "execute_command",
        input: { command: "true", cwd: workspaceFolder },
        commandRoots: [workspaceFolder],
        requestApproval,
      });
      expect(upgraded.isError).toBe(false);
      expect(requestApproval.mock.calls[1]![0]).toMatchObject({
        sandbox: "workspace-write",
      });
      expect(launches).toContainEqual({
        workDirectory: workspaceFolder,
        denied: [],
        grantedRoot: workspaceFolder,
      });
    });
  });

  it("refuses writes and presented files outside the work folder", async () => {
    const root = await temporaryDirectory("al-ask-sbx-");
    const outside = await temporaryDirectory("al-ask-outside-");
    await fs.writeFile(path.join(outside, "secret.txt"), "secret");
    const { workspace } = await localWorkspace(root);

    const escaped = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-1",
      toolName: "write_file",
      input: { path: "../escape.txt", content: "x" },
    });
    expect(escaped.isError).toBe(true);
    expect(escaped.content).toContain("outside_scratch_folder");

    const work = await fs.realpath(workspace.workDirectory("chat-1"));
    await fs.symlink(path.join(outside, "secret.txt"), path.join(work, "link"));
    const linked = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-1",
      toolName: "present_files",
      input: { paths: ["link"] },
    });
    expect(linked.isError).toBe(true);
    const overwrite = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-1",
      toolName: "write_file",
      input: { path: "link", content: "clobber" },
    });
    expect(overwrite.isError).toBe(true);
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe(
      "secret",
    );

    const background = await workspace.execute({
      sessionId: "chat-1",
      turnId: "turn-1",
      toolName: "execute_command",
      input: { command: "sleep 1", background: true },
    });
    expect(background.isError).toBe(true);
  });

  it("keeps chats apart, copies attachments to inputs/ and deletes a chat", async () => {
    const root = await temporaryDirectory("al-ask-sbx-");
    const { workspace } = await localWorkspace(root);
    await workspace.syncInputs("chat-a", [
      { name: "../sales.csv", base64: Buffer.from("a,b").toString("base64") },
    ]);
    await workspace.syncInputs("chat-a", [
      { name: "sales.csv", base64: Buffer.from("changed").toString("base64") },
    ]);
    const workA = await fs.realpath(workspace.workDirectory("chat-a"));
    expect(
      await fs.readFile(path.join(workA, "inputs", "sales.csv"), "utf8"),
    ).toBe("a,b");
    expect(workspace.workDirectory("chat-b")).not.toBe(workA);
    expect(workspace.chatDirectory("../escape")).toMatch(
      new RegExp(`^${root}/[a-f0-9]{32}$`),
    );

    await workspace.execute({
      sessionId: "chat-a",
      turnId: "turn-1",
      toolName: "execute_command",
      input: { command: "true" },
    });
    await workspace.deleteChat("chat-a");
    await expect(fs.stat(workspace.chatDirectory("chat-a"))).rejects.toThrow();
  });

  it.runIf(
    process.platform === "darwin" &&
      process.env.AGENTLINK_RUN_PRODUCTION_SANDBOX_ATTESTATION === "1",
  )(
    "confines commands to the chat folder through the production sandbox",
    async () => {
      const extensionRoot = await temporaryDirectory("al-ask-runtime-");
      const { stageSandboxRuntime } = (await import(
        pathToFileURL(
          path.join(REPO_ROOT, "scripts", "package-sandbox-runtime.mjs"),
        ).href
      )) as {
        stageSandboxRuntime(options: Record<string, unknown>): Promise<unknown>;
      };
      await stageSandboxRuntime({
        repoRoot: REPO_ROOT,
        destinationRoot: path.join(extensionRoot, "dist", "sandbox-runtime"),
        target: `darwin-${process.arch}`,
        includeNodePty: false,
      });
      const home = await temporaryDirectory("al-ask-home-");
      const root = path.join(home, ".agentlink", "ask-agent-sandboxes");
      await fs.writeFile(path.join(home, "secret.txt"), "home-secret");
      const workspace = new AskAgentSandboxWorkspace({
        rootDirectory: root,
        extensionRoot,
        homeDirectory: home,
      });
      cleanups.push(() => workspace.dispose());
      await expect(workspace.isAvailable()).resolves.toBe(true);

      await workspace.execute({
        sessionId: "chat-b",
        turnId: "turn-1",
        toolName: "write_file",
        input: { path: "private.txt", content: "other-chat" },
      });
      const result = await workspace.execute({
        sessionId: "chat-a",
        turnId: "turn-1",
        toolName: "execute_command",
        input: {
          command: [
            "printf ok > made.txt",
            `cat ${JSON.stringify(path.join(home, "secret.txt"))} || echo home-denied`,
            `cat ${JSON.stringify(path.join(workspace.workDirectory("chat-b"), "private.txt"))} || echo chat-denied`,
            `printf x > ${JSON.stringify(path.join(home, "escaped.txt"))} || echo write-denied`,
          ].join("; "),
        },
      });
      expect(result.content).toContain("home-denied");
      expect(result.content).toContain("chat-denied");
      expect(result.content).toContain("write-denied");
      expect(result.content).not.toContain("home-secret");
      expect(result.content).not.toContain("other-chat");
      expect(
        await fs.readFile(
          path.join(workspace.workDirectory("chat-a"), "made.txt"),
          "utf8",
        ),
      ).toBe("ok");
      await expect(fs.stat(path.join(home, "escaped.txt"))).rejects.toThrow();
    },
    60_000,
  );
});
