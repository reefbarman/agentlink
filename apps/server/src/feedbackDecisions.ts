import {
  isUndecided,
  type ImprovementBacklog,
  FINDING_STARTED,
  IDEA_STARTED,
  TRIAGE_STARTED,
} from "./improvementBacklog.js";
import { HttpError } from "./httpJson.js";
import type { TaskRunner } from "./taskRunner.js";
import { isOverTask, type TaskStore } from "./taskStore.js";

type Candidate = ReturnType<
  ImprovementBacklog["snapshot"]
>["candidates"][number];

/** With every field at its limit, the list still fits a 256 KiB response. */
const MAX_PENDING = 30;

/** Something automatic work left for the owner to decide. */
export interface PendingDecision {
  readonly id: string;
  /** When it was left; an answer has to name it, so it cannot be outdated. */
  readonly askedAt: number;
  readonly kind: "feedback" | "finding" | "idea";
  readonly title: string;
  readonly reason: string;
  readonly question?: string;
  /** Proposals, the recommended one first. */
  readonly options?: readonly string[];
  /** Feedback reports it is about. */
  readonly feedbackIds: readonly string[];
}

/**
 * The decision automatic work handed to the owner, if that is where the
 * candidate stands. One the owner made themselves has no task.
 */
function handedOver(candidate: Candidate) {
  const latest = candidate.decisions.at(-1);
  return latest &&
    candidate.taskId &&
    !candidate.finishedPull &&
    (latest.decision === "defer" || latest.decision === "investigate") &&
    ![TRIAGE_STARTED, FINDING_STARTED, IDEA_STARTED].includes(latest.reason)
    ? latest
    : undefined;
}

export type ImprovementDecisions = ReturnType<
  typeof createImprovementDecisions
>;

/** What waits for the owner in the backlog, and how they send it back. */
export function createImprovementDecisions(options: {
  readonly backlog: Pick<ImprovementBacklog, "reopen" | "snapshot">;
  readonly tasks: Pick<TaskStore, "get">;
  readonly runner: Pick<TaskRunner, "retire"> | undefined;
  /** A candidate went back to being undecided. */
  readonly onReopened?: () => void;
}) {
  const { backlog, runner, tasks } = options;
  /**
   * One that could still publish, or did, has to be deleted before its
   * candidate gets another. Any other is retired when that happens.
   */
  const releasable = (taskId: string) => {
    const task = tasks.get(taskId);
    return !task || (!!runner && isOverTask(task));
  };
  const canReopen = (candidate: Candidate) =>
    !isUndecided(candidate) &&
    (!candidate.taskId || releasable(candidate.taskId));
  const needsAnswer = (candidate: Candidate) =>
    handedOver(candidate) !== undefined && canReopen(candidate);

  async function reopen(id: string, reason: string, askedAt?: number) {
    await backlog.reopen(
      id,
      reason,
      Date.now(),
      async (taskId) =>
        releasable(taskId) && (!runner || (await runner.retire(taskId))),
      askedAt,
    );
    options.onReopened?.();
  }

  return {
    canReopen,
    needsAnswer,
    reopen,
    /** Newest first. */
    pending(): PendingDecision[] {
      return backlog
        .snapshot()
        .candidates.filter(needsAnswer)
        .map((candidate): PendingDecision => {
          const { at, reason, question, options } = handedOver(candidate)!;
          const reports = candidate.evidence.flatMap((item) =>
            item.kind === "feedback" ? [item.id] : [],
          );
          return {
            id: candidate.id,
            askedAt: at,
            kind: reports.length
              ? "feedback"
              : candidate.evidence.some((item) => item.kind === "feature")
                ? "idea"
                : "finding",
            title: candidate.title,
            reason,
            ...(question ? { question } : {}),
            ...(options ? { options } : {}),
            feedbackIds: reports.slice(-20),
          };
        })
        .sort((a, b) => b.askedAt - a.askedAt)
        .slice(0, MAX_PENDING);
    },
    /** The owner's answer: the candidate is checked again with it. */
    async answer(id: string, askedAt: number, answer: string) {
      const candidate = backlog.snapshot().candidates.find((c) => c.id === id);
      if (!candidate) throw new HttpError(404, "improvement_not_found");
      if (!needsAnswer(candidate))
        throw new HttpError(409, "improvement_decision_changed");
      await reopen(id, answer, askedAt);
    },
  };
}
