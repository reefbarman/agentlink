import type { FeedbackRecord } from "./feedbackStore.js";

export interface FeedbackPayload {
  id: string;
  tool: string;
  category: "bug" | "improvement" | "feature_request" | "uncategorized";
  /** The start of the feedback and its impact. */
  summary: string;
  /** The feedback and its context in full, when the summary leaves some out. */
  detail?: string;
  suggestion?: string;
  /** AgentLink version the report was made with. */
  version?: string;
}

// What Assistant accepts; older ones reject anything longer.
const MAX_SUMMARY_CHARS = 500;
const MAX_DETAIL_CHARS = 4_000;
const MAX_SUGGESTION_CHARS = 2_000;
/** Room the context gets in the detail, so long feedback cannot push it out. */
const MAX_CONTEXT_CHARS = 1_500;
const SHORTENED = "… (shortened)";
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][\w.+-]{1,60})?$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOOL_NAME = /^[a-zA-Z0-9_.-]{1,64}$/;
// Control and invisible characters, except line breaks and tabs.
const INVISIBLE = /[^\t\n\r\P{Cc}]|[\p{Cf}\p{Cs}]/gu;

/**
 * Credentials with a shape of their own. Reports are told not to hold any;
 * this catches one pasted along with a command or its output. Nothing else is
 * filtered: paths, names and commands are often what a fix depends on, and
 * whoever works on a report keeps them out of public text.
 */
const CREDENTIALS: readonly (readonly [pattern: RegExp, to: string])[] = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    "[removed]",
  ],
  [
    /(?<![A-Za-z0-9])(?:sk-[\w-]{20,}|[sr]k_(?:live|test)_\w{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{20,}|xox[abeoprs]-[\w-]{10,}|npm_[A-Za-z0-9]{30,}|pypi-[\w-]{30,}|hf_[A-Za-z0-9]{30,}|lin_api_\w{20,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[\w-]{30,}|eyJ[\w-]{10,2000}\.[\w-]{10,2000}\.[\w-]*)/g,
    "[removed]",
  ],
  [/(\bbearer\s+)[\w.~+/=-]{16,}/gi, "$1[removed]"],
  // https://user:password@host
  [/(\/\/[^\s/:@]*:)[^\s/@]+@/g, "$1[removed]@"],
];

function clean(value: unknown): string {
  if (typeof value !== "string") return "";
  let text = value.replace(INVISIBLE, "");
  // Before anything is cut, so that no part of one is left.
  for (const [pattern, to] of CREDENTIALS) text = text.replace(pattern, to);
  return text.trim();
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ");
}

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text
    .slice(0, limit - SHORTENED.length)
    // Do not split a surrogate pair.
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd()}${SHORTENED}`;
}

/**
 * What leaves this machine for a report: its own words, without raw tool
 * input and output, and without where it came from. Never serialize or
 * forward the local record.
 */
export function feedbackPayload(
  record: FeedbackRecord,
): FeedbackPayload | undefined {
  if (!record || typeof record !== "object") return undefined;
  const { id, category, tool_name, extension_version: version } = record;
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    !UUID_V4.test(id) ||
    (category !== undefined &&
      category !== "bug" &&
      category !== "improvement" &&
      category !== "feature_request") ||
    // A shortened field could end in part of a credential.
    record.content_status !== "complete"
  ) {
    return undefined;
  }

  const feedback = clean(record.feedback);
  const impact = clean(record.observed_impact);
  const short = [feedback, impact].filter(Boolean).join("\n");
  if (!short) return undefined;
  const summary = clip(
    [feedback, impact].filter(Boolean).map(oneLine).join("\n"),
    MAX_SUMMARY_CHARS,
  );
  const more = (
    [
      ["Suspected cause (unverified)", record.suspected_cause],
      ["Workaround", record.workaround],
      ["Seen", record.observed_recurrence],
      ["Check after a fix", record.improvement_signal],
    ] as const
  ).flatMap(([label, value]) => {
    const text = clean(value);
    return text ? [`${label}: ${text}`] : [];
  });
  let detail: string | undefined;
  if (more.length > 0 || summary !== short) {
    const context = clip(
      [...(impact ? [`Impact: ${impact}`] : []), ...more].join("\n"),
      MAX_CONTEXT_CHARS,
    );
    detail = [clip(feedback, MAX_DETAIL_CHARS - context.length - 2), context]
      .filter(Boolean)
      .join("\n\n");
  }
  const suggestion = clip(clean(record.suggested_change), MAX_SUGGESTION_CHARS);
  return {
    id,
    tool:
      typeof tool_name === "string" &&
      TOOL_NAME.test(tool_name) &&
      clean(tool_name) === tool_name
        ? tool_name
        : "agentlink",
    category: category ?? "uncategorized",
    summary,
    ...(detail ? { detail } : {}),
    ...(suggestion ? { suggestion } : {}),
    ...(typeof version === "string" && VERSION.test(version)
      ? { version }
      : {}),
  };
}
