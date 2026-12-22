import { createHash } from "node:crypto";

export interface PullActivity {
  state: "open" | "closed";
  head: string;
  branch: string;
  events: { key: string; summary: string }[];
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

// Publisher only. Never follow URLs from a response or pass raw API payloads
// (including repository metadata) across the credential boundary.
export async function readPullActivity(
  number: number,
  get: (path: string) => Promise<Row>,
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
  if (pr.state === "closed") return result;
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
        );
      }
      const batch = pageData[field];
      if (!Array.isArray(batch)) throw new Error("Invalid GitHub page");
      rows.push(...batch.map(row));
      if (batch.length < 100) return rows;
    }
    throw new Error("Pull activity exceeds page limit");
  }
  function add(kind: string, item: Row, revision: unknown[], summary: string) {
    if (!Number.isSafeInteger(item.id))
      throw new Error("Missing GitHub event ID");
    const key = createHash("sha256")
      .update(JSON.stringify([kind, item.id, ...revision]))
      .digest("hex");
    events.push({
      key,
      summary: summary.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").slice(0, 180),
    });
  }
  for (const check of await pages(
    `/commits/${head}/check-runs`,
    "check_runs",
  )) {
    if (
      check.status === "completed" &&
      ["failure", "timed_out", "action_required", "startup_failure"].includes(
        String(check.conclusion),
      )
    ) {
      add(
        "check",
        check,
        [head, check.conclusion, check.completed_at],
        `CI: ${text(check.name)} (${check.conclusion})`,
      );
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
      // A human review may use the same login as the publishing connection.
      add(
        kind,
        item,
        [item.updated_at, item.state, body],
        `${kind}${kind === "Inline" ? ` ${text(item.path)}` : ""}: ${body || "Changes requested"}`,
      );
    }
  }
  return result;
}
