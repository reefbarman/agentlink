import type {
  NativeAgentCommandRequest,
  NativeAgentPreparedCommand,
  NativeAgentRuntimeProvider,
} from "./NativeAgentRuntimeProvider.js";
import type {
  SandboxCommandDisposable,
  SandboxCommandEvent,
  SandboxCommandExit,
  SandboxCommandProcess,
  SandboxCommandReady,
} from "../sandbox/SandboxRuntimeProvider.js";
import { describe, expect, it, vi } from "vitest";

import { INTERACTIVE_PROMPT_GRACE_MS } from "../interactivePromptWatchdog.js";
import type { MaterializedHostShellBootstrap } from "../hostShellBootstrap.js";
import { NativeAgentTerminalCoordinator } from "./NativeAgentTerminalCoordinator.js";
import type { NodePtyModuleLoader } from "../deferredNodePtyLoader.js";
import { TerminalDispatchRevokedError } from "../../core/capabilities/TerminalDispatchRevokedError.js";
import type { TerminalExecutionOwner } from "../../core/capabilities/terminal.js";
import type { TerminalExecutionSecuritySummary } from "@agentlink/protocol/terminal-security";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

class FakeProcess implements SandboxCommandProcess {
  readonly readyDeferred = deferred<SandboxCommandReady>();
  readonly completionDeferred = deferred<SandboxCommandExit>();
  readonly ready = this.readyDeferred.promise;
  readonly completion = this.completionDeferred.promise;
  readonly write = vi.fn(() => true);
  readonly resize = vi.fn(() => true);
  readonly interrupt = vi.fn(() => true);
  readonly terminate = vi.fn(() => true);
  readonly dispose = vi.fn();
  private readonly listeners = new Set<(event: SandboxCommandEvent) => void>();

  constructor(
    readonly identity: {
      channelId: string;
      commandId: string;
      generation: number;
    },
  ) {}

  onEvent(
    listener: (event: SandboxCommandEvent) => void,
  ): SandboxCommandDisposable {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  emit(event: SandboxCommandEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}

const security: TerminalExecutionSecuritySummary = {
  auditId: "audit-native",
  route: "native",
  executionSurface: "agentlink-native",
  confinement: "native-unsandboxed",
  routeReason: "verified-local-macos",
  requiredAuthority: "native-agent",
  permissionIntent: "default",
  approvalRequirement: "policy",
  authorityReason: "approval-policy",
  approvalPolicySnapshot: "on-request" as const,
  approvalReviewerSnapshot: "user" as const,
  executionPresetSnapshot: "native-manual" as const,
  commandApprovalPolicySnapshot: "manual",
  executionPolicy: "native-legacy-v1",
  preparedAt: 100,
};

function bootstrap(cwd: string): MaterializedHostShellBootstrap {
  return {
    mode: "integrated",
    shell: "zsh",
    nonce: "native_shell_nonce_1234",
    artifactDirectory: "/runtime/native",
    files: [],
    profile: {
      profileName: "zsh",
      provenance: "configured",
      shellPath: "/bin/zsh",
      shellArgs: ["-l", "-i"],
      cwd,
      environment: { PATH: "/usr/bin:/bin", ZDOTDIR: "/runtime/native" },
    },
    cleanup: vi.fn(async () => undefined),
  };
}

function harness() {
  const processes: FakeProcess[] = [];
  const commands: NativeAgentCommandRequest[] = [];
  const channelRequests: Parameters<
    NativeAgentRuntimeProvider["prepareChannel"]
  >[0][] = [];
  const starts: Array<ReturnType<typeof vi.fn>> = [];
  const liveChannels = new Set<string>();
  const runtime: NativeAgentRuntimeProvider = {
    hasChannel: vi.fn((channelId) => liveChannels.has(channelId)),
    prepareChannel: vi.fn(async (request) => {
      channelRequests.push(request);
      liveChannels.add(request.channelId);
    }),
    createCommand: vi.fn((request): NativeAgentPreparedCommand => {
      commands.push(request);
      const process = new FakeProcess({
        channelId: request.channelId,
        commandId: request.commandId,
        generation: request.generation,
      });
      const start = vi.fn();
      starts.push(start);
      processes.push(process);
      return { process, start };
    }),
    write: vi.fn((channelId) => liveChannels.has(channelId)),
    resize: vi.fn((channelId) => liveChannels.has(channelId)),
    interrupt: vi.fn((channelId) => liveChannels.has(channelId)),
    closeChannel: vi.fn((channelId) => liveChannels.delete(channelId)),
    dispose: vi.fn(),
  };
  const loader: NodePtyModuleLoader = { load: vi.fn() };
  const prepareShell = vi.fn(async ({ cwd }: { cwd: string }) =>
    bootstrap(cwd),
  );
  let channel = 1;
  let command = 1;
  const coordinator = new NativeAgentTerminalCoordinator({
    nodePtyLoader: loader,
    initialCwd: "/workspace",
    prepareShell,
    createChannelId: () => `native-agent-${channel++}`,
    createCommandId: () => `native-command-${command++}`,
    createRuntime: () => runtime,
    now: () => 100,
  });
  return {
    channelRequests,
    commands,
    coordinator,
    liveChannels,
    loader,
    prepareShell,
    processes,
    runtime,
    starts,
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function finish(process: FakeProcess, output = "ok\r\n", exitCode = 0) {
  process.readyDeferred.resolve({ pid: 1, pgid: 1, backend: "native-pty" });
  await flush();
  process.emit({ type: "data", data: output });
  process.completionDeferred.resolve({ exitCode, timedOut: false });
  await flush();
}

describe("NativeAgentTerminalCoordinator", () => {
  it("reports an unconfirmed native launch as unknown and preserves dispatch output", async () => {
    const test = harness();
    const resultPromise = test.coordinator.executeCommand({
      owner: undefined,
      command: "mutating command",
      cwd: "/workspace",
      background: false,
    });
    await vi.waitFor(() => expect(test.starts[0]).toHaveBeenCalledOnce());
    const process = test.processes[0]!;
    process.emit({ type: "data", data: "shell dispatch diagnostic\\r\\n" });
    process.readyDeferred.reject(
      new Error(
        "Native Agent shell ended before confirming whether the user command started",
      ),
    );
    process.completionDeferred.resolve({ exitCode: 1, timedOut: false });

    const result = await resultPromise;
    expect(result).toMatchObject({
      exit_code: null,
      output: "shell dispatch diagnostic\\r\\n",
      command_sent: true,
      retry_safe: false,
      failure_stage: "launch",
      output_warning: expect.stringContaining("Execution state is unknown"),
    });
    expect(result).not.toHaveProperty("process_launched");
  });

  it("reports the observed background exit and timestamp but not disposal", async () => {
    const test = harness();
    const onCommandExit = vi.fn();
    const options = {
      owner: undefined,
      command: "echo example",
      cwd: "/workspace",
      sandboxSessionId: "session",
      background: true,
      onCommandExit,
    };
    await test.coordinator.executeCommand(options);
    await finish(test.processes[0], "", 7);
    expect(onCommandExit).toHaveBeenCalledWith(7, 100);
    await test.coordinator.executeCommand(options);
    test.coordinator.dispose();
    await finish(test.processes[1]);
    expect(onCommandExit).toHaveBeenCalledOnce();
  });

  it("keeps timed-out output addressable after reuse and cannot interrupt the newer command", async () => {
    const test = harness();
    const first = await test.coordinator.executeCommand({
      owner: undefined,
      command: "npm test",
      cwd: "/workspace",
      background: true,
    });
    const target = {
      owner: undefined,
      terminalId: first.terminal_id,
      commandId: first.command_id,
    };
    expect(first.command_id).toBe("native-command-1");
    await finish(test.processes[0], "original test output\r\n", 1);
    const second = await test.coordinator.executeCommand({
      owner: undefined,
      command: "next command",
      cwd: "/workspace",
      background: true,
    });
    expect(second.terminal_id).toBe(first.terminal_id);
    expect(test.coordinator.getBackgroundState(target)).toMatchObject({
      command_id: first.command_id,
      exit_code: 1,
      is_running: false,
    });
    expect(test.coordinator.getRetainedOutput(target)?.output).toBe(
      "original test output\n",
    );
    expect(test.coordinator.interruptTerminal(target)).toBe(false);
    expect(test.runtime.interrupt).not.toHaveBeenCalled();
    expect(
      test.coordinator.getBackgroundState({ ...target, commandId: "expired" }),
    ).toBeUndefined();
    expect(
      test.coordinator.getRetainedOutput({ ...target, commandId: "expired" }),
    ).toBeUndefined();
    await finish(test.processes[1], "new output\r\n");
    test.coordinator.dispose();
  });

  it("reports signal termination consistently in completed and polled results", async () => {
    const test = harness();
    const result = test.coordinator.executeCommand({
      owner: undefined,
      command: "node build",
      cwd: "/workspace",
    });
    await vi.waitFor(() => expect(test.processes).toHaveLength(1));
    test.processes[0].readyDeferred.resolve({
      pid: 1,
      pgid: 1,
      backend: "native-pty",
    });
    test.processes[0].completionDeferred.resolve({
      exitCode: 0,
      signal: 6,
      timedOut: false,
    });
    const completed = await result;
    expect(completed).toMatchObject({
      exit_code: 134,
      signal: 6,
      command_id: "native-command-1",
    });
    expect(
      test.coordinator.getBackgroundState({
        owner: undefined,
        terminalId: completed.terminal_id,
      }),
    ).toMatchObject({ exit_code: 134, signal: 6 });
    test.coordinator.dispose();
  });
  it("reserves before approval and starts one interactive shell only when consumed", async () => {
    const test = harness();
    const assigned = vi.fn();
    const prepared = await test.coordinator.prepareNativeExecution(
      {
        owner: undefined,
        command: "printf native",
        cwd: "/workspace",
        env: { EXACT: "value" },
        onTerminalAssigned: assigned,
      },
      security,
    );

    expect(test.prepareShell).not.toHaveBeenCalled();
    expect(test.runtime.prepareChannel).not.toHaveBeenCalled();
    expect(test.coordinator.listTerminals({ owner: undefined })).toEqual([
      { id: "native-agent-1", name: "AgentLink", busy: true },
    ]);

    const completion = prepared.execute();
    await flush();
    expect(test.prepareShell).toHaveBeenCalledWith({
      channelId: "native-agent-1",
      cwd: "/workspace",
      env: expect.objectContaining({
        AGENTLINK: "1",
        GIT_TERMINAL_PROMPT: "0",
        EXACT: "value",
      }),
    });
    expect(test.runtime.prepareChannel).toHaveBeenCalledOnce();
    expect(test.commands[0]).toEqual({
      channelId: "native-agent-1",
      commandId: "native-command-1",
      generation: 1,
      command: "printf native",
      cwd: "/workspace",
      isolateShellState: true,
      onShellCommandEnd: expect.any(Function),
    });
    expect(test.starts[0]).toHaveBeenCalledOnce();
    expect(assigned).toHaveBeenCalledWith("native-agent-1", {
      commandId: expect.any(String),
    });

    await finish(test.processes[0], "native\r\n", 0);
    await expect(completion).resolves.toMatchObject({
      exit_code: 0,
      output: "native\n",
      terminal_id: "native-agent-1",
      execution_mode: "native_pty",
      security,
    });
  });

  it("cancels startup when the channel closes during shell preparation", async () => {
    const test = harness();
    const preparation = deferred<MaterializedHostShellBootstrap>();
    const preparedBootstrap = bootstrap("/workspace");
    test.prepareShell.mockImplementationOnce(() => preparation.promise);

    const result = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf closed",
      cwd: "/workspace",
    });
    await flush();
    expect(test.coordinator.closeTerminals({ owner: undefined })).toEqual({
      closed: 1,
    });
    preparation.resolve(preparedBootstrap);

    await expect(result).rejects.toThrow(
      "Native Agent terminal target changed during startup",
    );
    expect(preparedBootstrap.mode).toBe("integrated");
    if (preparedBootstrap.mode === "integrated") {
      expect(preparedBootstrap.cleanup).toHaveBeenCalledOnce();
    }
    expect(test.runtime.prepareChannel).not.toHaveBeenCalled();
    expect(test.runtime.createCommand).not.toHaveBeenCalled();
    expect(test.liveChannels).toEqual(new Set());
  });

  it("re-checks dispatch authority after shell startup and never writes a revoked command", async () => {
    const test = harness();
    const preparation = deferred<MaterializedHostShellBootstrap>();
    test.prepareShell.mockImplementationOnce(() => preparation.promise);
    let revoked = false;
    const assertDispatchAllowed = vi.fn(() => {
      if (revoked) throw new TerminalDispatchRevokedError("human input");
    });

    const result = test.coordinator.executeCommand({
      owner: undefined,
      command: "git push",
      cwd: "/workspace",
      assertDispatchAllowed,
    });
    await flush();
    revoked = true;
    preparation.resolve(bootstrap("/workspace"));

    await expect(result).rejects.toBeInstanceOf(TerminalDispatchRevokedError);
    expect(assertDispatchAllowed).toHaveBeenCalledOnce();
    expect(test.runtime.createCommand).not.toHaveBeenCalled();
  });

  it("closes a runtime channel created after its terminal closes during preparation", async () => {
    const test = harness();
    const channelPreparation = deferred<void>();
    vi.mocked(test.runtime.prepareChannel).mockImplementationOnce(
      async (request) => {
        test.channelRequests.push(request);
        test.liveChannels.add(request.channelId);
        await channelPreparation.promise;
      },
    );

    const result = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf closed",
      cwd: "/workspace",
    });
    await flush();
    expect(test.liveChannels).toEqual(new Set(["native-agent-1"]));
    expect(test.coordinator.closeTerminals({ owner: undefined })).toEqual({
      closed: 1,
    });
    channelPreparation.resolve();

    await expect(result).rejects.toThrow(
      "Native Agent terminal target changed during startup",
    );
    expect(test.runtime.closeChannel).toHaveBeenCalledWith("native-agent-1");
    expect(test.runtime.createCommand).not.toHaveBeenCalled();
    expect(test.liveChannels).toEqual(new Set());
  });

  it("reserves separate terminals for parallel prepared executions", async () => {
    const test = harness();
    const firstPrepared = await test.coordinator.prepareNativeExecution(
      { owner: undefined, command: "printf first", cwd: "/workspace" },
      security,
    );
    const secondPrepared = await test.coordinator.prepareNativeExecution(
      { owner: undefined, command: "printf second", cwd: "/workspace" },
      security,
    );

    expect(test.coordinator.listTerminals({ owner: undefined })).toEqual([
      { id: "native-agent-1", name: "AgentLink", busy: true },
      { id: "native-agent-2", name: "AgentLink", busy: true },
    ]);

    const first = firstPrepared.execute();
    const second = secondPrepared.execute();
    await flush();
    expect(test.processes.map((process) => process.identity.channelId)).toEqual(
      ["native-agent-1", "native-agent-2"],
    );

    await finish(test.processes[0], "first\r\n");
    await finish(test.processes[1], "second\r\n");
    await expect(first).resolves.toMatchObject({
      terminal_id: "native-agent-1",
      output: "first\n",
    });
    await expect(second).resolves.toMatchObject({
      terminal_id: "native-agent-2",
      output: "second\n",
    });
  });

  it("reserves separate terminals for parallel direct executions", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf first",
      cwd: "/workspace",
    });
    const second = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf second",
      cwd: "/workspace",
    });
    await flush();

    expect(test.processes.map((process) => process.identity.channelId)).toEqual(
      ["native-agent-1", "native-agent-2"],
    );
    await finish(test.processes[0], "first\r\n");
    await finish(test.processes[1], "second\r\n");
    await expect(first).resolves.toMatchObject({
      terminal_id: "native-agent-1",
    });
    await expect(second).resolves.toMatchObject({
      terminal_id: "native-agent-2",
    });
  });

  it("admits queued foreground commands one at a time", async () => {
    const test = harness();
    const running = Array.from({ length: 4 }, (_, index) =>
      test.coordinator.executeCommand({
        owner: undefined,
        command: `printf ${index}`,
        cwd: `/workspace/${index}`,
      }),
    );
    await flush();
    expect(test.processes).toHaveLength(4);

    const fifth = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf fifth",
      cwd: "/workspace/fifth",
    });
    const sixth = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf sixth",
      cwd: "/workspace/sixth",
    });
    await flush();
    expect(test.processes).toHaveLength(4);

    await finish(test.processes[0], "zero\r\n");
    await vi.waitFor(() => expect(test.processes).toHaveLength(5));
    expect(test.processes.map((process) => process.identity.channelId)).toEqual(
      [
        "native-agent-1",
        "native-agent-2",
        "native-agent-3",
        "native-agent-4",
        "native-agent-5",
      ],
    );

    await finish(test.processes[4], "fifth\r\n");
    await vi.waitFor(() => expect(test.processes).toHaveLength(6));
    expect(test.processes.map((process) => process.identity.channelId)).toEqual(
      [
        "native-agent-1",
        "native-agent-2",
        "native-agent-3",
        "native-agent-4",
        "native-agent-5",
        "native-agent-6",
      ],
    );

    await Promise.all([
      ...test.processes.slice(1, 4).map((process) => finish(process)),
      finish(test.processes[5], "sixth\r\n"),
    ]);
    await expect(Promise.all([...running, fifth, sixth])).resolves.toHaveLength(
      6,
    );
  });

  it("bounds implicit channels and reclaims the oldest idle channel", async () => {
    const test = harness();
    const running = Array.from({ length: 4 }, (_, index) =>
      test.coordinator.executeCommand({
        owner: undefined,
        command: `printf ${index}`,
        cwd: `/workspace/${index}`,
      }),
    );
    await flush();
    for (const process of test.processes) await finish(process);
    await Promise.all(running);
    expect(test.coordinator.listTerminals({ owner: undefined })).toHaveLength(
      4,
    );

    const replacement = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf replacement",
      cwd: "/workspace/replacement",
    });
    await flush();
    await vi.waitFor(() => expect(test.processes).toHaveLength(5));
    await finish(test.processes[4], "replacement\r\n");
    await expect(replacement).resolves.toMatchObject({
      terminal_id: "native-agent-5",
    });
    expect(test.runtime.closeChannel).toHaveBeenCalledWith("native-agent-1");
    expect(test.coordinator.listTerminals({ owner: undefined })).toHaveLength(
      4,
    );
  });

  it("keeps foreground capacity available while background commands occupy terminals", async () => {
    const test = harness();
    await Promise.all(
      Array.from({ length: 4 }, (_, index) =>
        test.coordinator.executeCommand({
          owner: undefined,
          command: `sleep ${index}`,
          cwd: `/workspace/${index}`,
          background: true,
        }),
      ),
    );
    expect(test.processes).toHaveLength(4);

    const foreground = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf foreground",
      cwd: "/workspace/foreground",
    });
    await flush();
    await vi.waitFor(() => expect(test.processes).toHaveLength(5));
    await finish(test.processes[4], "foreground\r\n");
    await expect(foreground).resolves.toMatchObject({
      terminal_id: "native-agent-5",
      output: "foreground\n",
    });
    expect(test.coordinator.listTerminals({ owner: undefined })).toHaveLength(
      5,
    );
  });

  it("frees pool capacity when foreground commands time out", async () => {
    const test = harness();
    const timedOut = Array.from({ length: 4 }, (_, index) =>
      test.coordinator.executeCommand({
        owner: undefined,
        command: `sleep ${index}`,
        cwd: `/workspace/${index}`,
        timeout: 1,
      }),
    );
    await flush();
    const results = await Promise.all(timedOut);
    expect(results.every((result) => result.timed_out)).toBe(true);

    const foreground = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf foreground",
      cwd: "/workspace/foreground",
    });
    await flush();
    await vi.waitFor(() => expect(test.processes).toHaveLength(5));
    await finish(test.processes[4], "foreground\r\n");
    await expect(foreground).resolves.toMatchObject({
      terminal_id: "native-agent-5",
    });
  });

  it("returns detached channels to the pool when their background command finishes", async () => {
    const test = harness();
    await Promise.all(
      Array.from({ length: 2 }, (_, index) =>
        test.coordinator.executeCommand({
          owner: undefined,
          command: `sleep ${index}`,
          cwd: "/workspace",
          background: true,
        }),
      ),
    );
    await finish(test.processes[0], "done\r\n");

    const reused = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf reused",
      cwd: "/workspace",
    });
    await flush();
    expect(test.processes).toHaveLength(3);
    expect(test.processes[2]?.identity.channelId).toBe("native-agent-1");
    await finish(test.processes[2], "reused\r\n");
    await expect(reused).resolves.toMatchObject({
      terminal_id: "native-agent-1",
      output: "reused\n",
    });
  });

  it("names the busy terminals and commands when foreground admission times out", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const running = Array.from({ length: 4 }, (_, index) =>
        test.coordinator.executeCommand({
          owner: undefined,
          command: `sleep ${index}`,
          cwd: `/workspace/${index}`,
        }),
      );
      await flush();
      expect(test.processes).toHaveLength(4);

      const blocked = test.coordinator.executeCommand({
        owner: undefined,
        command: "printf blocked",
        cwd: "/workspace/blocked",
      });
      const outcome = expect(blocked).rejects.toThrow(
        /Native Agent terminal pool exhausted by native-agent-1 \(running `sleep 0`\)/,
      );
      await vi.advanceTimersByTimeAsync(31_000);
      await outcome;

      for (const process of test.processes) await finish(process);
      await Promise.all(running);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves an explicit terminal name instead of the AgentLink default", async () => {
    const test = harness();
    const pending = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf named",
      cwd: "/workspace",
      terminal_name: "Server",
    });
    await flush();

    expect(test.coordinator.listTerminals({ owner: undefined })).toEqual([
      { id: "native-agent-1", name: "Server", busy: true },
    ]);
    await finish(test.processes[0], "named\r\n", 0);
    await expect(pending).resolves.toMatchObject({ terminal_name: "Server" });
  });

  it("reuses one implicit shell while forwarding cwd and isolating each command's shell state", async () => {
    const test = harness();
    const cwd = "/workspace/generated fixture's directory";
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "export NATIVE_STATE=ready",
      cwd,
    });
    await flush();
    await finish(test.processes[0], "", 0);
    await first;

    const second = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf ${NATIVE_STATE-unset}",
      cwd,
    });
    await flush();
    await finish(test.processes[1], "unset\r\n", 0);
    await expect(second).resolves.toMatchObject({
      terminal_id: "native-agent-1",
      output: "unset\n",
    });

    expect(test.commands).toMatchObject([
      { command: "export NATIVE_STATE=ready", cwd, isolateShellState: true },
      { command: "printf ${NATIVE_STATE-unset}", cwd, isolateShellState: true },
    ]);
    expect(test.prepareShell).toHaveBeenCalledOnce();
    expect(test.runtime.prepareChannel).toHaveBeenCalledOnce();
    expect(test.runtime.createCommand).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "excludes manual input from unnamed reuse (while active: %s)",
    async (whileActive) => {
      const test = harness();
      const first = test.coordinator.executeCommand({
        owner: undefined,
        command: "printf first",
        cwd: "/workspace",
      });
      await flush();
      if (!whileActive) {
        await finish(test.processes[0], "first\r\n");
        await first;
      }
      const input = "sh run_demo.sh --window";
      expect(test.coordinator.write("native-agent-1", input)).toBe(true);
      if (whileActive) {
        await finish(test.processes[0], "first\r\n");
        await first;
      }

      const second = test.coordinator.executeCommand({
        owner: undefined,
        command: "printf validation",
        cwd: "/workspace",
      });
      await flush();
      expect(test.commands[1]).toMatchObject({ channelId: "native-agent-2" });
      await finish(test.processes[1], "validation\r\n");
      await second;
      expect(test.runtime.write).toHaveBeenCalledExactlyOnceWith(
        "native-agent-1",
        input,
      );
      expect(test.runtime.closeChannel).not.toHaveBeenCalled();
      expect(test.processes[0].interrupt).not.toHaveBeenCalled();
      expect(test.processes[0].terminate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["", true],
    ["unfinished", false],
  ] as const)(
    "retains unnamed reuse for input %j accepted=%s",
    async (input, accepted) => {
      const test = harness();
      const first = test.coordinator.executeCommand({
        owner: undefined,
        command: "printf first",
        cwd: "/workspace",
      });
      await flush();
      await finish(test.processes[0], "first\r\n");
      await first;
      vi.mocked(test.runtime.write).mockReturnValueOnce(accepted);
      expect(test.coordinator.write("native-agent-1", input)).toBe(accepted);
      const second = test.coordinator.executeCommand({
        owner: undefined,
        command: "printf second",
        cwd: "/workspace",
      });
      await flush();
      expect(test.commands[1]).toMatchObject({
        channelId: "native-agent-1",
        isolateShellState: true,
      });
      await finish(test.processes[1], "second\r\n");
      await second;
    },
  );

  it("rejects a prepared unnamed command after manual input without starting or closing its shell", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf first",
      cwd: "/workspace",
    });
    await flush();
    await finish(test.processes[0], "first\r\n");
    await first;
    const prepared = await test.coordinator.prepareNativeExecution(
      { owner: undefined, command: "printf validation", cwd: "/workspace" },
      security,
    );
    expect(
      test.coordinator.write("native-agent-1", "unfinished --window"),
    ).toBe(true);
    await expect(prepared.execute()).rejects.toThrow(
      "manual input before dispatch",
    );
    expect(test.runtime.createCommand).toHaveBeenCalledTimes(1);
    expect(test.starts).toHaveLength(1);
    expect(test.runtime.closeChannel).not.toHaveBeenCalled();
    prepared.dispose();
    const next = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf safe",
      cwd: "/workspace",
    });
    await flush();
    expect(test.commands[1]).toMatchObject({ channelId: "native-agent-2" });
    await finish(test.processes[1], "safe\r\n");
    await next;
  });

  it("rejects manual input during unnamed shell startup without clearing or closing it", async () => {
    const test = harness();
    const startup = deferred<void>();
    const prepareChannel = test.runtime.prepareChannel;
    vi.mocked(test.runtime.prepareChannel).mockImplementationOnce(
      async (request) => {
        await prepareChannel(request);
        await startup.promise;
      },
    );
    const command = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf validation",
      cwd: "/workspace",
    });
    await flush();
    expect(test.coordinator.write("native-agent-1", "unfinished")).toBe(true);
    const rejected = expect(command).rejects.toThrow(
      "manual input before dispatch",
    );
    startup.resolve();
    await rejected;
    expect(test.runtime.createCommand).not.toHaveBeenCalled();
    expect(test.runtime.closeChannel).not.toHaveBeenCalled();
    expect(test.runtime.write).toHaveBeenCalledExactlyOnceWith(
      "native-agent-1",
      "unfinished",
    );
  });

  it("preserves explicitly targeted dispatch after manual input", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf first",
      cwd: "/workspace",
    });
    await flush();
    await finish(test.processes[0], "first\r\n");
    await first;
    const prepared = await test.coordinator.prepareNativeExecution(
      {
        owner: undefined,
        command: "printf explicit",
        cwd: "/workspace",
        terminal_id: "native-agent-1",
      },
      security,
    );
    expect(test.coordinator.write("native-agent-1", "\r")).toBe(true);
    const explicit = prepared.execute();
    await flush();
    expect(test.commands[1]).toMatchObject({ channelId: "native-agent-1" });
    expect(test.commands[1].isolateShellState).toBeUndefined();
    await finish(test.processes[1], "explicit\r\n");
    await explicit;
    prepared.dispose();
  });

  it("preserves persistent-shell semantics for an explicitly named terminal", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "export NATIVE_STATE=ready",
      cwd: "/workspace",
      terminal_name: "Persistent",
    });
    await flush();
    await finish(test.processes[0], "", 0);
    await first;

    const second = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf $NATIVE_STATE",
      cwd: "/workspace",
      terminal_name: "Persistent",
    });
    await flush();
    await finish(test.processes[1], "ready\r\n", 0);
    await second;

    expect(test.commands).toMatchObject([
      { command: "export NATIVE_STATE=ready" },
      { command: "printf $NATIVE_STATE" },
    ]);
    expect(test.commands.every((request) => !request.isolateShellState)).toBe(
      true,
    );
  });

  it("removes an explicitly targeted implicit terminal from unnamed reuse", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf first",
      cwd: "/workspace",
    });
    await flush();
    await finish(test.processes[0], "first\r\n");
    const firstResult = await first;

    const targeted = test.coordinator.executeCommand({
      owner: undefined,
      command: "export TARGETED_STATE=ready",
      cwd: "/workspace",
      terminal_id: firstResult.terminal_id,
    });
    await flush();
    await finish(test.processes[1], "", 0);
    await targeted;

    const unrelated = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf ${TARGETED_STATE-unset}",
      cwd: "/workspace",
    });
    await flush();
    await finish(test.processes[2], "unset\r\n");
    const unrelatedResult = await unrelated;

    expect(unrelatedResult.terminal_id).toBe("native-agent-2");
    expect(test.commands).toMatchObject([
      { command: "printf first", isolateShellState: true },
      { command: "export TARGETED_STATE=ready" },
      { command: "printf ${TARGETED_STATE-unset}", isolateShellState: true },
    ]);
  });

  it.each(["terminal_id", "terminal_name"] as const)(
    "forwards a different cwd for runtime repair when targeting by %s",
    async (targetKind) => {
      const test = harness();
      const first = test.coordinator.executeCommand({
        owner: undefined,
        command: "cd nested",
        cwd: "/workspace",
        terminal_name: "Persistent",
      });
      await flush();
      await finish(test.processes[0], "");
      await first;
      test.channelRequests[0].onCwd("/workspace/nested");
      const second = test.coordinator.executeCommand({
        owner: undefined,
        command: "pwd",
        cwd: "/workspace",
        [targetKind]:
          targetKind === "terminal_id" ? "native-agent-1" : "Persistent",
      });
      await flush();
      expect(test.commands[1]).toMatchObject({
        cwd: "/workspace",
        command: "pwd",
      });
      await finish(test.processes[1], "/workspace");
      await second;
      expect(test.prepareShell).toHaveBeenCalledOnce();
    },
  );

  it("identifies changed, added, and omitted env keys without exposing values or dispatching", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "true",
      cwd: "/workspace",
      env: { CHANGED: "secret-old", OMITTED: "secret-omitted", SAME: "same" },
    });
    await flush();
    await finish(test.processes[0], "");
    await first;
    const error = await test.coordinator
      .executeCommand({
        owner: undefined,
        command: "pwd",
        cwd: "/workspace",
        terminal_id: "native-agent-1",
        env: { CHANGED: "secret-new", ADDED: "secret-added", SAME: "same" },
      })
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({
      code: "native_command_environment_mismatch",
      environmentKeys: ["ADDED", "CHANGED", "OMITTED"],
      environmentKeyCount: 3,
    });
    expect(JSON.stringify(error)).not.toContain("secret");
    expect(test.commands).toHaveLength(1);
    expect(test.starts).toHaveLength(1);
    expect(test.prepareShell).toHaveBeenCalledOnce();
  });

  it("creates another shell for incompatible implicit cwd or environment", async () => {
    const test = harness();
    const first = test.coordinator.executeCommand({
      owner: undefined,
      command: "pwd",
      cwd: "/workspace",
      env: { A: "one" },
    });
    await flush();
    await finish(test.processes[0], "/workspace\r\n");
    await first;

    const second = test.coordinator.executeCommand({
      owner: undefined,
      command: "pwd",
      cwd: "/other",
      env: { A: "two" },
    });
    await flush();
    await finish(test.processes[1], "/other\r\n");
    await expect(second).resolves.toMatchObject({
      terminal_id: "native-agent-2",
    });
    expect(test.prepareShell).toHaveBeenCalledTimes(2);
  });

  it("reuses within an owner generation, refreshes attribution, and rejects the next generation", async () => {
    const test = harness();
    const rootOwner: TerminalExecutionOwner = {
      scopeId: "tab-1",
      displayLabel: "T1",
      generation: 1,
      authoritySessionId: "root-session",
    };
    const childOwner = { ...rootOwner, authoritySessionId: "child-session" };
    const nextGeneration = {
      ...rootOwner,
      generation: 2,
      authoritySessionId: "replacement-session",
    };

    const first = test.coordinator.executeCommand({
      owner: rootOwner,
      command: "pwd",
      cwd: "/workspace",
    });
    await flush();
    await finish(test.processes[0], "/workspace\r\n");
    const firstResult = await first;

    const second = test.coordinator.executeCommand({
      owner: childOwner,
      command: "pwd",
      cwd: "/workspace",
    });
    await flush();
    await finish(test.processes[1], "/workspace\r\n");
    const secondResult = await second;

    expect(secondResult.terminal_id).toBe(firstResult.terminal_id);
    expect(test.coordinator.listTerminals({ owner: childOwner })).toEqual([
      expect.objectContaining({
        id: firstResult.terminal_id,
        owner: childOwner,
      }),
    ]);
    expect(test.coordinator.listTerminals({ owner: nextGeneration })).toEqual(
      [],
    );
    expect(
      test.coordinator.getBackgroundState({
        owner: nextGeneration,
        terminalId: firstResult.terminal_id,
      }),
    ).toBeUndefined();
    expect(
      test.coordinator.interruptTerminal({
        owner: nextGeneration,
        terminalId: firstResult.terminal_id,
      }),
    ).toBe(false);
    await expect(
      test.coordinator.executeCommand({
        owner: nextGeneration,
        command: "pwd",
        cwd: "/workspace",
        terminal_id: firstResult.terminal_id,
      }),
    ).rejects.toThrow("terminal not found");
  });

  it("hands a foreground command to background execution on assignment", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const deferredFinalization = vi.fn();
      const finalized = vi.fn();
      let detached = false;
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "sleep 10",
        cwd: "/workspace",
        timeout: 100,
        onTerminalAssigned: (terminalId) => {
          detached = test.coordinator.detachTerminal({
            owner: undefined,
            terminalId,
          });
        },
        onCommandFinalizationDeferred: deferredFinalization,
        onCommandFinalized: finalized,
      });
      await flush();

      const result = await resultPromise;
      expect(result).toMatchObject({
        terminal_id: "native-agent-1",
        backgrounded: true,
        is_running: true,
        command_sent: true,
        retry_safe: false,
      });
      expect(result).not.toHaveProperty("process_launched");
      expect(detached).toBe(true);
      expect(test.starts[0]).toHaveBeenCalledOnce();
      expect(
        test.coordinator.detachTerminal({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toBe(false);
      expect(deferredFinalization).toHaveBeenCalledOnce();
      expect(finalized).not.toHaveBeenCalled();

      const process = test.processes[0];
      process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
      await flush();
      process.emit({ type: "data", data: "still running\r\n" });
      await vi.advanceTimersByTimeAsync(100);
      expect(process.interrupt).not.toHaveBeenCalled();
      expect(process.terminate).not.toHaveBeenCalled();
      expect(
        test.coordinator.getBackgroundState({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toMatchObject({
        is_running: true,
        state: "running",
        output: "still running\n",
      });

      process.completionDeferred.resolve({ exitCode: 0, timedOut: false });
      await flush();
      expect(finalized).toHaveBeenCalledOnce();
      expect(
        test.coordinator.detachTerminal({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toBe(false);
      test.coordinator.closeTerminals({ owner: undefined });
      expect(finalized).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("detaches a running foreground command and clears its timeout", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const deferredFinalization = vi.fn();
      const finalized = vi.fn();
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "sleep 10",
        cwd: "/workspace",
        timeout: 100,
        onCommandFinalizationDeferred: deferredFinalization,
        onCommandFinalized: finalized,
      });
      await flush();
      const process = test.processes[0];
      process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
      await flush();

      expect(
        test.coordinator.detachTerminal({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toBe(true);
      await expect(resultPromise).resolves.toMatchObject({
        terminal_id: "native-agent-1",
        backgrounded: true,
        is_running: true,
      });
      await vi.advanceTimersByTimeAsync(200);

      expect(process.interrupt).not.toHaveBeenCalled();
      expect(process.terminate).not.toHaveBeenCalled();
      expect(deferredFinalization).toHaveBeenCalledOnce();
      expect(finalized).not.toHaveBeenCalled();
      expect(
        test.coordinator.getBackgroundState({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toMatchObject({ is_running: true, state: "running" });

      process.completionDeferred.resolve({ exitCode: 0, timedOut: false });
      await flush();
      expect(finalized).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves completion when detach is requested in the same turn", async () => {
    const test = harness();
    const deferredFinalization = vi.fn();
    const resultPromise = test.coordinator.executeCommand({
      owner: undefined,
      command: "printf done",
      cwd: "/workspace",
      onCommandFinalizationDeferred: deferredFinalization,
    });
    await flush();
    const process = test.processes[0];
    process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
    process.emit({ type: "data", data: "done\r\n" });
    process.completionDeferred.resolve({ exitCode: 0, timedOut: false });
    expect(
      test.coordinator.detachTerminal({
        owner: undefined,
        terminalId: "native-agent-1",
      }),
    ).toBe(true);

    const result = await resultPromise;
    expect(result).toMatchObject({ exit_code: 0, is_running: false });
    expect(result).not.toHaveProperty("backgrounded");
    expect(deferredFinalization).not.toHaveBeenCalled();
  });

  it("preserves foreground process failures", async () => {
    const test = harness();
    const result = test.coordinator.executeCommand({
      owner: undefined,
      command: "fail",
      cwd: "/workspace",
    });
    await flush();

    test.processes[0].completionDeferred.reject(new Error("pty failed"));

    await expect(result).rejects.toThrow("pty failed");
    expect(
      test.coordinator.detachTerminal({
        owner: undefined,
        terminalId: "native-agent-1",
      }),
    ).toBe(false);
  });

  it("terminates a foreground native command after a high-confidence prompt stays inactive", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "mise test",
        cwd: "/workspace",
      });
      await flush();
      const process = test.processes[0];
      process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
      await flush();
      process.terminate.mockImplementation(() => {
        process.completionDeferred.resolve({
          exitCode: 143,
          signal: 15,
          timedOut: false,
        });
        return true;
      });

      process.emit({
        type: "data",
        data: "mise config files are not trusted. Trust them? Yes/No/All ",
      });
      await vi.advanceTimersByTimeAsync(INTERACTIVE_PROMPT_GRACE_MS - 1);
      expect(process.terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(process.terminate).toHaveBeenCalledOnce();

      const result = await resultPromise;
      expect(result).toMatchObject({
        exit_code: 143,
        termination_reason: "interactive_prompt",
        interactive_prompt: {
          kind: "confirmation",
          confidence: "high",
          evidence: "mise config files are not trusted. Trust them? Yes/No/All",
        },
        is_running: false,
      });
      expect(
        test.coordinator.getBackgroundState({
          owner: undefined,
          terminalId: result.terminal_id,
        }),
      ).toMatchObject({
        state: "interactive_prompt",
        termination_reason: "interactive_prompt",
        interactive_prompt: {
          evidence: "mise config files are not trusted. Trust them? Yes/No/All",
        },
      });

      test.channelRequests[0].onClosed();
      expect(
        test.coordinator.getRecentlyClosedTerminals({ owner: undefined }),
      ).toEqual([
        expect.objectContaining({
          id: result.terminal_id,
          state: "interactive_prompt",
          termination_reason: "interactive_prompt",
          interactive_prompt: expect.objectContaining({
            evidence:
              "mise config files are not trusted. Trust them? Yes/No/All",
          }),
        }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the foreground native watchdog at shell command-end before prompt rendering", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "prints-prompt-like-tail",
        cwd: "/workspace",
      });
      await flush();
      const process = test.processes[0];
      process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
      await flush();

      process.emit({ type: "data", data: "Continue? " });
      await vi.advanceTimersByTimeAsync(INTERACTIVE_PROMPT_GRACE_MS - 1);
      test.commands[0].onShellCommandEnd?.();
      await vi.advanceTimersByTimeAsync(INTERACTIVE_PROMPT_GRACE_MS);
      expect(process.terminate).not.toHaveBeenCalled();

      process.completionDeferred.resolve({ exitCode: 0, timedOut: false });
      await expect(resultPromise).resolves.toMatchObject({ exit_code: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels the foreground native watchdog when later output clears the prompt", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "interactive-native",
        cwd: "/workspace",
      });
      await flush();
      const process = test.processes[0];
      process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
      await flush();

      process.emit({ type: "data", data: "Continue? " });
      await vi.advanceTimersByTimeAsync(INTERACTIVE_PROMPT_GRACE_MS - 100);
      process.emit({ type: "data", data: "\rWorking...\n" });
      await vi.advanceTimersByTimeAsync(INTERACTIVE_PROMPT_GRACE_MS);
      expect(process.terminate).not.toHaveBeenCalled();

      process.completionDeferred.resolve({ exitCode: 0, timedOut: false });
      await expect(resultPromise).resolves.toMatchObject({ exit_code: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves background native prompts observation-only", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      await test.coordinator.executeCommand({
        owner: undefined,
        command: "interactive-native-server",
        cwd: "/workspace",
        background: true,
      });
      const process = test.processes[0];
      process.readyDeferred.resolve({ pid: 2, pgid: 2, backend: "native-pty" });
      await flush();
      process.emit({ type: "data", data: "Continue? " });

      await vi.advanceTimersByTimeAsync(INTERACTIVE_PROMPT_GRACE_MS * 2);
      expect(process.terminate).not.toHaveBeenCalled();
      expect(
        test.coordinator.getBackgroundState({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toMatchObject({ is_running: true, state: "running" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports background output, interrupt, and deferred cleanup", async () => {
    const test = harness();
    const deferredFinalization = vi.fn();
    const finalized = vi.fn();
    const resultPromise = test.coordinator.executeCommand({
      owner: undefined,
      command: "sleep 10",
      cwd: "/workspace",
      background: true,
      onCommandFinalizationDeferred: deferredFinalization,
      onCommandFinalized: finalized,
    });
    await flush();
    const result = await resultPromise;

    expect(result).toMatchObject({
      exit_code: null,
      backgrounded: true,
      is_running: true,
      execution_mode: "native_pty",
    });
    expect(deferredFinalization).toHaveBeenCalledOnce();
    expect(
      test.coordinator.interruptTerminal({
        owner: undefined,
        terminalId: result.terminal_id,
      }),
    ).toBe(true);
    expect(test.runtime.interrupt).toHaveBeenCalledWith(result.terminal_id);

    test.processes[0].readyDeferred.resolve({
      pid: 2,
      pgid: 2,
      backend: "native-pty",
    });
    await flush();
    test.processes[0].emit({ type: "data", data: "partial\r\n" });
    test.processes[0].completionDeferred.resolve({
      exitCode: 130,
      timedOut: false,
    });
    await flush();

    expect(finalized).toHaveBeenCalledOnce();
    expect(
      test.coordinator.getBackgroundState({
        owner: undefined,
        terminalId: result.terminal_id,
      }),
    ).toMatchObject({
      is_running: false,
      state: "completed",
      exit_code: 130,
      output: "partial\n",
    });
  });

  it("closes commands that time out before shell integration confirms start", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const finalized = vi.fn();
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "python -c 'print(1)'",
        cwd: "/workspace",
        timeout: 25,
        onCommandFinalized: finalized,
      });
      await flush();

      await vi.advanceTimersByTimeAsync(25);
      const result = await resultPromise;
      expect(result).toMatchObject({
        timed_out: true,
        is_running: false,
        command_sent: true,
        retry_safe: false,
        failure_stage: "launch",
        execution_mode: "native_pty",
        output_warning: expect.stringContaining("Execution state is unknown"),
      });
      expect(result).not.toHaveProperty("process_launched");
      expect(test.runtime.closeChannel).toHaveBeenCalledWith("native-agent-1");
      expect(test.coordinator.listTerminals({ owner: undefined })).toEqual([]);
      expect(finalized).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns timed-out commands as running and finalizes when they exit", async () => {
    vi.useFakeTimers();
    try {
      const test = harness();
      const finalized = vi.fn();
      const resultPromise = test.coordinator.executeCommand({
        owner: undefined,
        command: "sleep 10",
        cwd: "/workspace",
        timeout: 25,
        onCommandFinalized: finalized,
      });
      await flush();
      test.processes[0].readyDeferred.resolve({
        pid: 3,
        pgid: 3,
        backend: "native-pty",
      });
      await vi.advanceTimersByTimeAsync(25);
      await expect(resultPromise).resolves.toMatchObject({
        timed_out: true,
        is_running: true,
        execution_mode: "native_pty",
      });
      expect(
        test.coordinator.detachTerminal({
          owner: undefined,
          terminalId: "native-agent-1",
        }),
      ).toBe(false);
      expect(finalized).not.toHaveBeenCalled();

      test.processes[0].completionDeferred.resolve({
        exitCode: 0,
        timedOut: false,
      });
      await flush();
      expect(finalized).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes the logical channel when its persistent shell exits unexpectedly", async () => {
    const test = harness();
    const result = await test.coordinator.executeCommand({
      owner: undefined,
      command: "pwd",
      cwd: "/workspace",
      background: true,
    });
    expect(test.coordinator.listTerminals({ owner: undefined })).toHaveLength(
      1,
    );

    test.channelRequests[0].onClosed();

    expect(test.coordinator.listTerminals({ owner: undefined })).toEqual([]);
    expect(
      test.coordinator.getRecentlyClosedTerminals({ owner: undefined }),
    ).toEqual([
      expect.objectContaining({
        id: result.terminal_id,
        state: "unknown_termination",
      }),
    ]);
    expect(test.processes[0].dispose).toHaveBeenCalledOnce();
  });

  it("closes only Native Agent shells and records recent state", async () => {
    const test = harness();
    const result = await test.coordinator.executeCommand({
      owner: undefined,
      command: "watch",
      cwd: "/workspace",
      background: true,
    });

    expect(
      test.coordinator.closeTerminals({
        owner: undefined,
        names: ["host-terminal-1"],
      }),
    ).toEqual({
      closed: 0,
      not_found: ["host-terminal-1"],
    });
    expect(test.runtime.closeChannel).not.toHaveBeenCalled();
    expect(
      test.coordinator.closeTerminals({
        owner: undefined,
        names: [result.terminal_id],
      }),
    ).toEqual({
      closed: 1,
    });
    expect(test.runtime.closeChannel).toHaveBeenCalledWith(result.terminal_id);
    expect(
      test.coordinator.getRecentlyClosedTerminals({ owner: undefined }),
    ).toEqual([
      expect.objectContaining({
        id: result.terminal_id,
        state: "unknown_termination",
      }),
    ]);
  });

  it("invalidates a prepared execution when its terminal closes", async () => {
    const test = harness();
    const prepared = await test.coordinator.prepareNativeExecution(
      { owner: undefined, command: "pwd", cwd: "/workspace" },
      security,
    );

    expect(
      test.coordinator.closeTerminals({
        owner: undefined,
        names: ["native-agent-1"],
      }),
    ).toEqual({
      closed: 1,
    });
    await expect(prepared.execute()).rejects.toThrow("reservation is stale");
    expect(test.prepareShell).not.toHaveBeenCalled();
    expect(test.runtime.prepareChannel).not.toHaveBeenCalled();
    expect(test.runtime.createCommand).not.toHaveBeenCalled();
  });

  it("releases an unconsumed reservation without materializing a shell", async () => {
    const test = harness();
    const prepared = await test.coordinator.prepareNativeExecution(
      { owner: undefined, command: "pwd", cwd: "/workspace" },
      security,
    );
    prepared.dispose();

    expect(test.prepareShell).not.toHaveBeenCalled();
    expect(test.runtime.prepareChannel).not.toHaveBeenCalled();
  });
});
