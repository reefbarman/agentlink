import { HttpError } from "./httpJson.js";
import type { ImprovementBacklog } from "./improvementBacklog.js";
import type { JobRunner } from "./jobRunner.js";
import { isAutomaticTask, type TaskRunner } from "./taskRunner.js";
import { AUTOMATIC_WORK_PAUSED } from "./taskStore.js";

export type FactoryPause = ReturnType<typeof createFactoryPause>;

/**
 * The owner's switch for work nobody asked for by hand: improvement tasks,
 * Dependabot reviews, pull request follow-ups, and the scheduled jobs that
 * feed the backlog. Chats, other jobs and the owner's own tasks carry on, and
 * so does anything that uses no model, such as recording what GitHub says.
 */
export function createFactoryPause(options: {
  readonly backlog: Pick<
    ImprovementBacklog,
    "collectsFrom" | "setPaused" | "snapshot"
  >;
  readonly tasks: () =>
    | Pick<TaskRunner, "interruptAutomatic" | "workingTasks">
    | undefined;
  readonly jobs: () => Pick<JobRunner, "activeRuns" | "stopJob"> | undefined;
  /** Work may start again: look for some now. */
  readonly resumed: () => void;
  readonly now?: () => number;
}) {
  const { backlog } = options;
  const paused = () => backlog.snapshot().pausedAt !== undefined;
  const assertRunning = () => {
    // The code callers already undo a refused start for.
    if (paused()) throw new HttpError(503, "maintenance");
  };
  const activeJobs = () =>
    (options.jobs()?.activeRuns() ?? []).filter(({ job }) =>
      backlog.collectsFrom(job.id),
    );
  return {
    paused,
    /** A scheduled run of this job must not start. */
    holdsJob: (jobId: string) => paused() && backlog.collectsFrom(jobId),
    /** Automatic tasks and backlog job runs under way. */
    running: () =>
      (options.tasks()?.workingTasks() ?? []).filter(isAutomaticTask).length +
      activeJobs().length,
    /** The runner for automatic callers: a pause also stops a late start. */
    guard(runner: TaskRunner): TaskRunner {
      return {
        ...runner,
        create: async (...args: Parameters<TaskRunner["create"]>) => {
          assertRunning();
          return runner.create(...args);
        },
        resume: async (...args: Parameters<TaskRunner["resume"]>) => {
          assertRunning();
          return runner.resume(...args);
        },
        // Its activity stays recorded, and is answered after the pause.
        followUpPull: async (
          ...args: Parameters<TaskRunner["followUpPull"]>
        ) => {
          if (paused() && args[1].state !== "closed") return;
          await runner.followUpPull(...args);
        },
      };
    },
    /**
     * Pause or resume. Work under way finishes unless `stopRunning`: tasks
     * then carry on after the pause, and job runs wait for their next time.
     */
    async set(next: { paused: boolean; stopRunning?: boolean }) {
      // First: nothing may start between the stop and the pause.
      await backlog.setPaused(next.paused, (options.now ?? Date.now)());
      if (!next.paused) {
        options.resumed();
        return;
      }
      if (!next.stopRunning) return;
      await Promise.all([
        options.tasks()?.interruptAutomatic(AUTOMATIC_WORK_PAUSED),
        ...activeJobs().map(({ job }) =>
          options.jobs()?.stopJob(job.id, AUTOMATIC_WORK_PAUSED),
        ),
      ]);
    },
  };
}
