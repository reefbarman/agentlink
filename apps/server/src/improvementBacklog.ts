import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { writeFileAtomic } from "./atomicFile.js";
import type { FeedbackReport } from "./feedbackIntake.js";
import { HttpError } from "./httpJson.js";
import { newTaskId, TASK_ID_PATTERN } from "./taskStore.js";

export const decisions = [
  "build",
  "investigate",
  "defer",
  "decline",
  "covered",
] as const;
type Decision = {
  /**
   * `reopen` is recorded by `reopen`, never chosen as a decision. Nor is
   * `hold`: automatic work keeps a small finding for related work.
   */
  decision: (typeof decisions)[number] | "reopen" | "hold";
  reason: string;
  /** What automatic work asks the owner, when it left the decision to them. */
  question?: string;
  /** Its proposals, the recommended one first. */
  options?: readonly string[];
  at: number;
};
type Feature = {
  kind: "feature";
  jobId: string;
  runId: string;
  at: number;
  title: string;
  detail: string;
  url?: string;
};

/** What a code review finding asks for. New features are ideas instead. */
const FINDING_TYPES = ["test", "refactor", "bug", "performance"] as const;
type FindingType = (typeof FINDING_TYPES)[number];
const FINDING_IMPACTS = ["high", "low"] as const;
/** Only ever from the job the owner chose for code review. */
type Finding = {
  kind: "finding";
  type: FindingType;
  jobId: string;
  runId: string;
  at: number;
  title: string;
  detail: string;
  /** Paths in the repository. */
  files: string[];
  /** The reviewer's claim. Without one, it counts as low. */
  impact?: (typeof FINDING_IMPACTS)[number];
  /** A refactor of a whole area, which needs a plan the owner agrees to. */
  large?: true;
};
type Evidence =
  | Feature
  | Finding
  | (FeedbackReport & { kind: "feedback"; at: number });
export interface Candidate {
  id: string;
  title: string;
  evidence: Evidence[];
  decisions: Decision[];
  taskId?: string;
  objective?: string;
  // Evidence is append-only. A recurrence after closure needs a fresh decision.
  finishedPull?: {
    url: string;
    outcome: "merged" | "closed";
    evidenceCount: number;
    /** GitHub closure can predate the watcher's first observation. */
    closedAt?: number;
  };
}
interface Backlog {
  schemaVersion: 1;
  /** Jobs whose reports may add ideas. */
  jobIds: string[];
  /** The code review job: its reports may add findings, and ideas. */
  reviewJobId?: string;
  /** When the owner paused automatic work, while it is paused. */
  pausedAt?: number;
  candidates: Candidate[];
}

const MAX_IDEA_JOBS = 20;
/** Where to look; the change itself may touch more. */
const MAX_FINDING_FILES = 30;

/** The decision recorded when automatic triage takes a candidate. */
export const TRIAGE_STARTED =
  "Automatic triage is checking this against the code.";
/** The same, for a code review finding. */
export const FINDING_STARTED =
  "Automatic work on this code review finding has started.";
/** The same, for a feature idea. */
export const IDEA_STARTED = "Automatic work on this idea has started.";
/** The same, for a held finding that another task does along with its own. */
export const BUNDLE_STARTED =
  "Automatic work picked this up together with related findings.";
const STARTED: readonly string[] = [
  TRIAGE_STARTED,
  FINDING_STARTED,
  IDEA_STARTED,
  BUNDLE_STARTED,
];

/** A bundled finding goes back on hold when its task never got to it. */
export const NOT_LOOKED_AT =
  "The task it was bundled with ended without getting to it.";

/** The provisional decision while automatic work is on a candidate. */
export function isStarted({ reason }: Pick<Decision, "reason">): boolean {
  return STARTED.includes(reason);
}

/** Its task let it go: whatever is decided next is about a new check. */
function isReleased({ decision }: Decision): boolean {
  return decision === "reopen" || decision === "hold";
}

/** Nothing decided yet, or not since it was reopened or put on hold. */
export function isUndecided(candidate: Pick<Candidate, "decisions">): boolean {
  const latest = candidate.decisions.at(-1);
  return !latest || isReleased(latest);
}

/** Position of the owner's last reopen, or -1. */
export function lastReopen(candidate: Pick<Candidate, "decisions">): number {
  return candidate.decisions.map((made) => made.decision).lastIndexOf("reopen");
}

// Match exact wording across sources, never guess that similar requests are duplicates.
function key(text: string) {
  return text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Repository paths: relative, with no way out of the clone. */
function isFileList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_FINDING_FILES &&
    value.every(
      (file) =>
        typeof file === "string" &&
        file.length <= 300 &&
        /^[^/\\\s][^\\\r\n]*$/u.test(file) &&
        !file.split("/").includes(".."),
    )
  );
}

const IDEA = "AGENTLINK_IDEA:";
const FINDING = "AGENTLINK_FINDING:";

/** Only explicit single-line records, not prose or arbitrary chat history. */
function suggestions(
  text: string,
  jobId: string,
  runId: string,
  at: number,
  review: boolean,
): (Feature | Finding)[] {
  const items: (Feature | Finding)[] = [];
  for (const line of text.split("\n")) {
    const prefix = line.startsWith(IDEA)
      ? IDEA
      : review && line.startsWith(FINDING)
        ? FINDING
        : undefined;
    if (!prefix || line.length > 8192) continue;
    const fields =
      prefix === IDEA
        ? ["title", "detail", "url"]
        : ["type", "title", "detail", "files", "impact", "large"];
    try {
      const raw = JSON.parse(line.slice(prefix.length)) as Record<
        string,
        unknown
      >;
      if (!raw || Object.keys(raw).some((k) => !fields.includes(k))) continue;
      const { title, detail, url } = raw;
      if (
        typeof title !== "string" ||
        !title.trim() ||
        title.length > 500 ||
        typeof detail !== "string" ||
        !detail.trim() ||
        detail.length > 2000
      )
        continue;
      if (prefix === FINDING) {
        const type = FINDING_TYPES.find((known) => known === raw.type);
        const { files } = raw;
        if (!type || !isFileList(files)) continue;
        // A wrong mark is no mark: it must not cost the finding itself.
        const impact = FINDING_IMPACTS.find((known) => known === raw.impact);
        items.push({
          kind: "finding",
          type,
          jobId,
          runId,
          at,
          title,
          detail,
          files,
          ...(impact ? { impact } : {}),
          ...(type === "refactor" && raw.large === true ? { large: true } : {}),
        });
        if (items.length === 50) break;
        continue;
      }
      if (url !== undefined) {
        if (typeof url !== "string" || url.length > 1000) continue;
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password)
          continue;
      }
      items.push({
        kind: "feature",
        jobId,
        runId,
        at,
        title,
        detail,
        ...(url ? { url } : {}),
      });
      if (items.length === 50) break;
    } catch {
      // Malformed records cannot suppress other suggestions in the report.
    }
  }
  return items;
}

async function read(file: string): Promise<Backlog> {
  const raw = await fs
    .readFile(file, "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
  if (raw === undefined)
    return { schemaVersion: 1, jobIds: [], candidates: [] };
  // `jobId` was the only source before there could be several.
  const { jobId, ...stored } = JSON.parse(raw) as Backlog & { jobId?: string };
  const data: Backlog = {
    ...stored,
    jobIds: stored.jobIds ?? (jobId === undefined ? [] : [jobId]),
  };
  // Never silently reset approval receipts or accept a partial task reservation.
  if (
    data.schemaVersion !== 1 ||
    !Array.isArray(data.candidates) ||
    !Array.isArray(data.jobIds) ||
    data.jobIds.some((id) => typeof id !== "string") ||
    (data.reviewJobId !== undefined && typeof data.reviewJobId !== "string") ||
    (data.pausedAt !== undefined && !Number.isFinite(data.pausedAt)) ||
    data.candidates.some(
      (c) =>
        !c ||
        typeof c.id !== "string" ||
        typeof c.title !== "string" ||
        !Array.isArray(c.evidence) ||
        !c.evidence.length ||
        !Array.isArray(c.decisions) ||
        (c.finishedPull !== undefined &&
          (!c.taskId ||
            !c.finishedPull ||
            typeof c.finishedPull.url !== "string" ||
            !["merged", "closed"].includes(c.finishedPull.outcome) ||
            (c.finishedPull.closedAt !== undefined &&
              !Number.isFinite(c.finishedPull.closedAt)) ||
            !Number.isInteger(c.finishedPull.evidenceCount) ||
            c.finishedPull.evidenceCount < 1 ||
            c.finishedPull.evidenceCount > c.evidence.length)) ||
        ((c.taskId !== undefined || c.objective !== undefined) &&
          (typeof c.taskId !== "string" ||
            !TASK_ID_PATTERN.test(c.taskId) ||
            typeof c.objective !== "string")),
    )
  ) {
    throw new Error("Invalid improvement backlog");
  }
  return data;
}

export type ImprovementBacklog = Awaited<
  ReturnType<typeof openImprovementBacklog>
>;

export async function openImprovementBacklog(
  file: string,
  intakeLimit = 8 * 1024 * 1024,
) {
  let state = await read(file);
  let full = Buffer.byteLength(JSON.stringify(state)) >= intakeLimit;
  let pending = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = pending.then(operation);
    pending = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
  async function save(next: Backlog) {
    const content = JSON.stringify(next);
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(file, content);
    state = next;
  }
  function find(id: string) {
    const candidate = state.candidates.find((c) => c.id === id);
    if (!candidate) throw new HttpError(404, "improvement_not_found");
    return candidate;
  }
  function replace(...changed: Candidate[]) {
    const byId = new Map(changed.map((c) => [c.id, c]));
    return save({
      ...state,
      candidates: state.candidates.map((c) => byId.get(c.id) ?? c),
    });
  }
  /** Without its task, and with the decision that let it go. */
  function released(candidate: Candidate, decision: Decision): Candidate {
    const {
      taskId: _taskId,
      objective: _objective,
      finishedPull: _finishedPull,
      ...rest
    } = candidate;
    return { ...rest, decisions: [...rest.decisions, decision] };
  }
  async function ingest(items: Evidence[]) {
    const candidates = new Map(state.candidates.map((c) => [key(c.title), c]));
    let added = 0;
    for (const item of items) {
      const title = (
        item.kind === "feedback" ? item.summary : item.title
      ).trim();
      const k = key(title);
      const candidate = candidates.get(k) ?? {
        id: randomUUID(),
        title,
        decisions: [],
        evidence: [],
      };
      if (
        item.kind !== "feedback" &&
        candidate.evidence.some(
          (e) =>
            e.kind !== "feedback" &&
            e.jobId === item.jobId &&
            e.detail === item.detail &&
            (e.kind === "feature"
              ? item.kind === "feature" && e.url === item.url
              : item.kind === "finding" &&
                e.type === item.type &&
                // New marks change what happens to it.
                (e.impact === item.impact || !item.impact) &&
                (e.large === item.large || !item.large)),
        )
      )
        continue;
      candidates.set(k, {
        ...candidate,
        evidence: [...candidate.evidence, item],
      });
      added++;
    }
    if (added) {
      const next = { ...state, candidates: [...candidates.values()] };
      // Don't evict earlier decisions or receipts under pressure. Owner actions remain possible.
      if (Buffer.byteLength(JSON.stringify(next)) > intakeLimit) {
        full = true;
        return false;
      }
      await save(next);
    }
    return true;
  }
  /**
   * Give a candidate its one task, and the same one to those `bundled` with
   * it. They are kept as they were if none was admitted.
   */
  async function admit(
    previous: Candidate,
    reserved: Candidate,
    objective: string,
    create: (taskId: string) => Promise<void>,
    bundled: readonly Candidate[] = [],
    at = 0,
  ) {
    // Reserve before the runner can enqueue work. A lost response, deletion or
    // uncertain crash must never give the same candidate a second task.
    const taskId = newTaskId();
    await replace(
      { ...reserved, taskId, objective },
      ...bundled.map((candidate) => ({
        ...candidate,
        taskId,
        // The whole text is with the first one.
        objective: `Together with: ${previous.title}`,
        decisions: [
          ...candidate.decisions,
          { decision: "investigate" as const, reason: BUNDLE_STARTED, at },
        ],
      })),
    );
    try {
      await create(taskId);
    } catch (error) {
      // Only known pre-admission failures are safe to retry.
      if (
        error instanceof HttpError &&
        [
          "maintenance",
          "server_closing",
          "task_limit_reached",
          "task_exists",
          "authentication_required",
        ].includes(error.code)
      )
        await replace(previous, ...bundled);
      throw error;
    }
    return taskId;
  }
  return {
    snapshot: () => state,
    finishPull(
      taskId: string,
      url: string,
      outcome: "merged" | "closed",
      closedAt?: number,
    ) {
      return serial(async () => {
        // A reopen retires the old task. A retry must not extend its coverage.
        const finished = state.candidates.filter(
          (c) => c.taskId === taskId && c.finishedPull?.url !== url,
        );
        if (finished.length === 0) return;
        await replace(
          ...finished.map((candidate) => ({
            ...candidate,
            finishedPull: {
              url,
              outcome,
              evidenceCount: candidate.evidence.length,
              ...(closedAt !== undefined && { closedAt }),
            },
          })),
        );
      });
    },
    isFull: () => full,
    flush: () => pending,
    /**
     * Choose the jobs whose reports count from now on. What is left out
     * stays as it is; a `null` review job stops findings.
     */
    select(sources: {
      readonly jobIds?: readonly string[] | undefined;
      readonly reviewJobId?: string | null | undefined;
    }) {
      return serial(async () => {
        const { jobIds = state.jobIds, reviewJobId = state.reviewJobId } =
          sources;
        if (jobIds.length > MAX_IDEA_JOBS)
          throw new HttpError(400, "too_many_improvement_sources");
        const { reviewJobId: _previous, ...rest } = state;
        await save({
          ...rest,
          jobIds: [...new Set(jobIds)],
          ...(reviewJobId ? { reviewJobId } : {}),
        });
      });
    },
    /** Pause automatic work, or end the pause. Pausing again changes nothing. */
    setPaused(paused: boolean, at: number) {
      return serial(async () => {
        if (paused === (state.pausedAt !== undefined)) return;
        const { pausedAt: _previous, ...rest } = state;
        await save(paused ? { ...rest, pausedAt: at } : rest);
      });
    },
    collectsFrom: (jobId: string) =>
      state.reviewJobId === jobId || state.jobIds.includes(jobId),
    feedback(report: FeedbackReport, at: number) {
      return serial(async () => {
        const id = report.id.toLowerCase();
        const { detail, suggestion, version, source } = report;
        const extra = {
          ...(detail ? { detail } : {}),
          ...(suggestion ? { suggestion } : {}),
          ...(version ? { version } : {}),
          ...(source ? { source } : {}),
        };
        for (const c of state.candidates) {
          const previous = c.evidence.find(
            (e) => e.kind === "feedback" && e.id === id,
          );
          if (previous?.kind !== "feedback") continue;
          // Sent again by a newer client: add what the first copy lacked.
          // What is already recorded never changes.
          const filled = { ...extra, ...previous };
          if (Object.keys(filled).length === Object.keys(previous).length)
            return previous;
          const candidate = {
            ...c,
            evidence: c.evidence.map((e) => (e === previous ? filled : e)),
          };
          const size = Buffer.byteLength(
            JSON.stringify({
              ...state,
              candidates: state.candidates.map((other) =>
                other === c ? candidate : other,
              ),
            }),
          );
          if (size > intakeLimit) {
            full = true;
            return previous;
          }
          await replace(candidate);
          return filled;
        }
        const item = {
          kind: "feedback" as const,
          id,
          tool: report.tool,
          category: report.category,
          summary: report.summary,
          ...extra,
          at,
        };
        // Even when full, return the report to the independent Inbox writer.
        await ingest([item]);
        return item;
      });
    },
    report(jobId: string, runId: string, text: string, at: number) {
      return serial(async () => {
        const review = state.reviewJobId === jobId;
        if (!review && !state.jobIds.includes(jobId)) return;
        if (!(await ingest(suggestions(text, jobId, runId, at, review)))) {
          throw new HttpError(507, "improvement_backlog_full");
        }
      });
    },
    decide(id: string, decision: Decision) {
      return serial(async () => {
        const candidate = find(id);
        if (candidate.taskId)
          throw new HttpError(409, "improvement_already_assigned");
        await replace({
          ...candidate,
          decisions: [...candidate.decisions, decision],
        });
      });
    },
    /**
     * Put a decided candidate back in the queue, for the owner only. The
     * history stays; its task is let go, so a new one can start. `retire`
     * keeps that task from working again, or says it is not over yet. With
     * `decidedAt`, only while the latest decision is the one made then.
     */
    reopen(
      id: string,
      reason: string,
      at: number,
      retire: (taskId: string) => boolean | Promise<boolean>,
      decidedAt?: number,
    ) {
      return serial(async () => {
        const candidate = find(id);
        const { taskId } = candidate;
        if (isUndecided(candidate))
          throw new HttpError(409, "improvement_not_decided");
        if (
          decidedAt !== undefined &&
          candidate.decisions.at(-1)?.at !== decidedAt
        )
          throw new HttpError(409, "improvement_decision_changed");
        if (taskId && !(await retire(taskId)))
          throw new HttpError(409, "improvement_task_open");
        // Retired, so it cannot finish what it was given along with this.
        const waiting = state.candidates.filter(
          (c) =>
            taskId &&
            c.taskId === taskId &&
            c.id !== id &&
            isStarted(c.decisions.at(-1)!),
        );
        await replace(
          released(candidate, { decision: "reopen", reason, at }),
          ...waiting.map((c) =>
            released(c, { decision: "hold", reason: NOT_LOOKED_AT, at }),
          ),
        );
      });
    },
    approve(
      id: string,
      objective: string,
      create: (taskId: string) => Promise<void>,
    ) {
      return serial(async () => {
        const candidate = find(id);
        if (candidate.taskId) {
          if (candidate.objective !== objective)
            throw new HttpError(409, "improvement_already_assigned");
          return candidate.taskId;
        }
        if (candidate.decisions.at(-1)?.decision !== "build")
          throw new HttpError(409, "improvement_not_accepted");
        return admit(candidate, candidate, objective, create);
      });
    },
    /**
     * Start automatic work on a candidate. Does nothing once it has a task or
     * the owner has decided on it, unless they reopened it since. `started`
     * is the decision's reason, which the daily limits count. `plan` sees
     * the candidate as it is then: no objective leaves it alone. Those it
     * names as `bundled` get the same task.
     */
    triage(
      id: string,
      plan: (
        candidate: Candidate,
      ) =>
        | { readonly objective: string; readonly bundled?: readonly string[] }
        | undefined,
      at: number,
      create: (taskId: string) => Promise<void>,
      started = TRIAGE_STARTED,
    ) {
      return serial(async () => {
        const candidate = find(id);
        if (candidate.taskId || !isUndecided(candidate)) return undefined;
        const planned = plan(candidate);
        if (!planned) return undefined;
        const bundled = (planned.bundled ?? []).map(find);
        if (
          bundled.some((c) => c.id === id || c.taskId || !isUndecided(c)) ||
          new Set(bundled).size !== bundled.length
        )
          throw new Error("Only undecided improvements can be bundled");
        const decision: Decision = {
          decision: "investigate",
          reason: started,
          at,
        };
        return admit(
          candidate,
          { ...candidate, decisions: [...candidate.decisions, decision] },
          planned.objective,
          create,
          bundled,
          at,
        );
      });
    },
    /**
     * Record how automatic triage ended, once. A task with several
     * candidates settles each by its `id`. `release` lets it go from the
     * task, which did not make its change.
     */
    settle(
      taskId: string,
      decision: Decision,
      {
        id,
        release,
      }: { readonly id?: string; readonly release?: boolean } = {},
    ) {
      return serial(async () => {
        const candidate = state.candidates.find(
          (c) => c.taskId === taskId && (id === undefined || c.id === id),
        );
        if (candidate && release) {
          await replace(released(candidate, decision));
          return;
        }
        // Any earlier copy counts: a later decision by the owner stands.
        // Before it was released, it was another task's.
        if (
          !candidate ||
          candidate.decisions
            .slice(candidate.decisions.map(isReleased).lastIndexOf(true) + 1)
            .some(
              (made) =>
                made.decision === decision.decision &&
                made.reason === decision.reason,
            )
        )
          return;
        await replace({
          ...candidate,
          decisions: [...candidate.decisions, decision],
        });
      });
    },
  };
}
