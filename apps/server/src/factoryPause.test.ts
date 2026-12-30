import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createFactoryPause } from "./factoryPause.js";
import { openImprovementBacklog } from "./improvementBacklog.js";
import { inboxEntryForTask } from "./inboxStore.js";
import type { JobRunner } from "./jobRunner.js";
import type { TaskRunner } from "./taskRunner.js";
import { AUTOMATIC_WORK_PAUSED, type TaskRun } from "./taskStore.js";

let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "factory-"));
});
afterEach(() => fs.rm(directory, { recursive: true, force: true }));

async function setup() {
  const file = path.join(directory, "backlog.json");
  const backlog = await openImprovementBacklog(file);
  await backlog.select({ jobIds: ["ideas"], reviewJobId: "review" });
  const working = [
    { id: "mine" },
    { id: "triage", triage: { grantedAt: 1 } },
    { id: "published", triage: { grantedAt: 1 }, pullRequest: { number: 1 } },
    {
      id: "fix",
      pullRequest: { number: 2 },
      automaticFollowUp: { running: true },
    },
  ] as unknown as TaskRun[];
  const runner = {
    create: vi.fn(),
    resume: vi.fn(),
    followUpPull: vi.fn(),
    workingTasks: () => working,
    interruptAutomatic: vi.fn(async () => []),
  };
  const jobs = {
    activeRuns: () =>
      ["review", "briefing"].map((id) => ({
        job: { id },
      })) as unknown as ReturnType<JobRunner["activeRuns"]>,
    stopJob: vi.fn(async () => undefined),
  };
  const resumed = vi.fn();
  const factory = createFactoryPause({
    backlog,
    tasks: () => runner,
    jobs: () => jobs,
    resumed,
    now: () => 7,
  });
  return { file, backlog, runner, jobs, resumed, factory };
}

it("holds automatic starts and only the backlog's jobs, across a restart", async () => {
  const { file, backlog, runner, jobs, resumed, factory } = await setup();
  const guarded = factory.guard(runner as unknown as TaskRunner);
  const open = ["t", { state: "open" }, []] as unknown as Parameters<
    TaskRunner["followUpPull"]
  >;
  const closed = ["t", { state: "closed" }, []] as unknown as typeof open;
  expect(factory.holdsJob("review")).toBe(false);

  await factory.set({ paused: true });
  expect(factory.holdsJob("review")).toBe(true);
  expect(factory.holdsJob("ideas")).toBe(true);
  expect(factory.holdsJob("briefing")).toBe(false);
  const refused = { status: 503, code: "maintenance" };
  await expect(
    guarded.create({ repository: "r", objective: "o" }),
  ).rejects.toMatchObject(refused);
  await expect(guarded.resume("t")).rejects.toMatchObject(refused);
  await guarded.followUpPull(...open);
  expect(runner.followUpPull).not.toHaveBeenCalled();
  // Nothing to run for a closed one: its last attempt is only settled.
  await guarded.followUpPull(...closed);
  expect(runner.followUpPull).toHaveBeenCalledExactlyOnceWith(...closed);
  // Work under way was left alone.
  expect(runner.interruptAutomatic).not.toHaveBeenCalled();
  expect(jobs.stopJob).not.toHaveBeenCalled();

  // Choosing other jobs, or restarting, does not end the pause.
  await backlog.select({ jobIds: [] });
  expect((await openImprovementBacklog(file)).snapshot().pausedAt).toBe(7);
  expect(resumed).not.toHaveBeenCalled();

  await factory.set({ paused: false });
  expect(resumed).toHaveBeenCalledOnce();
  expect(
    (await openImprovementBacklog(file)).snapshot().pausedAt,
  ).toBeUndefined();
  await guarded.create({ repository: "r", objective: "o" }, { here: true });
  expect(runner.create).toHaveBeenCalledExactlyOnceWith(
    { repository: "r", objective: "o" },
    { here: true },
  );
  await guarded.followUpPull(...open);
  expect(runner.followUpPull).toHaveBeenLastCalledWith(...open);
});

it("counts and stops automatic work only, without an Inbox alert", async () => {
  const { runner, jobs, factory } = await setup();
  expect(factory.running()).toBe(3);
  await factory.set({ paused: true, stopRunning: true });
  expect(runner.interruptAutomatic).toHaveBeenCalledExactlyOnceWith(
    AUTOMATIC_WORK_PAUSED,
  );
  expect(jobs.stopJob).toHaveBeenCalledExactlyOnceWith(
    "review",
    AUTOMATIC_WORK_PAUSED,
  );
  const task = {
    id: "t",
    projectId: "p",
    objective: "Fix it",
    state: "interrupted",
    evidence: [],
  } as unknown as TaskRun;
  expect(inboxEntryForTask(task)).toBeDefined();
  expect(
    inboxEntryForTask({ ...task, error: AUTOMATIC_WORK_PAUSED }),
  ).toBeUndefined();
});
