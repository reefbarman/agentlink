import type { AgentModelReference } from "@agentlink/core";
import type { EmbeddedAgentTurnEvent } from "@agentlink/protocol";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AssistantServerAuth } from "./assistantServer.js";
import { HttpError } from "./httpJson.js";
import { createJobRunner, type JobRunner } from "./jobRunner.js";
import {
  JobInputError,
  openJobStore,
  type JobFields,
  type JobRun,
  type JobStore,
} from "./jobStore.js";
import { SessionEventHub } from "./SessionEventHub.js";
import type { AssistantSessionOperations } from "./workspaceRoutes.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-10-10T00:00:00Z");
const DEFAULT_MODEL: AgentModelReference = {
  providerId: "codex",
  modelId: "gpt-5",
};

const cleanup: Array<() => Promise<void>> = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(START);
});
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.useRealTimers();
});

const FIELDS: JobFields = {
  name: "Morning brief",
  projectId: "home",
  prompt: "Check the news and brief me",
  schedule: { kind: "interval", everyMinutes: 15 },
  enabled: true,
  approvalMode: "autonomous",
};

type TurnStatus = "completed" | "suspended" | "failed" | "cancelled";

function createFakeOperations(
  events: SessionEventHub,
  /** Sessions whose turn is suspended on an approval. */
  pending: ReadonlySet<string> = new Set(),
) {
  let next = 0;
  const turns: Array<{
    readonly sessionId: string;
    readonly text: string;
    readonly auth: AssistantServerAuth;
  }> = [];
  const requireValid = async (auth: AssistantServerAuth) => {
    if (!(await auth.revalidate()).valid) {
      throw new HttpError(401, "authentication_required");
    }
  };
  const operations = {
    sessionKey: (projectId: string, sessionId: string) =>
      `${projectId}/${sessionId}`,
    createSession: vi.fn(
      async (
        auth: AssistantServerAuth,
        _projectId: string,
        _model?: AgentModelReference,
        _effort?: string,
      ) => {
        await requireValid(auth);
        return { sessionId: `s${(next += 1)}` };
      },
    ),
    setApprovalMode: vi.fn(
      async (
        _auth: AssistantServerAuth,
        _projectId: string,
        _sessionId: string,
        mode: string,
      ) => mode,
    ),
    startTurn: vi.fn(
      async (
        auth: AssistantServerAuth,
        projectId: string,
        sessionId: string,
        text: string,
      ) => {
        await requireValid(auth);
        turns.push({ sessionId, text, auth });
        events.publish(`${projectId}/${sessionId}`, {
          kind: "task",
          state: "started",
          taskId: `t-${sessionId}`,
          operation: "turn",
          actor: {
            subjectId: auth.principal.subjectId,
            deviceId: auth.session.deviceId,
          },
        });
        return { taskId: `t-${sessionId}` };
      },
    ),
    cancel: vi.fn(
      async (
        auth: AssistantServerAuth,
        _projectId: string,
        _sessionId: string,
      ) => {
        await requireValid(auth);
      },
    ),
    readSession: vi.fn(
      async (
        auth: AssistantServerAuth,
        _projectId: string,
        sessionId: string,
      ) => {
        await requireValid(auth);
        return {
          messages: [],
          model: DEFAULT_MODEL,
          reasoningEffort: "low",
          approvalMode: "autonomous",
          createdAt: START,
          updatedAt: START,
          ...(pending.has(sessionId)
            ? {
                pendingApproval: {
                  interactionId: `i-${sessionId}`,
                  interactionRevision: "1",
                },
              }
            : {}),
        };
      },
    ),
  };
  /** End the session's current task the way the routes publish it. */
  const endTurn = (
    sessionId: string,
    status: TurnStatus,
    result: Record<string, unknown> = {},
  ) => {
    const key = `home/${sessionId}`;
    events.publish(key, {
      kind: "turn",
      event: {
        schemaVersion: 1,
        sessionId,
        turnId: "turn",
        sequence: 1,
        emittedAt: Date.now(),
        type: `turn.${status}`,
        result: { status, sessionId, turnId: "turn", ...result },
      } as unknown as EmbeddedAgentTurnEvent,
    });
    events.publish(key, {
      kind: "task",
      state: "finished",
      taskId: `t-${sessionId}`,
      status,
    });
  };
  /** The model ends its turn with `set_task_status`. */
  const setStatus = (sessionId: string, summary: string) =>
    events.publish(`home/${sessionId}`, {
      kind: "turn",
      event: {
        schemaVersion: 1,
        sessionId,
        turnId: "turn",
        sequence: 1,
        emittedAt: Date.now(),
        type: "tool.completed",
        toolCallId: "status",
        toolName: "set_task_status",
        displayContent: {
          finalStatus: { status: "completed", source: "tool", summary },
        },
      } as unknown as EmbeddedAgentTurnEvent,
    });
  /** The owner answered an approval: a resume task starts. */
  const resume = (sessionId: string) =>
    events.publish(`home/${sessionId}`, {
      kind: "task",
      state: "started",
      taskId: `r-${sessionId}`,
      operation: "resume",
      actor: { subjectId: "owner", deviceId: "phone" },
    });
  return {
    operations: operations as unknown as AssistantSessionOperations,
    calls: operations,
    turns,
    endTurn,
    setStatus,
    resume,
  };
}

async function setup(
  options: {
    readonly maxConcurrentRuns?: number;
    readonly sessionCapacityBlocked?: (projectId: string) => Promise<boolean>;
    readonly prepare?: (store: JobStore) => Promise<void>;
    readonly directory?: string;
    readonly start?: boolean;
    readonly failureDetail?: (
      projectId: string,
      sessionId: string,
    ) => string | undefined;
    readonly paused?: () => boolean;
    readonly held?: (jobId: string) => boolean;
    readonly prepareRun?: Parameters<typeof createJobRunner>[0]["prepareRun"];
    readonly finishRun?: Parameters<typeof createJobRunner>[0]["finishRun"];
    readonly pending?: readonly string[];
  } = {},
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "job-runner-"));
  cleanup.push(() =>
    fs.rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    }),
  );
  const directory = options.directory ?? path.join(root, "jobs");
  const store = await openJobStore({ directory });
  await options.prepare?.(store);
  const events = new SessionEventHub();
  const fake = createFakeOperations(events, new Set(options.pending ?? []));
  const changes: JobRun[] = [];
  let owner: string | undefined = "owner";
  const runner: JobRunner = createJobRunner({
    store,
    operations: fake.operations,
    events,
    ownerId: () => owner,
    resolveModel: (key) =>
      key === "claude/sonnet"
        ? { providerId: "claude", modelId: "sonnet" }
        : undefined,
    projectDefaults: () => ({ model: DEFAULT_MODEL, reasoningEffort: "low" }),
    onRunChanged: ({ run }) => changes.push(run),
    onRunRecovered: ({ run }) => changes.push(run),
    ...(options.maxConcurrentRuns
      ? { maxConcurrentRuns: options.maxConcurrentRuns }
      : {}),
    ...(options.failureDetail ? { failureDetail: options.failureDetail } : {}),
    ...(options.paused ? { paused: options.paused } : {}),
    ...(options.held ? { held: options.held } : {}),
    ...(options.prepareRun ? { prepareRun: options.prepareRun } : {}),
    ...(options.finishRun ? { finishRun: options.finishRun } : {}),
    ...(options.sessionCapacityBlocked
      ? { sessionCapacityBlocked: options.sessionCapacityBlocked }
      : {}),
  });
  cleanup.push(() => runner.close());
  if (options.start !== false) await runner.start();
  const latestRun = (jobId: string) => store.runs(jobId)[0];
  const waitForRun = (jobId: string, status: JobRun["status"]) =>
    vi.waitFor(() => expect(latestRun(jobId)?.status).toBe(status));
  return {
    directory,
    store,
    runner,
    fake,
    changes,
    latestRun,
    waitForRun,
    setOwner(next: string | undefined) {
      owner = next;
    },
  };
}

async function createJob(
  harness: Awaited<ReturnType<typeof setup>>,
  fields: Partial<JobFields> = {},
) {
  const job = await harness.store.create({ ...FIELDS, ...fields }, Date.now());
  await harness.runner.jobChanged(job.id);
  return harness.store.get(job.id)!;
}

describe("job runner while draining", () => {
  it("holds schedules and refuses runs until woken, then catches up", async () => {
    let paused = true;
    const harness = await setup({ paused: () => paused });
    const job = await createJob(harness);
    await expect(harness.runner.runNow(job.id)).rejects.toMatchObject({
      status: 503,
      code: "maintenance",
    });
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(harness.fake.turns).toHaveLength(0);
    paused = false;
    harness.runner.wake();
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    expect(harness.runner.activeRuns()).toHaveLength(1);
  });

  it("passes over a held job's scheduled runs, but still runs it on request", async () => {
    let held: string | undefined;
    const harness = await setup({ held: (jobId) => jobId === held });
    const job = await createJob(harness);
    held = job.id;
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(harness.fake.turns).toHaveLength(0);
    expect(harness.store.runs(job.id)).toEqual([]);
    expect(harness.store.get(job.id)!.nextRunAt).toBeGreaterThan(Date.now());
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    harness.fake.endTurn(harness.fake.turns[0]!.sessionId, "completed");
    await harness.waitForRun(job.id, "completed");
    held = undefined;
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
  });

  it("records a started run interrupted when the drain gives up on it", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await harness.waitForRun(job.id, "running");
    const stopped = await harness.runner.interruptRuns("upgrade");
    expect(stopped.map((run) => run.jobId)).toEqual([job.id]);
    expect(harness.latestRun(job.id)).toMatchObject({
      status: "interrupted",
      error: "upgrade",
    });
    expect(harness.runner.activeRuns()).toEqual([]);
  });

  it("keeps a queued run through a maintenance drain and starts it once on wake", async () => {
    let paused = false;
    const harness = await setup({
      maxConcurrentRuns: 1,
      paused: () => paused,
    });
    const busy = await createJob(harness, { name: "Busy" });
    const waiting = await createJob(harness, { name: "Waiting" });
    const first = await harness.runner.runNow(busy.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    const queued = await harness.runner.runNow(waiting.id);
    await harness.waitForRun(waiting.id, "queued");

    paused = true;
    const stopped = await harness.runner.interruptRuns("upgrade");
    expect(stopped.map((run) => run.runId)).toEqual([first.runId]);
    expect(harness.runner.activeRuns()).toEqual([]);
    expect(harness.latestRun(waiting.id)).toMatchObject({
      runId: queued.runId,
      status: "queued",
    });
    expect(harness.fake.turns).toHaveLength(1);

    paused = false;
    harness.runner.wake();
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    expect(harness.latestRun(waiting.id)).toMatchObject({
      runId: queued.runId,
      status: "running",
      sessionId: harness.fake.turns[1]!.sessionId,
    });

    harness.fake.endTurn(harness.fake.turns[1]!.sessionId, "completed");
    await harness.waitForRun(waiting.id, "completed");
    expect(harness.fake.turns).toHaveLength(2);
  });

  it("leaves a run waiting for an approval waiting, and does not wait on it", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    harness.fake.endTurn(harness.fake.turns[0]!.sessionId, "suspended");
    await harness.waitForRun(job.id, "awaiting_approval");
    // Nothing of it is running, so the drain need not wait for it.
    expect(harness.runner.activeRuns()).toEqual([]);
    await expect(harness.runner.interruptRuns("upgrade")).resolves.toEqual([]);
    expect(harness.latestRun(job.id)!.status).toBe("awaiting_approval");
  });
});

describe("job runner across restarts", () => {
  const waiting = (jobId: string, updatedAt: number): JobRun => ({
    runId: "waiting",
    jobId,
    projectId: "home",
    trigger: "schedule",
    status: "awaiting_approval",
    sessionId: "parked",
    title: "Morning brief · 10 Oct, 00:00",
    createdAt: START - 2 * HOUR,
    startedAt: START - 2 * HOUR,
    updatedAt,
  });

  it("keeps a run waiting for an approval when the server stops", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    harness.fake.endTurn(harness.fake.turns[0]!.sessionId, "suspended");
    await harness.waitForRun(job.id, "awaiting_approval");
    await harness.runner.close();
    const run = harness.latestRun(job.id)!;
    expect(run.status).toBe("awaiting_approval");
    expect(run.finishedAt).toBeUndefined();
    expect(run.error).toBeUndefined();
    // Its suspended turn is left for the owner, not cancelled.
    expect(harness.fake.calls.cancel).not.toHaveBeenCalled();
  });

  it("follows it again on start, and the owner's answer finishes it even under capacity pressure", async () => {
    let jobId = "";
    const harness = await setup({
      start: false,
      sessionCapacityBlocked: async () => true,
      pending: ["parked"],
      prepare: async (store) => {
        const job = await store.create(FIELDS, START - 3 * HOUR);
        jobId = job.id;
        await store.saveRun(waiting(job.id, START - HOUR));
      },
    });
    await harness.runner.start();
    expect(harness.store.run("waiting")).toMatchObject({
      status: "awaiting_approval",
      sessionId: "parked",
    });
    // Reported as still waiting (its chat and approval show again), not
    // as interrupted, and its turn is not run again.
    expect(harness.changes).toContainEqual(
      expect.objectContaining({
        runId: "waiting",
        status: "awaiting_approval",
      }),
    );
    expect(harness.changes).not.toContainEqual(
      expect.objectContaining({ runId: "waiting", status: "interrupted" }),
    );
    expect(harness.fake.turns).toHaveLength(0);
    // Its job is busy meanwhile.
    await expect(harness.runner.runNow(jobId)).rejects.toThrow(
      new JobInputError("job_busy"),
    );

    harness.fake.resume("parked");
    await harness.waitForRun(jobId, "running");
    harness.fake.endTurn("parked", "completed", { text: "Published" });
    await harness.waitForRun(jobId, "completed");
    expect(harness.store.run("waiting")).toMatchObject({
      summary: "Published",
    });
  });

  it.each([1, 2])("expires on time after %i starts", async (starts) => {
    const harness = await setup({
      start: false,
      pending: ["parked"],
      prepare: async (store) => {
        const job = await store.create(FIELDS, START - 12 * HOUR);
        // Waiting 11 hours of the 12 already.
        await store.saveRun(waiting(job.id, START - 11 * HOUR));
      },
    });
    await harness.runner.start();
    await vi.advanceTimersByTimeAsync(HOUR / 2);
    let current = harness;
    if (starts === 2) {
      await harness.runner.close();
      current = await setup({
        directory: harness.directory,
        pending: ["parked"],
      });
    }
    await vi.advanceTimersByTimeAsync(HOUR / 2 - 1);
    expect(current.store.run("waiting")!.status).toBe("awaiting_approval");
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() =>
      expect(current.store.run("waiting")!.status).toBe("cancelled"),
    );
    expect(current.store.run("waiting")!.error).toBe("approval_expired");
  });

  it("records it interrupted when its turn no longer waits", async () => {
    const harness = await setup({
      start: false,
      prepare: async (store) => {
        const job = await store.create(FIELDS, START - 3 * HOUR);
        await store.saveRun(waiting(job.id, START - HOUR));
      },
    });
    await harness.runner.start();
    expect(harness.store.run("waiting")).toMatchObject({
      status: "interrupted",
      error: "server_restarted",
    });
  });
});

describe("job runner", () => {
  it("runs with the prompt edited during its deadline save", async () => {
    const harness = await setup({ start: false });
    const { store, runner, fake } = harness;
    const job = await createJob(harness);
    vi.setSystemTime(START + 15 * MINUTE);

    const prompt = "Summarise the weather forecast";
    const save = store.setNextRunAt;
    vi.spyOn(store, "setNextRunAt").mockImplementationOnce(async (id, next) => {
      await save(id, next);
      await store.update(job.id, { prompt }, Date.now());
      await runner.jobChanged(job.id);
    });
    await runner.start();
    await vi.waitFor(() => expect(fake.turns).toHaveLength(1));
    expect(fake.turns[0]!.text).toBe(prompt);
  });

  it.each([
    ["pause", "another"],
    ["reschedule", "another"],
    ["pause", "its own"],
    ["reschedule", "its own"],
  ])("honours a %s during %s deadline save", async (edit, saving) => {
    const harness = await setup({ start: false });
    const { store, runner, directory } = harness;
    const first = await createJob(harness);
    const second = await createJob(harness, { name: "Second" });
    const target = saving === "another" ? second : first;
    vi.setSystemTime(START + 15 * MINUTE);

    // Hold the first deadline save open until the edit has fully settled.
    const save = store.setNextRunAt;
    vi.spyOn(store, "setNextRunAt").mockImplementationOnce(async (id, next) => {
      await save(id, next);
      await store.update(
        target.id,
        edit === "pause"
          ? { enabled: false }
          : { schedule: { kind: "interval", everyMinutes: 60 } },
        Date.now(),
      );
      await runner.jobChanged(target.id);
    });
    await runner.start();
    const reopened = await openJobStore({ directory });
    expect(reopened.get(target.id)?.nextRunAt).toBe(
      edit === "pause" ? undefined : START + 75 * MINUTE,
    );
    expect(store.runs(target.id)).toHaveLength(0);
    await harness.waitForRun(
      target === first ? second.id : first.id,
      "running",
    );
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
  });

  it("continues the last scheduled chat, preserving individual run results and respecting fresh runs", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    await harness.store.saveRun({
      runId: "pre-upgrade",
      jobId: job.id,
      projectId: job.projectId,
      trigger: "schedule",
      status: "completed",
      sessionId: "private-follow-ups",
      createdAt: START,
      updatedAt: START,
      summary: "Legacy report",
    });
    const run = async (index: number) => {
      await vi.advanceTimersByTimeAsync(15 * MINUTE);
      await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(index));
      const turn = harness.fake.turns[index - 1]!;
      harness.fake.endTurn(turn.sessionId, "completed", {
        text: `Report ${index}`,
      });
      await harness.waitForRun(job.id, "completed");
      return turn.sessionId;
    };
    const first = await run(1);
    expect(first).not.toBe("private-follow-ups");
    expect(await run(2)).toBe(first);
    expect(harness.store.runs(job.id).map((r) => r.summary)).toEqual([
      "Report 2",
      "Report 1",
      "Legacy report",
    ]);
    await harness.store.update(job.id, { sessionMode: "fresh" }, Date.now());
    const fresh = await run(3);
    expect(fresh).not.toBe(first);
    expect(await run(4)).not.toBe(fresh);
    await harness.store.update(job.id, { sessionMode: "reuse" }, Date.now());
    const resumed = await run(5);
    expect(resumed).not.toBe(harness.fake.turns[3]!.sessionId);
    expect(await run(6)).toBe(resumed);
    harness.fake.calls.readSession.mockRejectedValueOnce(
      new HttpError(404, "session_not_found"),
    );
    expect(await run(7)).not.toBe(resumed);
    await harness.store.update(job.id, { approvalMode: "ask" }, Date.now());
    expect(await run(8)).not.toBe(harness.fake.turns[6]!.sessionId);
    expect(harness.fake.calls.setApprovalMode).toHaveBeenCalledTimes(1);
  });

  it("skips a chat waiting on the owner without cancelling or forking it", async () => {
    const harness = await setup({ pending: ["s1"] });
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    harness.fake.endTurn("s1", "completed");
    await harness.waitForRun(job.id, "completed");
    await harness.runner.runNow(job.id);
    await harness.waitForRun(job.id, "skipped");
    expect(harness.latestRun(job.id)?.error).toBe("session_busy");
    expect(harness.fake.calls.createSession).toHaveBeenCalledTimes(1);
    expect(harness.fake.calls.cancel).not.toHaveBeenCalled();
    expect(harness.fake.turns).toHaveLength(1);
  });

  it("runs a due job in a new chat as the job and records its summary", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    expect(job.nextRunAt).toBe(START + 15 * MINUTE);

    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    const [turn] = harness.fake.turns;
    expect(turn!.text).toBe(FIELDS.prompt);
    expect(turn!.auth.principal.subjectId).toBe("owner");
    expect(turn!.auth.session.deviceLabel).toBe("Job: Morning brief");
    expect(harness.fake.calls.createSession).toHaveBeenCalledWith(
      expect.anything(),
      "home",
      DEFAULT_MODEL,
      "low",
    );
    // Autonomous is the new chat's default: nothing to change.
    expect(harness.fake.calls.setApprovalMode).not.toHaveBeenCalled();
    await harness.waitForRun(job.id, "running");

    harness.fake.endTurn(turn!.sessionId, "completed", {
      text: "  All quiet today.  ",
    });
    await harness.waitForRun(job.id, "completed");
    expect(harness.latestRun(job.id)).toMatchObject({
      trigger: "schedule",
      scheduledFor: START + 15 * MINUTE,
      sessionId: turn!.sessionId,
      summary: "All quiet today.",
      title: expect.stringMatching(/^Morning brief · /u),
    });
    expect(harness.store.get(job.id)!.nextRunAt).toBe(START + 30 * MINUTE);
    // The run's own principal stops working once it has finished, just after
    // the record says so.
    await vi.waitFor(async () =>
      expect((await turn!.auth.revalidate()).valid).toBe(false),
    );
    expect(harness.changes.map((run) => run.status)).toEqual(
      expect.arrayContaining(["queued", "running", "completed"]),
    );
  });

  it("keeps the report a turn closes with after streaming something else", async () => {
    const finishRun = vi.fn(async () => ({}));
    const harness = await setup({ finishRun });
    const job = await createJob(harness, { sessionMode: "fresh" });
    const run = async (streamed: string, closing: string) => {
      const count = harness.fake.turns.length;
      await harness.runner.runNow(job.id);
      await vi.waitFor(() =>
        expect(harness.fake.turns).toHaveLength(count + 1),
      );
      const { sessionId } = harness.fake.turns[count]!;
      harness.fake.setStatus(sessionId, closing);
      harness.fake.endTurn(sessionId, "completed", { text: streamed });
      await harness.waitForRun(job.id, "completed");
      return harness.latestRun(job.id)!.summary!;
    };

    const both = "I'll look.\n\nReport\n- one";
    expect(await run("I'll look.", "Report\n- one")).toBe(both);
    expect(finishRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: job.id }),
      expect.anything(),
      both,
    );
    // Streamed in full already: not repeated.
    expect(await run("Report\n- one", "Report\n- one")).toBe("Report\n- one");
    // Too long to keep whole: the closing report stays.
    const long = await run("x".repeat(3_000), "Report\n- one");
    expect(long).toHaveLength(2_000);
    expect(long).toMatch(/x…\n\nReport\n- one$/u);
    const longer = await run("I'll look.", `Report ${"y".repeat(3_000)}`);
    expect(longer).toHaveLength(2_000);
    expect(longer).toMatch(/^Report y+…$/u);
  });

  it("uses the job's model and asks before changes when the job does", async () => {
    const harness = await setup();
    const job = await createJob(harness, {
      model: "claude/sonnet",
      approvalMode: "ask",
    });
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    expect(harness.fake.calls.createSession).toHaveBeenCalledWith(
      expect.anything(),
      "home",
      { providerId: "claude", modelId: "sonnet" },
      undefined,
    );
    expect(harness.fake.calls.setApprovalMode).toHaveBeenCalledWith(
      expect.anything(),
      "home",
      harness.fake.turns[0]!.sessionId,
      "ask",
    );

    // A model that is no longer configured fails the run, not a fallback.
    const other = await createJob(harness, { model: "gone/model" });
    await harness.runner.runNow(other.id);
    await harness.waitForRun(other.id, "failed");
    expect(harness.latestRun(other.id)!.error).toBe("model_not_available");
  });

  it("runs one run per job and at most two jobs at once", async () => {
    const harness = await setup();
    const jobs = [
      await createJob(harness, { name: "A" }),
      await createJob(harness, { name: "B" }),
      await createJob(harness, { name: "C" }),
    ];
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    await harness.waitForRun(jobs[2]!.id, "queued");
    await expect(harness.runner.runNow(jobs[0]!.id)).rejects.toThrow(
      new JobInputError("job_busy"),
    );

    // The next occurrence comes while all three are still going: skipped.
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    for (const job of jobs) {
      await vi.waitFor(() =>
        expect(harness.latestRun(job.id)).toMatchObject({
          status: "skipped",
          error: "overlap",
        }),
      );
    }
    expect(harness.fake.turns).toHaveLength(2);

    harness.fake.endTurn(harness.fake.turns[0]!.sessionId, "completed");
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(3));
    expect(harness.store.runs(jobs[2]!.id)[1]!.status).toBe("running");
  });

  it("waits for the owner's approval, then expires and never approves itself", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    const first = harness.fake.turns[0]!.sessionId;
    harness.fake.endTurn(first, "suspended");
    await harness.waitForRun(job.id, "awaiting_approval");
    harness.fake.resume(first);
    await harness.waitForRun(job.id, "running");
    harness.fake.endTurn(first, "completed", { text: "Done" });
    await harness.waitForRun(job.id, "completed");

    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    const second = harness.fake.turns[1]!.sessionId;
    harness.fake.endTurn(second, "suspended");
    await harness.waitForRun(job.id, "awaiting_approval");
    await vi.advanceTimersByTimeAsync(11 * HOUR);
    expect(harness.latestRun(job.id)!.status).toBe("awaiting_approval");
    await vi.advanceTimersByTimeAsync(1 * HOUR);
    await harness.waitForRun(job.id, "cancelled");
    expect(harness.latestRun(job.id)!.error).toBe("approval_expired");
    expect(harness.fake.calls.cancel).toHaveBeenCalledWith(
      expect.anything(),
      "home",
      second,
    );
  });

  it("aborts pending preparation when a job is paused", async () => {
    let signal!: AbortSignal;
    let release!: () => void;
    const harness = await setup({
      prepareRun: async (_job, _run, pending) => {
        signal = pending;
        await new Promise<void>((resolve, reject) => {
          release = resolve;
          pending.addEventListener("abort", () => reject(pending.reason));
        });
        return undefined;
      },
    });
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(signal).toBeDefined());
    const stopping = harness.runner.stopJob(job.id, "job_paused");
    try {
      expect(signal.aborted).toBe(true);
    } finally {
      release();
      await stopping;
    }
    expect(harness.changes.filter((run) => run.status === "cancelled")).toEqual(
      [expect.objectContaining({ error: "job_paused" })],
    );
    expect(harness.fake.calls.createSession).not.toHaveBeenCalled();
    expect(harness.fake.calls.startTurn).not.toHaveBeenCalled();
  });

  it("skips preparation if stopped during the running-state save", async () => {
    const prepareRun = vi.fn(async () => undefined);
    const harness = await setup({ prepareRun });
    const job = await createJob(harness);
    const save = harness.store.saveRun;
    let stopping: Promise<void> | undefined;
    vi.spyOn(harness.store, "saveRun").mockImplementation(async (run) => {
      await save(run);
      if (run.status === "running") {
        stopping = harness.runner.stopJob(job.id, "job_deleted");
      }
    });
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(stopping).toBeDefined());
    await stopping;
    expect(prepareRun).not.toHaveBeenCalled();
    expect(harness.latestRun(job.id)?.status).toBe("cancelled");
  });

  it("cancels a turn stopped during startup only after it starts", async () => {
    const harness = await setup({ maxConcurrentRuns: 1 });
    const job = await createJob(harness);
    const { startTurn, cancel } = harness.fake.calls;
    const start = startTurn.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    startTurn.mockImplementationOnce(async (...args) => {
      await gate;
      return start(...args);
    });

    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(startTurn).toHaveBeenCalledOnce());
    const stopping = harness.runner.stopJob(job.id, "job_paused");
    try {
      expect(cancel).not.toHaveBeenCalled();
    } finally {
      release();
    }
    await stopping;
    expect(cancel).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "home",
      harness.fake.turns[0]!.sessionId,
    );
    expect(harness.latestRun(job.id)).toMatchObject({
      status: "cancelled",
      error: "job_paused",
    });

    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
  });

  it("stops a live run when its job is paused or deleted", async () => {
    const harness = await setup();
    const paused = await createJob(harness, { name: "Paused" });
    await harness.runner.runNow(paused.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    await harness.store.update(paused.id, { enabled: false }, Date.now());
    await harness.runner.jobChanged(paused.id);
    expect(harness.latestRun(paused.id)).toMatchObject({
      status: "cancelled",
      error: "job_paused",
    });
    expect(harness.fake.calls.cancel).toHaveBeenCalledTimes(1);
    expect(harness.store.get(paused.id)!.nextRunAt).toBeUndefined();

    const deleted = await createJob(harness, { name: "Deleted" });
    await harness.runner.runNow(deleted.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    const auth = harness.fake.turns[1]!.auth;
    await harness.runner.stopJob(deleted.id, "job_deleted");
    expect(harness.latestRun(deleted.id)).toMatchObject({
      status: "cancelled",
      error: "job_deleted",
    });
    await harness.store.delete(deleted.id);
    await harness.runner.jobChanged(deleted.id);
    expect((await auth.revalidate()).valid).toBe(false);

    // A run still waiting in the queue is cancelled without starting.
    const harnessOne = await setup({ maxConcurrentRuns: 1 });
    const busy = await createJob(harnessOne, { name: "Busy" });
    const waiting = await createJob(harnessOne, { name: "Waiting" });
    await harnessOne.runner.runNow(busy.id);
    await harnessOne.runner.runNow(waiting.id);
    await harnessOne.waitForRun(waiting.id, "queued");
    await harnessOne.store.update(waiting.id, { enabled: false }, Date.now());
    await harnessOne.runner.jobChanged(waiting.id);
    expect(harnessOne.latestRun(waiting.id)).toMatchObject({
      status: "cancelled",
      error: "job_paused",
    });
    expect(harnessOne.fake.turns).toHaveLength(1);
  });

  it("skips catch-up and scheduled work without creating a chat, then resumes at the next occurrence", async () => {
    const blocked = vi.fn(async (_projectId: string) => true);
    let jobId = "";
    const harness = await setup({
      sessionCapacityBlocked: blocked,
      async prepare(store) {
        const job = await store.create(FIELDS, START - HOUR);
        jobId = job.id;
        await store.setNextRunAt(jobId, START - 15 * MINUTE);
      },
    });
    await harness.waitForRun(jobId, "skipped");
    expect(harness.latestRun(jobId)).toMatchObject({
      trigger: "catch_up",
      error: "session_capacity",
    });
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    await vi.waitFor(() =>
      expect(harness.latestRun(jobId)).toMatchObject({
        trigger: "schedule",
        status: "skipped",
        error: "session_capacity",
      }),
    );
    expect(blocked).toHaveBeenCalledWith("home");
    expect(harness.fake.calls.createSession).not.toHaveBeenCalled();
    expect(harness.store.get(jobId)).toMatchObject({
      enabled: true,
      nextRunAt: START + 30 * MINUTE,
    });
    await harness.runner.runNow(jobId);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    harness.fake.endTurn(harness.fake.turns[0]!.sessionId, "completed");
    await harness.waitForRun(jobId, "completed");
    expect(blocked).toHaveBeenCalledTimes(2);
    blocked.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(15 * MINUTE);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    expect(harness.store.runs(jobId)).toHaveLength(4);
  });

  it("coalesces runs missed while the server was down into one", async () => {
    let recent = "";
    let stale = "";
    const harness = await setup({
      start: false,
      async prepare(store) {
        const scheduledFrom = START - 3 * HOUR;
        vi.setSystemTime(scheduledFrom);
        const interval = await store.create(FIELDS, scheduledFrom);
        // Last scheduled for two hours ago: eight occurrences were missed.
        await store.setNextRunAt(interval.id, START - 2 * HOUR);
        recent = interval.id;
        const daily = await store.create(
          {
            ...FIELDS,
            name: "Daily",
            schedule: { kind: "daily", time: "14:00", timeZone: "UTC" },
          },
          scheduledFrom,
        );
        // Its only missed run was ten hours ago, past the catch-up window.
        await store.setNextRunAt(daily.id, START - 10 * HOUR);
        stale = daily.id;
        vi.setSystemTime(START);
      },
    });
    await harness.runner.start();
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    expect(harness.store.runs(recent)).toEqual([
      expect.objectContaining({
        trigger: "catch_up",
        scheduledFor: START,
      }),
    ]);
    expect(harness.store.get(recent)!.nextRunAt).toBe(START + 15 * MINUTE);
    expect(harness.store.runs(stale)).toEqual([
      expect.objectContaining({ status: "skipped", error: "missed" }),
    ]);
    expect(harness.store.get(stale)!.nextRunAt).toBe(
      Date.parse("2026-10-10T14:00:00Z"),
    );
  });

  it("marks a run the previous process left open as interrupted", async () => {
    let jobId = "";
    const harness = await setup({
      start: false,
      async prepare(store) {
        const job = await store.create(FIELDS, START);
        jobId = job.id;
        await store.saveRun({
          runId: "crashed",
          jobId: job.id,
          projectId: "home",
          trigger: "schedule",
          status: "running",
          sessionId: "old",
          createdAt: START,
          updatedAt: START,
        });
      },
    });
    await harness.runner.start();
    expect(harness.store.run("crashed")).toMatchObject({
      status: "interrupted",
      error: "server_restarted",
      sessionId: "old",
    });
    // Reported, so the owner hears about it.
    expect(harness.changes).toContainEqual(
      expect.objectContaining({ runId: "crashed", status: "interrupted" }),
    );
    expect(harness.fake.turns).toHaveLength(0);
    expect(harness.store.get(jobId)!.nextRunAt).toBe(START + 15 * MINUTE);
  });

  it("reports provider sign-in and limits as blocked", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    harness.fake.endTurn(harness.fake.turns[0]!.sessionId, "failed", {
      error: {
        code: "provider_auth_expired",
        category: "authentication",
        message: "Sign in again",
        retryable: false,
      },
    });
    await harness.waitForRun(job.id, "blocked_auth");

    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    harness.fake.endTurn(harness.fake.turns[1]!.sessionId, "failed", {
      error: {
        code: "usage_limit",
        category: "rate_limit",
        message: "Limit reached",
        retryable: true,
      },
    });
    await harness.waitForRun(job.id, "blocked_quota");
  });

  it("records what went wrong when the host knows more than the error code", async () => {
    const asked: string[] = [];
    const harness = await setup({
      failureDetail: (projectId, sessionId) => {
        asked.push(`${projectId}/${sessionId}`);
        return "The model is overloaded (HTTP 503)";
      },
    });
    const job = await createJob(harness);
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(1));
    const sessionId = harness.fake.turns[0]!.sessionId;
    harness.fake.endTurn(sessionId, "failed", {
      error: {
        code: "turn_execution_failed",
        category: "internal",
        message: "Turn execution failed",
        retryable: false,
      },
    });
    await harness.waitForRun(job.id, "failed");
    expect(harness.latestRun(job.id)).toMatchObject({
      error: "turn_execution_failed",
      errorDetail: "The model is overloaded (HTTP 503)",
    });
    expect(asked).toEqual([`${job.projectId}/${sessionId}`]);

    // A finished run asks for nothing.
    await harness.runner.runNow(job.id);
    await vi.waitFor(() => expect(harness.fake.turns).toHaveLength(2));
    harness.fake.endTurn(harness.fake.turns[1]!.sessionId, "completed", {
      text: "fine",
    });
    await harness.waitForRun(job.id, "completed");
    expect(harness.latestRun(job.id)!.errorDetail).toBeUndefined();
    expect(asked).toHaveLength(1);
  });

  it("does not run without an owner and records stopped runs as interrupted", async () => {
    const harness = await setup();
    const job = await createJob(harness);
    harness.setOwner(undefined);
    await harness.runner.runNow(job.id);
    await harness.waitForRun(job.id, "failed");
    expect(harness.latestRun(job.id)!.error).toBe("owner_missing");

    harness.setOwner("owner");
    await harness.runner.runNow(job.id);
    await harness.waitForRun(job.id, "running");
    await harness.runner.close();
    expect(harness.latestRun(job.id)).toMatchObject({
      status: "interrupted",
      error: "server_stopped",
    });
    await expect(harness.runner.runNow(job.id)).rejects.toThrow(
      new HttpError(503, "server_closing"),
    );
  });
});
