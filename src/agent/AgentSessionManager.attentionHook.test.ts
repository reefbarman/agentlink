import { describe, expect, it, vi } from "vitest";

import type { HookProcessRequest } from "../core/hooks/contracts.js";
import { HookRuntime } from "../core/hooks/HookRuntime.js";
import { parseHookSources } from "../core/hooks/hookConfig.js";
import { AgentSessionManager } from "./AgentSessionManager.js";

function managerWithHooks(onRun: (request: HookProcessRequest) => void) {
  const runtime = new HookRuntime({
    configuration: parseHookSources([
      {
        id: "test",
        content: JSON.stringify({
          hooks: {
            Notification: [{ hooks: [{ type: "command", command: "notify" }] }],
          },
        }),
      },
    ]),
    trust: () => true,
    processRunner: async (request) => {
      onRun(request);
      return {
        exitCode: 0,
        signal: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        outputLimitExceeded: false,
        durationMs: 1,
      };
    },
  });
  const getRuntime = vi.fn(async () => runtime);
  const manager = Object.create(
    AgentSessionManager.prototype,
  ) as AgentSessionManager;
  Object.assign(manager, {
    cwd: "/fallback",
    log: vi.fn(),
    hookRuntimeProvider: { getRuntime, invalidate: vi.fn() },
    sessions: new Map([
      [
        "s1",
        {
          id: "s1",
          title: "Fix the lights",
          model: "test-model",
          projectScope: { projectId: "p1", rootPath: "/repo" },
        },
      ],
    ]),
  });
  return { manager, getRuntime };
}

describe("AgentSessionManager.notifyAttentionHook", () => {
  it("passes Claude-compatible Notification input to the hook runtime", async () => {
    const runs: HookProcessRequest[] = [];
    const { manager, getRuntime } = managerWithHooks((request) =>
      runs.push(request),
    );

    manager.notifyAttentionHook({
      sessionId: "s1",
      notificationType: "idle_prompt",
      title: "AgentLink finished",
      message: "Shipped the fix.",
      taskStatus: "completed",
      openUrl: "vscode://agentlink.agentlink/focus-session?session=s1",
    });

    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(getRuntime).toHaveBeenCalledWith(
      { projectId: "p1", rootPath: "/repo" },
      "s1",
    );
    expect(runs[0]!.input).toEqual({
      session_id: "s1",
      transcript_path: null,
      cwd: "/repo",
      hook_event_name: "Notification",
      model: "test-model",
      permission_mode: "default",
      notification_type: "idle_prompt",
      title: "AgentLink finished",
      message: "Shipped the fix.",
      session_title: "Fix the lights",
      task_status: "completed",
      open_url: "vscode://agentlink.agentlink/focus-session?session=s1",
    });
  });

  it("ignores unknown sessions without loading hooks", () => {
    const { manager, getRuntime } = managerWithHooks(() => undefined);
    manager.notifyAttentionHook({
      sessionId: "missing",
      notificationType: "permission_prompt",
      title: "Command approval required",
      message: "Run npm test?",
    });
    expect(getRuntime).not.toHaveBeenCalled();
  });
});
