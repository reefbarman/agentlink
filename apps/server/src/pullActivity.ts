import { createHash } from "node:crypto";

import { isAssistantComment } from "./pullCommentMarker.js";

/** Longest quoted GitHub text per event. */
const MAX_TEXT_LENGTH = 2_000;
/** A job still waiting for a runner after this long is worth a look. */
const NEVER_STARTED_AFTER = 60 * 60_000;
const MAX_FIRST_QUEUED = 5_000;

export interface PullEvent {
  key: string;
  summary: string;
  /** Absent from publishers built before automatic follow-ups. */
  kind?: "check" | "feedback" | "notice";
  /** The GitHub login that wrote the feedback. */
  author?: string;
  /** The comment, or what the failed check reported, shortened. */
  text?: string;
  /** When GitHub says it happened or was last edited (ISO 8601). */
  at?: string;
  /** A failed check that a change to the branch might fix. */
  fixable?: boolean;
  /** The first comment of the inline review thread it is in. */
  thread?: number;
}

export interface PullActivity {
  state: "open" | "closed";
  /** Absent on older publishers. */
  merged?: boolean;
  closedAt?: number;
  head: string;
  branch: string;
  events: PullEvent[];
  /** Checks on the head that have not finished. Absent on older publishers. */
  pendingChecks?: number;
}

type Row = Record<string, unknown>;
function row(value: unknown): Row {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid GitHub response");
  return value as Row;
}
function text(value: unknown) {
  if (typeof value !== "string") throw new Error("Invalid GitHub field");
  return value;
}

/** Untrusted text without control or invisible characters, shortened. */
function quoted(...values: unknown[]) {
  return values
    .filter((value) => typeof value === "string")
    .join("\n")
    .replace(/[^\P{C}\n\t]/gu, "")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

// Publisher only. Never follow URLs from a response or pass raw API payloads
// (including repository metadata) across the credential boundary.
export async function readPullActivity(
  number: number,
  get: (path: string) => Promise<Row>,
  now = Date.now(),
  /** When queued checks without a start time were first seen, by ID. */
  firstQueued = new Map<unknown, number>(),
): Promise<PullActivity> {
  const path = `/pulls/${number}`;
  const pr = await get(path);
  const head = text(row(pr.head).sha);
  const branch = text(row(pr.head).ref);
  if (
    !/^[0-9a-f]{40}$/u.test(head) ||
    (pr.state !== "open" && pr.state !== "closed")
  )
    throw new Error("Invalid pull request");
  const events: PullActivity["events"] = [];
  const result: PullActivity = { state: pr.state, head, branch, events };
  if (pr.state === "closed") {
    if (typeof pr.merged === "boolean") result.merged = pr.merged;
    if (typeof pr.closed_at === "string") {
      const closedAt = Date.parse(pr.closed_at);
      if (Number.isFinite(closedAt)) result.closedAt = closedAt;
    }
    return result;
  }
  async function pages(route: string, field = "items") {
    const rows: Row[] = [];
    for (let page = 1; page <= 10; page++) {
      const pageData = await get(`${route}?per_page=100&page=${page}`);
      if (field === "check_runs" && pageData.checksUnavailable === true) {
        add(
          "permission",
          { id: number },
          [head],
          "CI unavailable: grant Checks read access to the GitHub connection",
          { kind: "notice" },
        );
      }
      const batch = pageData[field];
      if (!Array.isArray(batch)) throw new Error("Invalid GitHub page");
      rows.push(...batch.map(row));
      if (batch.length < 100) return rows;
    }
    throw new Error("Pull activity exceeds page limit");
  }
  function add(
    kind: string,
    item: Row,
    revision: unknown[],
    summary: string,
    detail: Omit<PullEvent, "key" | "summary">,
  ) {
    if (!Number.isSafeInteger(item.id))
      throw new Error("Missing GitHub event ID");
    const key = createHash("sha256")
      .update(JSON.stringify([kind, item.id, ...revision]))
      .digest("hex");
    events.push({
      key,
      summary: summary.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").slice(0, 180),
      ...detail,
    });
  }
  const checks = await pages(`/commits/${head}/check-runs`, "check_runs");
  result.pendingChecks = checks.filter(
    (check) => check.status !== "completed",
  ).length;
  for (const check of checks) {
    if (
      check.status === "completed" &&
      ["failure", "timed_out", "action_required", "startup_failure"].includes(
        String(check.conclusion),
      )
    ) {
      const output = check.output ? row(check.output) : {};
      const reported = quoted(output.title, output.summary);
      add(
        "check",
        check,
        [head, check.conclusion, check.completed_at],
        `CI: ${text(check.name)} (${check.conclusion})`,
        {
          kind: "check",
          // Someone has to act on GitHub; no commit can.
          fixable: check.conclusion !== "action_required",
          ...(typeof check.completed_at === "string"
            ? { at: check.completed_at }
            : {}),
          ...(reported ? { text: reported } : {}),
        },
      );
    } else if (
      check.status === "completed" &&
      (check.conclusion === "cancelled" || check.conclusion === "stale")
    ) {
      // GitHub also cancels a job no runner picked up. Neither says anything
      // about the change, so only the owner is told.
      add(
        "check",
        check,
        [head, check.conclusion, check.completed_at],
        `CI: ${text(check.name).slice(0, 120)} (cancelled or never started)`,
        {
          kind: "notice",
          ...(typeof check.completed_at === "string"
            ? { at: check.completed_at }
            : {}),
        },
      );
    } else if (check.status === "queued") {
      let since: number;
      if (typeof check.started_at === "string") {
        since = Date.parse(check.started_at);
      } else {
        since = firstQueued.get(check.id) ?? now;
        firstQueued.set(check.id, since);
        // Forget the oldest: checks that started are never looked up again.
        if (firstQueued.size > MAX_FIRST_QUEUED)
          firstQueued.delete(firstQueued.keys().next().value);
      }
      if (now - since > NEVER_STARTED_AFTER) {
        add(
          "check",
          check,
          [head, "queued"],
          `CI: ${text(check.name).slice(0, 120)} (not started after an hour)`,
          { kind: "notice", at: new Date(since).toISOString() },
        );
      }
    }
  }
  for (const [kind, route] of [
    ["Review", `${path}/reviews`],
    ["Inline", `${path}/comments`],
    ["Comment", `/issues/${number}/comments`],
  ] as const) {
    for (const item of await pages(route)) {
      const body = text(item.body ?? "").trim();
      if (
        kind === "Review" &&
        (item.state === "PENDING" || item.state === "DISMISSED")
      )
        continue;
      if (!body && item.state !== "CHANGES_REQUESTED") continue;
      if (isAssistantComment(body)) continue;
      // GitHub takes replies to a thread's first comment only.
      const thread = item.in_reply_to_id ?? item.id;
      const user = item.user ? row(item.user) : {};
      const at = item.updated_at ?? item.submitted_at;
      const comment = quoted(
        kind === "Inline"
          ? `${text(item.path)}${typeof item.line === "number" ? `:${item.line}` : ""}`
          : undefined,
        body,
      );
      // A human review may use the same login as the publishing connection.
      add(
        kind,
        item,
        [item.updated_at, item.state, body],
        `${kind}${kind === "Inline" ? ` ${text(item.path)}` : ""}: ${body || "Changes requested"}`,
        {
          // An approval is good news, not something to fix.
          kind: item.state === "APPROVED" ? "notice" : "feedback",
          ...(typeof user.login === "string" ? { author: user.login } : {}),
          ...(comment ? { text: comment } : {}),
          ...(typeof at === "string" ? { at } : {}),
          ...(kind === "Inline" && Number.isSafeInteger(thread)
            ? { thread: thread as number }
            : {}),
        },
      );
    }
  }
  return result;
}
