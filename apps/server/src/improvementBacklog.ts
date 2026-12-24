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
  /** `reopen` is recorded by `reopen`, never chosen as a decision. */
  decision: (typeof decisions)[number] | "reopen";
  reason: string;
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
type Evidence = Feature | (FeedbackReport & { kind: "feedback"; at: number });
interface Candidate {
  id: string;
  title: string;
  evidence: Evidence[];
  decisions: Decision[];
  taskId?: string;
  objective?: string;
}
interface Backlog {
  schemaVersion: 1;
  jobId?: string;
  candidates: Candidate[];
}

/** The decision recorded when automatic triage takes a candidate. */
export const TRIAGE_STARTED =
  "Automatic triage is checking this against the code.";

/** Nothing decided yet, or not since the owner reopened it. */
export function isUndecided(candidate: Pick<Candidate, "decisions">): boolean {
  const latest = candidate.decisions.at(-1);
  return !latest || latest.decision === "reopen";
}

/** Position of the owner's last reopen, or -1. */
export function lastReopen(candidate: Pick<Candidate, "decisions">): number {
  return candidate.decisions.map((made) => made.decision).lastIndexOf("reopen");
}

// Match exact wording across sources, never guess that similar requests are duplicates.
function key(text: string) {
  return text.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

/** Only explicit single-line records, not prose or arbitrary chat history. */
function suggestions(
  text: string,
  jobId: string,
  runId: string,
  at: number,
): Feature[] {
  const items: Feature[] = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("AGENTLINK_IDEA:") || line.length > 8192) continue;
    try {
      const raw = JSON.parse(line.slice("AGENTLINK_IDEA:".length)) as Record<
        string,
        unknown
      >;
      if (
        !raw ||
        Object.keys(raw).some((k) => !["title", "detail", "url"].includes(k))
      )
        continue;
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
  if (raw === undefined) return { schemaVersion: 1, candidates: [] };
  const data = JSON.parse(raw) as Backlog;
  // Never silently reset approval receipts or accept a partial task reservation.
  if (
    data?.schemaVersion !== 1 ||
    !Array.isArray(data.candidates) ||
    (data.jobId !== undefined && typeof data.jobId !== "string") ||
    data.candidates.some(
      (c) =>
        !c ||
        typeof c.id !== "string" ||
        typeof c.title !== "string" ||
        !Array.isArray(c.evidence) ||
        !c.evidence.length ||
        !Array.isArray(c.decisions) ||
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
  function replace(candidate: Candidate) {
    return save({
      ...state,
      candidates: state.candidates.map((c) =>
        c.id === candidate.id ? candidate : c,
      ),
    });
  }
  async function ingest(items: Evidence[]) {
    const candidates = new Map(state.candidates.map((c) => [key(c.title), c]));
    let added = 0;
    for (const item of items) {
      const title = (
        item.kind === "feature" ? item.title : item.summary
      ).trim();
      const k = key(title);
      const candidate = candidates.get(k) ?? {
        id: randomUUID(),
        title,
        decisions: [],
        evidence: [],
      };
      if (
        item.kind === "feature" &&
        candidate.evidence.some(
          (e) =>
            e.kind === "feature" &&
            e.jobId === item.jobId &&
            e.detail === item.detail &&
            e.url === item.url,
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
  /** Give a candidate its one task. `previous` is kept if none was admitted. */
  async function admit(
    previous: Candidate,
    reserved: Candidate,
    objective: string,
    create: (taskId: string) => Promise<void>,
  ) {
    // Reserve before the runner can enqueue work. A lost response, deletion or
    // uncertain crash must never give the same candidate a second task.
    const taskId = newTaskId();
    await replace({ ...reserved, taskId, objective });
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
        await replace(previous);
      throw error;
    }
    return taskId;
  }
  return {
    snapshot: () => state,
    isFull: () => full,
    flush: () => pending,
    select(jobId: string | null) {
      return serial(() =>
        save({
          schemaVersion: 1,
          candidates: state.candidates,
          ...(jobId ? { jobId } : {}),
        }),
      );
    },
    feedback(report: FeedbackReport, at: number) {
      return serial(async () => {
        const id = report.id.toLowerCase();
        const { detail, suggestion, version } = report;
        const extra = {
          ...(detail ? { detail } : {}),
          ...(suggestion ? { suggestion } : {}),
          ...(version ? { version } : {}),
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
        if (state.jobId !== jobId) return;
        if (!(await ingest(suggestions(text, jobId, runId, at)))) {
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
     * keeps that task from working again, or says it is not over yet.
     */
    reopen(
      id: string,
      reason: string,
      at: number,
      retire: (taskId: string) => boolean | Promise<boolean>,
    ) {
      return serial(async () => {
        const { taskId, objective: _objective, ...candidate } = find(id);
        if (isUndecided(candidate))
          throw new HttpError(409, "improvement_not_decided");
        if (taskId && !(await retire(taskId)))
          throw new HttpError(409, "improvement_task_open");
        await replace({
          ...candidate,
          decisions: [
            ...candidate.decisions,
            { decision: "reopen", reason, at },
          ],
        });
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
     * Start automatic triage. Does nothing once the candidate has a task or
     * the owner has decided on it, unless they reopened it since.
     */
    triage(
      id: string,
      objective: string,
      at: number,
      create: (taskId: string) => Promise<void>,
    ) {
      return serial(async () => {
        const candidate = find(id);
        if (candidate.taskId || !isUndecided(candidate)) return undefined;
        const decision: Decision = {
          decision: "investigate",
          reason: TRIAGE_STARTED,
          at,
        };
        return admit(
          candidate,
          { ...candidate, decisions: [...candidate.decisions, decision] },
          objective,
          create,
        );
      });
    },
    /** Record how automatic triage ended, once. */
    settle(taskId: string, decision: Decision) {
      return serial(async () => {
        const candidate = state.candidates.find((c) => c.taskId === taskId);
        // Any earlier copy counts: a later decision by the owner stands.
        // Before a reopen, it was another task's.
        if (
          !candidate ||
          candidate.decisions
            .slice(lastReopen(candidate) + 1)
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
