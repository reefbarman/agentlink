import {
  isBuildableFinding,
  type BuildableFinding,
  type BundledFinding,
} from "./findingScope.js";
import {
  isStarted,
  isUndecided,
  lastReopen,
  NOT_LOOKED_AT,
  type Candidate,
} from "./improvementBacklog.js";
import { downloadRetryAt, isOverTask, type TaskRun } from "./taskStore.js";

/**
 * Which code review findings get a task of their own, and which wait. Each
 * task costs a clone, the full checks, a review by another model and the
 * owner's time, whatever its size. So small improvements are held until a
 * task works on the same files, or until an area has enough of them for a
 * clean-up. Nothing here is lost: what a task leaves out is held again.
 */

/** Held findings added to a task that is about something else. */
export const MAX_ADDED = 3;
/** Held findings in one area that start a clean-up, and the most it takes. */
export const MIN_CLEANUP = 4;
export const MAX_CLEANUP = 5;
/** Tasks that may leave a finding out before it is declined. */
const MAX_LEFT_OUT = 3;

/** The type that sets the task when findings of several share a title. */
const ORDER: readonly BuildableFinding[] = [
  "bug",
  "performance",
  "refactor",
  "test",
];

/** A candidate's findings, if it has nothing else. The rest is the owner's. */
export function onlyFindings(candidate: Candidate) {
  const findings = candidate.evidence.flatMap((item) =>
    item.kind === "finding" && isBuildableFinding(item.type) ? [item] : [],
  );
  const type = ORDER.find((known) =>
    findings.some((item) => item.type === known),
  );
  return type && findings.length === candidate.evidence.length
    ? { type, findings }
    : undefined;
}

/**
 * - `alone`: worth a task of its own.
 * - `large`: a refactor whose plan the owner has to agree to first.
 * - `held`: waits for related work.
 */
export type FindingWork = "alone" | "large" | "held";

/** How to go about a candidate; undefined when it is not only findings. */
export function findingWork(candidate: Candidate): FindingWork | undefined {
  const only = onlyFindings(candidate);
  if (!only) return undefined;
  if (only.type === "bug") return "alone";
  // A task that held it checked the earlier marks, and disagreed.
  const held = candidate.decisions
    .filter((made) => made.decision === "hold")
    .at(-1)?.at;
  const marked = only.findings.filter(
    (item) => held === undefined || item.at > held,
  );
  if (only.type === "refactor" && marked.some((item) => item.large))
    return "large";
  // The owner sent it back to be looked at, not to wait.
  if (candidate.decisions.at(-1)?.decision === "reopen") return "alone";
  return marked.some(
    (item) => item.impact === "high" && item.type !== "refactor",
  )
    ? "alone"
    : "held";
}

/** Waiting for related work, with nothing started or decided. */
export function isHeld(candidate: Candidate): boolean {
  return (
    !candidate.taskId &&
    isUndecided(candidate) &&
    findingWork(candidate) === "held"
  );
}

/** The files a candidate's findings name. */
export function findingFiles(candidate: Candidate): string[] {
  return [
    ...new Set(
      candidate.evidence.flatMap((item) =>
        item.kind === "finding" ? item.files : [],
      ),
    ),
  ];
}

/** A test counts as the file it tests. */
function sources(candidate: Candidate): Set<string> {
  return new Set(
    findingFiles(candidate).map((file) =>
      file.replace(/\.(?:test|spec)(?=\.[cm]?[jt]sx?$)/u, ""),
    ),
  );
}

/** Where most of its files are, such as `apps/server` or `src/agent`. */
export function findingArea(candidate: Candidate): string {
  const counts = new Map<string, number>();
  for (const file of sources(candidate)) {
    const area = file.split("/").slice(0, -1).slice(0, 2).join("/");
    counts.set(area, (counts.get(area) ?? 0) + 1);
  }
  // The first of equally common ones: findings name their main file first.
  return [...counts].reduce((best, next) => (next[1] > best[1] ? next : best), [
    "",
    0,
  ] as [string, number])[0];
}

/** Held findings about the same source files, those sharing most first. */
export function heldWithFiles(
  candidate: Candidate,
  candidates: readonly Candidate[],
): Candidate[] {
  const files = sources(candidate);
  return candidates
    .filter((other) => other.id !== candidate.id && isHeld(other))
    .map((other) => ({
      other,
      shared: [...sources(other)].filter((file) => files.has(file)).length,
    }))
    .filter(({ shared }) => shared > 0)
    .sort((a, b) => b.shared - a.shared)
    .map(({ other }) => other);
}

/** Held findings in the same area, oldest first. May include itself. */
export function heldInArea(
  candidate: Candidate,
  candidates: readonly Candidate[],
): Candidate[] {
  const area = findingArea(candidate);
  return candidates.filter(
    (other) => isHeld(other) && findingArea(other) === area,
  );
}

type TaskOf = (taskId: string) => TaskRun | undefined;

/** A larger refactor whose plan, task or pull request is still open. */
function isUnderWay(candidate: Candidate, taskOf: TaskOf): boolean {
  if (
    !candidate.taskId ||
    candidate.finishedPull ||
    !onlyFindings(candidate)?.findings.some((item) => item.large)
  )
    return false;
  const task = taskOf(candidate.taskId);
  const latest = candidate.decisions.at(-1);
  return (
    !!task &&
    (!isOverTask(task) ||
      // It carries on by itself.
      downloadRetryAt(task) !== undefined ||
      // Its plan or question waits for the owner.
      (!!latest &&
        !isStarted(latest) &&
        (latest.decision === "defer" || latest.decision === "investigate")))
  );
}

/**
 * Candidates in the order to start them: those with a task of their own, then
 * a larger refactor if none is under way, then clean-ups.
 */
export function findingQueue(
  candidates: readonly Candidate[],
  taskOf: TaskOf,
): Candidate[] {
  const waiting = candidates.filter(
    (candidate) => !candidate.taskId && isUndecided(candidate),
  );
  const like = (work: FindingWork) =>
    waiting.filter((candidate) => findingWork(candidate) === work);
  const large = candidates.some((candidate) => isUnderWay(candidate, taskOf))
    ? []
    : like("large");
  // One the owner has answered is under way too: it goes before new ones.
  const answered = (candidate: Candidate) => lastReopen(candidate) >= 0;
  return [
    ...like("alone"),
    ...large.filter(answered),
    ...large.filter((candidate) => !answered(candidate)),
    ...like("held").filter(
      (candidate) => heldInArea(candidate, candidates).length >= MIN_CLEANUP,
    ),
  ];
}

/** The plan the owner was asked about, if they have answered since. */
export function answeredPlan(candidate: Candidate) {
  const reopened = lastReopen(candidate);
  return candidate.decisions
    .slice(0, Math.max(reopened, 0))
    .filter((made) => made.decision === "defer" && made.question)
    .at(-1);
}

const OUTCOMES = ["done", "covered", "decline", "hold"] as const;

/** What a task did about one of them. */
export interface BundleOutcome {
  /** Position in the task's bundle, from 1. */
  readonly number: number;
  readonly decision: (typeof OUTCOMES)[number];
  readonly reason: string;
}

/** What a task said about its bundle, or undefined if it did not. */
export function parseBundleOutcomes(
  text: string | undefined,
  bundle: readonly BundledFinding[],
): BundleOutcome[] | undefined {
  const block = [
    ...(text ?? "").matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gu),
  ].at(-1)?.[1];
  if (!block) return undefined;
  try {
    const raw = JSON.parse(block) as { findings?: unknown } | null;
    if (!Array.isArray(raw?.findings)) return undefined;
    const outcomes = new Map<number, BundleOutcome>();
    for (const item of raw.findings as (Record<string, unknown> | null)[]) {
      const decision = OUTCOMES.find((known) => known === item?.decision);
      const number = item?.number;
      const reason =
        typeof item?.reason === "string"
          ? item.reason.trim().slice(0, 1_000)
          : "";
      if (
        !decision ||
        typeof number !== "number" ||
        !bundle[number - 1] ||
        (!reason && decision !== "done")
      )
        continue;
      outcomes.set(number, { number, decision, reason });
    }
    return outcomes.size > 0 ? [...outcomes.values()] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What to record for a bundled finding its task did not do. One that tasks
 * keep leaving out is declined, or it would be tried for ever.
 */
export function leftOut(
  candidate: Candidate,
  outcome: BundleOutcome | undefined,
  looked: boolean,
): { decision: "covered" | "decline" | "hold"; reason: string } {
  if (outcome && outcome.decision !== "done" && outcome.decision !== "hold")
    return { decision: outcome.decision, reason: outcome.reason };
  if (!looked && !outcome) return { decision: "hold", reason: NOT_LOOKED_AT };
  const reason =
    (outcome?.decision === "hold" && outcome.reason) ||
    "Its task did not say that it was done.";
  const before = candidate.decisions.filter(
    (made) => made.decision === "hold" && made.reason !== NOT_LOOKED_AT,
  ).length;
  return before + 1 >= MAX_LEFT_OUT
    ? {
        decision: "decline",
        reason:
          `${MAX_LEFT_OUT} tasks left this out, so it is not tried again. The last reason: ${reason}`.slice(
            0,
            1_000,
          ),
      }
    : { decision: "hold", reason };
}
