import { describe, expect, it, vi } from "vitest";

import type { AgentTurnEvent, AgentTurnResult } from "@agentlink/core";
import {
  WorkspaceBackgroundSupervisor,
  type WorkspaceBackgroundChange,
} from "./backgroundSupervisor.js";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

function completed(sessionId: string, text: string): AgentTurnResult {
  return {
    status: "completed",
    sessionId,
    turnId: `turn-${sessionId}`,
    sessionRevision: "revision-1",
    execution: {
      limits: {
        maxModelCalls: 0,
        maxToolCalls: 0,
        maxElapsedMs: 0,
        maxToolResultBytes: 0,
      },
      modelCalls: 1,
      toolCalls: 0,
      elapsedMs: 1,
      toolResultBytes: 0,
    },
    provenance: { requestedModel: undefined, resolvedModel: null },
    text,
    stopReason: "end_turn",
    usage: undefined,
  };
}

function suspended(sessionId: string): AgentTurnResult {
  return {
    status: "suspended",
    sessionId,
    turnId: `turn-${sessionId}`,
    sessionRevision: "revision-1",
    execution: {
      limits: {
        maxModelCalls: 0,
        maxToolCalls: 0,
        maxElapsedMs: 0,
        maxToolResultBytes: 0,
      },
      modelCalls: 1,
      toolCalls: 1,
      elapsedMs: 1,
      toolResultBytes: 0,
    },
    provenance: { requestedModel: undefined, resolvedModel: null },
    interaction: {
      interactionId: `approval-${sessionId}`,
      kind: "tool_authorization",
      summary: "Approve child write",
      toolCallId: "call-1",
      toolName: "write_file",
      effect: "write",
      displayContent: { kind: "file_write", path: "src/a.ts" },
    },
  };
}

async function fixture(
  options: {
    runTurn?: (
      sessionId: string,
      message: string,
      signal: AbortSignal,
      onEvent: (event: AgentTurnEvent) => void,
    ) => Promise<AgentTurnResult>;
    resumeInteraction?: (
      sessionId: string,
      decision: "allow" | "deny",
    ) => Promise<AgentTurnResult>;
    onAgentChanged?: (change: WorkspaceBackgroundChange) => void;
    now?: () => number;
    createChildSession?: Parameters<
      typeof WorkspaceBackgroundSupervisor.create
    >[0]["createChildSession"];
  } = {},
) {
  const root = await fs.mkdtemp(
    path.join(await fs.realpath(os.tmpdir()), "background-supervisor-"),
  );
  const projectRoot = path.join(root, "project");
  const stateDirectory = path.join(root, "state");
  await fs.mkdir(path.join(projectRoot, "src"), { recursive: true });
  let next = 0;
  const cancelSession = vi.fn(async () => undefined);
  const supervisor = await WorkspaceBackgroundSupervisor.create({
    stateDirectory,
    projectRoot,
    projectId: "project-a",
    createChildSession: async (request) =>
      options.createChildSession
        ? await options.createChildSession(request)
        : { sessionId: `child-${++next}` },
    onAgentChanged: options.onAgentChanged,
    now: options.now,
    runTurn: async (sessionId, message, runOptions) =>
      options.runTurn
        ? await options.runTurn(
            sessionId,
            message,
            runOptions.signal,
            runOptions.onEvent,
          )
        : completed(sessionId, message),
    resumeInteraction: async (sessionId, decision) =>
      options.resumeInteraction
        ? await options.resumeInteraction(sessionId, decision)
        : completed(sessionId, decision),
    cancelSession,
  });
  return { root, projectRoot, stateDirectory, supervisor, cancelSession };
}

function spawnRequest(pathValue: string) {
  return {
    callerSessionId: "parent-a",
    callerTurnId: "parent-turn-a",
    task: `Edit ${pathValue}`,
    message: `Work on ${pathValue}`,
    readScopes: [{ path: ".", kind: "directory" as const }],
    writeScopes: [{ path: pathValue, kind: "file" as const }],
  };
}

describe("WorkspaceBackgroundSupervisor", () => {
  it("rearms an early elapsed-budget timer without stopping the child before its deadline", async () => {
    let now = 1_000;
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const test = await fixture({
      now: () => now,
      runTurn: async (sessionId, _message, signal) => {
        started();
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return completed(sessionId, "stopped");
      },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const child = await test.supervisor.spawn({
        ...spawnRequest("src/a.ts"),
        taskClass: "review_code",
        writeScopes: [],
        budget: { maxElapsedMs: 40 },
      });
      await running;
      // Deliver the 60 ms timer while the supervisor clock is still at 59 ms.
      now = 1_059;
      await vi.advanceTimersByTimeAsync(60);
      expect(test.cancelSession).not.toHaveBeenCalled();
      expect(test.supervisor.list("parent-a")[0]?.lifecycle).toBe("running");
      now = 1_060;
      await vi.advanceTimersByTimeAsync(1);
      expect(test.cancelSession).toHaveBeenCalledOnce();
      expect(test.supervisor.list("parent-a")[0]).toMatchObject({
        childSessionId: child.childSessionId,
        resultState: "budget_exhausted",
        terminalReason: "budget_exhausted:elapsed_time",
        budgetUsage: { elapsedMs: 60 },
      });
    } finally {
      await test.supervisor.close();
      vi.useRealTimers();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("forwards explicit reasoning effort to the terminal child model", async () => {
    const createChildSession = vi.fn<
      Parameters<
        typeof WorkspaceBackgroundSupervisor.create
      >[0]["createChildSession"]
    >(async (request) => ({
      sessionId: "child-reasoning",
      model: { providerId: "test-provider", modelId: "test-model" },
      reasoningEffort: request.reasoningEffort,
    }));
    const test = await fixture({ createChildSession });
    try {
      const record = await test.supervisor.spawn({
        ...spawnRequest("src/a.ts"),
        reasoningEffort: "ultra",
      });

      expect(createChildSession).toHaveBeenCalledWith({
        parentSessionId: "parent-a",
        model: undefined,
        reasoningEffort: "ultra",
      });
      expect(record.reasoningEffort).toBe("ultra");
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("forgets a deleted parent's ended children, not running ones", async () => {
    let finish!: () => void;
    const released = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const test = await fixture({
      runTurn: async (sessionId, message) => {
        await released;
        return completed(sessionId, message);
      },
    });
    try {
      const child = await test.supervisor.spawn({
        ...spawnRequest("src/a.ts"),
        task: "Look into marker-3307",
        message: "slow marker-3307",
      });
      await expect(test.supervisor.forgetParent("parent-a")).rejects.toThrow(
        "background_child_running",
      );
      finish();
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          timeoutMs: 2_000,
        }),
      ).resolves.toMatchObject({ status: "completed" });
      await expect(test.supervisor.forgetParent("other")).resolves.toEqual([]);
      await expect(test.supervisor.forgetParent("parent-a")).resolves.toEqual([
        child.childSessionId,
      ]);
      expect(test.supervisor.list("parent-a")).toEqual([]);
      expect(
        test.supervisor.getRecordForSession(child.childSessionId),
      ).toBeUndefined();
      const state = await fs.readFile(
        path.join(test.stateDirectory, "background-agents.json"),
        "utf8",
      );
      expect(state).not.toContain("marker-3307");
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("reports lifecycle, phase, and tool changes once each without output deltas", async () => {
    const changes: WorkspaceBackgroundChange[] = [];
    const test = await fixture({
      onAgentChanged: (change) => {
        changes.push(change);
        throw new Error("listener failures must not break supervision");
      },
      runTurn: async (sessionId, _message, _signal, onEvent) => {
        const tool = (type: string, toolCallId: string, toolName: string) =>
          onEvent({ type, toolCallId, toolName } as never);
        tool("tool.started", "call-1", "read_file");
        // A model-supplied name that is not an identifier is never reported.
        tool("tool.started", "call-2", "ignore this; leaked secret");
        tool("tool.failed", "call-2", "ignore this; leaked secret");
        tool("tool.completed", "call-1", "read_file");
        onEvent({ type: "text.delta", text: "one " } as never);
        onEvent({ type: "text.delta", text: "two" } as never);
        return completed(sessionId, "one two");
      },
    });
    try {
      const child = await test.supervisor.spawn(spawnRequest("src/a.ts"));
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          timeoutMs: 1_000,
        }),
      ).resolves.toMatchObject({
        status: "completed",
        record: { partialOutput: "one two", resultText: "one two" },
      });
      const running = (phase: string, currentTool?: string) => ({
        parentSessionId: "parent-a",
        childSessionId: child.childSessionId,
        lifecycle: "running",
        phase,
        resultState: "running",
        ...(currentTool ? { currentTool } : {}),
      });
      expect(changes).toEqual([
        running("waiting_for_provider"),
        running("executing_tool", "read_file"),
        running("executing_tool"),
        running("executing_tool", "read_file"),
        running("waiting_for_provider"),
        running("responding"),
        {
          parentSessionId: "parent-a",
          childSessionId: child.childSessionId,
          lifecycle: "completed",
          phase: "completed",
          resultState: "completed",
        },
      ]);
      expect(JSON.stringify(changes)).not.toContain("one");
      expect(JSON.stringify(changes)).not.toContain("secret");
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("admits two disjoint writers and rejects overlaps, capacity overflow, and grandchildren", async () => {
    const blockers = new Map<string, (result: AgentTurnResult) => void>();
    const test = await fixture({
      runTurn: (sessionId) =>
        new Promise((resolve) => {
          blockers.set(sessionId, resolve);
        }),
    });
    try {
      const first = await test.supervisor.spawn(spawnRequest("src/a.ts"));
      const second = await test.supervisor.spawn(spawnRequest("src/b.ts"));
      await expect(
        test.supervisor.spawn(spawnRequest("src/a.ts")),
      ).rejects.toThrow("background_child_capacity_reached");
      // The limit is per foreground session: another chat in the same
      // project can still start a child, though not over a live reservation.
      const other = await test.supervisor.spawn({
        ...spawnRequest("src/other.ts"),
        callerSessionId: "parent-b",
        callerTurnId: "parent-turn-b",
      });
      await expect(
        test.supervisor.spawn({
          ...spawnRequest("src/a.ts"),
          callerSessionId: "parent-b",
          callerTurnId: "parent-turn-b",
        }),
      ).rejects.toThrow("background_write_scope_overlap");
      await vi.waitFor(() => {
        expect(blockers.has(other.childSessionId)).toBe(true);
      });
      blockers.get(other.childSessionId)?.(
        completed(other.childSessionId, "other done"),
      );
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-b",
          childSessionId: other.childSessionId,
          timeoutMs: 1_000,
        }),
      ).resolves.toMatchObject({ status: "completed" });
      expect(test.supervisor.assertWriteAllowed("parent-a", "src/a.ts")).toBe(
        false,
      );
      expect(
        test.supervisor.assertWriteAllowed(first.childSessionId, "src/a.ts"),
      ).toBe(true);
      expect(
        test.supervisor.assertWriteAllowed(second.childSessionId, "src/a.ts"),
      ).toBe(false);
      await expect(
        test.supervisor.spawn({
          ...spawnRequest("src/c.ts"),
          callerSessionId: first.childSessionId,
        }),
      ).rejects.toThrow("background_grandchildren_not_supported");
      blockers.get(first.childSessionId)?.(
        completed(first.childSessionId, "first done"),
      );
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-a",
          childSessionId: first.childSessionId,
          timeoutMs: 1_000,
        }),
      ).resolves.toMatchObject({ status: "completed" });
      await expect(
        test.supervisor.spawn(spawnRequest("src/b.ts")),
      ).rejects.toThrow("background_write_scope_overlap");
      blockers.get(second.childSessionId)?.(
        completed(second.childSessionId, "second done"),
      );
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("preserves completed results and running siblings when an all-wait is aborted", async () => {
    const blockers = new Map<string, (result: AgentTurnResult) => void>();
    const test = await fixture({
      runTurn: (sessionId) =>
        new Promise((resolve) => {
          blockers.set(sessionId, resolve);
        }),
    });
    try {
      const { childSessionId: first } = await test.supervisor.spawn(
        spawnRequest("src/a.ts"),
      );
      const { childSessionId: second } = await test.supervisor.spawn(
        spawnRequest("src/b.ts"),
      );
      await vi.waitFor(() => expect(blockers.size).toBe(2));
      const request = {
        callerSessionId: "parent-a",
        childSessionIds: [first, second],
        returnWhen: "all" as const,
        timeoutMs: 1_000,
      };
      const controller = new AbortController();
      const waiting = test.supervisor.waitMany({
        ...request,
        signal: controller.signal,
      });
      blockers.get(first)!(completed(first, "first done"));
      await expect(
        test.supervisor.wait({
          callerSessionId: request.callerSessionId,
          childSessionId: first,
          timeoutMs: request.timeoutMs,
        }),
      ).resolves.toMatchObject({ status: "completed" });

      controller.abort();
      const firstResult = { childSessionId: first, resultText: "first done" };
      await expect(waiting).resolves.toMatchObject({
        status: "wait_cancelled",
        records: [
          firstResult,
          { childSessionId: second, lifecycle: "running" },
        ],
      });
      expect(test.cancelSession).not.toHaveBeenCalled();

      blockers.get(second)!(completed(second, "second done"));
      await expect(test.supervisor.waitMany(request)).resolves.toMatchObject({
        status: "completed",
        records: [
          firstResult,
          { childSessionId: second, resultText: "second done" },
        ],
      });
    } finally {
      for (const [id, resolve] of blockers) resolve(completed(id, "cleanup"));
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("keeps bounded waits non-cancelling, queues steering, and stops idempotently", async () => {
    let resolveRun: ((result: AgentTurnResult) => void) | undefined;
    const test = await fixture({
      runTurn: () =>
        new Promise((resolve) => {
          resolveRun = resolve;
        }),
    });
    try {
      const child = await test.supervisor.spawn(spawnRequest("src/a.ts"));
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          timeoutMs: 5,
        }),
      ).resolves.toMatchObject({ status: "still_running" });
      expect(test.cancelSession).not.toHaveBeenCalled();
      await expect(
        test.supervisor.steer({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          message: "Finish with tests",
        }),
      ).resolves.toEqual({ status: "queued" });
      const stopped = await test.supervisor.stop({
        callerSessionId: "parent-a",
        childSessionId: child.childSessionId,
        reason: "stop now",
      });
      expect(stopped).toMatchObject({
        lifecycle: "cancelled",
        resultState: "cancelled",
        terminalReason: "stop now",
      });
      await expect(
        test.supervisor.stop({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
        }),
      ).resolves.toMatchObject({ lifecycle: "cancelled" });
      expect(test.cancelSession).toHaveBeenCalledOnce();
      expect(
        test.supervisor.assertWriteAllowed(child.childSessionId, "src/a.ts"),
      ).toBe(false);
      resolveRun?.(completed(child.childSessionId, "late completion"));
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("lets a steered turn report for itself after an earlier set_task_status", async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let supervisor!: WorkspaceBackgroundSupervisor;
    const test = await fixture({
      runTurn: async (sessionId, message) => {
        if (message === "Try again") return completed(sessionId, "steered");
        await released;
        supervisor.recordFinalStatus(sessionId, {
          status: "completed",
          result: { type: "text", text: "first answer" },
        });
        return completed(sessionId, "first answer");
      },
    });
    supervisor = test.supervisor;
    try {
      const child = await test.supervisor.spawn(spawnRequest("src/a.ts"));
      await test.supervisor.steer({
        callerSessionId: "parent-a",
        childSessionId: child.childSessionId,
        message: "Try again",
      });
      release();
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          timeoutMs: 5_000,
        }),
      ).resolves.toMatchObject({
        status: "completed",
        record: {
          lifecycle: "completed",
          resultText: "steered",
          structuredResult: { type: "text", text: "steered" },
        },
      });
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("exposes one foreground approval and resumes only the exact child interaction", async () => {
    const test = await fixture({
      runTurn: async (sessionId) => suspended(sessionId),
      resumeInteraction: async (sessionId, decision) =>
        completed(sessionId, `resumed:${decision}`),
    });
    try {
      const child = await test.supervisor.spawn(spawnRequest("src/a.ts"));
      await vi.waitFor(() => {
        expect(test.supervisor.listPendingApprovals("parent-a")).toHaveLength(
          1,
        );
      });
      expect(test.supervisor.listPendingApprovals("parent-a")[0]).toMatchObject(
        {
          childSessionId: child.childSessionId,
          lifecycle: "awaiting_approval",
          approval: {
            interactionId: `approval-${child.childSessionId}`,
            toolName: "write_file",
          },
        },
      );
      await expect(
        test.supervisor.respondToApproval({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          interactionId: "wrong",
          decision: "allow",
        }),
      ).rejects.toThrow("background_approval_not_current");
      await test.supervisor.respondToApproval({
        callerSessionId: "parent-a",
        childSessionId: child.childSessionId,
        interactionId: `approval-${child.childSessionId}`,
        decision: "allow",
      });
      await expect(
        test.supervisor.wait({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
          timeoutMs: 1_000,
        }),
      ).resolves.toMatchObject({
        status: "completed",
        record: { resultText: "resumed:allow" },
      });
      expect(
        test.supervisor.result({
          callerSessionId: "parent-a",
          childSessionId: child.childSessionId,
        }),
      ).toMatchObject({ status: "completed" });
    } finally {
      await test.supervisor.close();
      await fs.rm(test.root, { recursive: true, force: true });
    }
  });

  it("marks persisted active children interrupted without replaying them", async () => {
    const root = await fs.mkdtemp(
      path.join(await fs.realpath(os.tmpdir()), "background-restart-"),
    );
    const projectRoot = path.join(root, "project");
    const stateDirectory = path.join(root, "state");
    await fs.mkdir(projectRoot);
    await fs.mkdir(stateDirectory);
    const record = {
      schemaVersion: 1,
      childSessionId: "child-old",
      parentSessionId: "parent-a",
      parentTurnId: "parent-turn-a",
      rootSessionId: "parent-a",
      projectId: "project-a",
      depth: 1,
      task: "Old task",
      scopes: [{ path: "src/a.ts", kind: "file", access: "read_write" }],
      lifecycle: "running",
      phase: "executing_tool",
      resultState: "running",
      createdAt: 1,
      updatedAt: 2,
      startedAt: 2,
      partialOutput: "partial evidence",
      currentTool: "write_file",
      steeringQueued: 1,
    };
    const pending = ["durable_interaction", "host_operation"].map((source) => ({
      ...record,
      childSessionId: `child-${source}`,
      scopes: [{ ...record.scopes[0], path: `src/${source}.ts` }],
      lifecycle: "awaiting_approval",
      phase: "awaiting_approval",
      partialOutput: `partial ${source}`,
      approval: {
        source,
        interactionId: `approval-${source}`,
        toolName: "write_file",
        summary: `Write src/${source}.ts`,
        createdAt: 2,
      },
    }));
    const records = [record, ...pending];
    const statePath = path.join(stateDirectory, "background-agents.json");
    await fs.writeFile(
      statePath,
      `${JSON.stringify({
        version: 1,
        records,
        steering: Object.fromEntries(
          records.map(({ childSessionId }) => [childSessionId, ["continue"]]),
        ),
      })}\n`,
    );
    const runTurn = vi.fn(async () => completed("child-new", "unexpected"));
    const resumeInteraction = vi.fn(async () =>
      completed("child-new", "unexpected"),
    );
    const supervisor = await WorkspaceBackgroundSupervisor.create({
      stateDirectory,
      projectRoot,
      projectId: "project-a",
      createChildSession: async () => ({ sessionId: "child-new" }),
      runTurn,
      resumeInteraction,
      cancelSession: async () => undefined,
    });
    try {
      const recovered = JSON.parse(await fs.readFile(statePath, "utf8"));
      expect(supervisor.listPendingApprovals("parent-a")).toEqual([]);
      for (const { childSessionId, partialOutput, scopes } of records) {
        const status = supervisor.status({
          callerSessionId: "parent-a",
          childSessionId,
        });
        expect(status).toMatchObject({
          lifecycle: "interrupted",
          resultState: "interrupted",
          terminalReason: "host_restarted_during_run",
          partialOutput,
          approval: undefined,
          currentTool: undefined,
          steeringQueued: 0,
        });
        expect(recovered.records).toContainEqual(status);
        expect(recovered.steering[childSessionId]).toEqual([]);
        const file = scopes[0]!.path;
        expect(supervisor.assertWriteAllowed("parent-a", file)).toBe(true);
        expect(supervisor.assertWriteAllowed(childSessionId, file)).toBe(false);
      }
      for (const { childSessionId, approval } of pending) {
        await expect(
          supervisor.respondToApproval({
            callerSessionId: "parent-a",
            childSessionId,
            interactionId: approval.interactionId,
            decision: "allow",
          }),
        ).rejects.toThrow("background_approval_not_current");
      }
      expect(runTurn).not.toHaveBeenCalled();
      expect(resumeInteraction).not.toHaveBeenCalled();
    } finally {
      await supervisor.close();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
