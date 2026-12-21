import { isSafeCandidateText } from "../shared/memoryCandidates";
import type { FeedbackRecord } from "./feedbackStore";

export interface FeedbackPayload {
  id: string;
  tool: string;
  category: "bug" | "improvement" | "feature_request" | "uncategorized";
  summary: string;
}

const MAX_SUMMARY_CHARS = 500;
// Also bound work on legacy or runtime-malformed records. Never redact a shortened input.
const MAX_SOURCE_CHARS = 128 * 1024;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;
const TOOL_NAME = /^[a-zA-Z0-9_.-]{1,64}$/;
const LOCATION_LIKE_TOOL =
  /^(?:\.|\d+(?:\.\d+){3}$)|\.(?:com|net|org|io|dev|app|local|internal|test|example|invalid|localhost|jsonc?|ya?ml|toml|env|txt|pem|key|log|md|tsx?|jsx?|py|sh|ps1)$/i;
const KNOWN_TOKEN =
  /(?<![a-z0-9])(?:gh[pousr]_|github_pat_|sk-|(?:sk|rk)_(?:live|test)_|xox[aboprs]-|glpat-|npm_|pypi-|hf_|lin_api_)[a-z0-9_-]+|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,}|(?<![a-z0-9_-])eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/i;
const OPAQUE_VALUE = /[a-z0-9_-]{24,}/gi;
const PRIVATE_VALUE_LABEL =
  /\b(?:authorization|basic auth|set-cookie|cookie|session[-_ ]?id|project[-_ ]?id|workspace(?:[-_ ]?(?:name|id|path|root))?|connection string|tool[-_ ]?(?:params|parameters|result(?:[-_ ]?summary)?))\s*(?:[=:]|\bis\b)|\bbearer(?:[=:]|\s+\S)|(?:password|passwd|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|secret|credential|token)[\w.-]{0,64}['"]?\s*(?:[=:]|\bis\b)|(?:^|\s)--?(?:password|passwd|api[-_]?key|secret|credential|token)\b/i;
// An ambiguous path can have spaces. Do not attempt to keep pieces of the line.
const LOCATION_OR_MARKUP =
  /[\\/@%<>`[\]{}=]|&(?:#|[a-z]+;)|\.(?=[\p{L}\p{N}_-])|[a-z]:\S|\b(?:data|file|javascript|mailto|magnet|ssh|tel|urn|vscode)\s*:/iu;
const BLOCK_OR_DUMP =
  /-----\s*(?:BEGIN|END)\b|~~~|:$|^(?:\$\s|(?:[\w-]+|"[^"]+"|'[^']+')\s*:|(?:tool\s+(?:params|parameters|results?)|raw\s+(?:output|input|results?)|stack\s*trace|stderr|stdout|config(?:uration)?|request body|response body)\b)/i;
// Unicode format controls and lone surrogates are unsafe too. Allow line breaks and tabs.
const UNSAFE_CHARACTERS = /[^\t\n\r\P{Cc}]|[\p{Cf}\p{Cs}]/u;

function normalized(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function referencesMetadata(
  text: string,
  metadata: readonly string[],
): boolean {
  const comparable = text.toLowerCase();
  return metadata.some((value) => comparable.includes(value));
}

function looksPrivate(text: string, metadata: readonly string[]): boolean {
  return (
    referencesMetadata(text, metadata) ||
    UUID.test(text) ||
    KNOWN_TOKEN.test(text) ||
    [...text.matchAll(OPAQUE_VALUE)].some(
      ([value]) =>
        /^[a-f0-9]+$/i.test(value) ||
        (/\d/.test(value) && /[a-z]/i.test(value)),
    ) ||
    !isSafeCandidateText(text)
  );
}

function plainProse(value: unknown, metadata: readonly string[]): string {
  if (
    typeof value !== "string" ||
    value.length > MAX_SOURCE_CHARS ||
    value.trimEnd().endsWith("…(truncated)") ||
    UNSAFE_CHARACTERS.test(value)
  ) {
    return "";
  }

  const lines: string[] = [];
  for (const line of value.split(/\r\n|[\r\n\u2028\u2029]/u)) {
    const text = normalized(line);
    if (!text) continue;
    if (
      /^(?: {4}|\t)/.test(line) ||
      LOCATION_OR_MARKUP.test(text) ||
      BLOCK_OR_DUMP.test(text) ||
      PRIVATE_VALUE_LABEL.test(text) ||
      looksPrivate(text, metadata)
    ) {
      break;
    }
    lines.push(text);
  }
  // Joining prose can expose markers or identifiers that straddle a line break.
  const prose = lines.join(" ");
  return PRIVATE_VALUE_LABEL.test(prose) || looksPrivate(prose, metadata)
    ? ""
    : prose;
}

/** Build an outbound-only projection. Never serialize or forward the local record. */
export function feedbackPayload(
  record: FeedbackRecord,
): FeedbackPayload | undefined {
  if (!record || typeof record !== "object") return undefined;
  const { id, category, tool_name } = record;
  if (
    typeof id !== "string" ||
    id.length !== 36 ||
    !UUID_V4.test(id) ||
    (category !== undefined &&
      category !== "bug" &&
      category !== "improvement" &&
      category !== "feature_request") ||
    record.content_status === "invalid_capture" ||
    record.content_status === "unsupported_capture"
  ) {
    return undefined;
  }

  const localIdentifiers = [record.workspace, record.session_id];
  if (
    localIdentifiers.some(
      (value) => typeof value === "string" && value.length > MAX_SOURCE_CHARS,
    )
  ) {
    return undefined;
  }
  const metadata = localIdentifiers
    .filter((value): value is string => typeof value === "string")
    .flatMap((value) => [
      value,
      value.split(/[\\/]/).filter(Boolean).at(-1) ?? "",
    ])
    .map((value) => normalized(value).toLowerCase())
    .filter(Boolean);
  const truncated = record.content_capture?.truncated_fields;
  if (
    (record.content_status === "preview" || truncated !== undefined) &&
    !Array.isArray(truncated)
  ) {
    return undefined;
  }
  const feedback = truncated?.includes("feedback")
    ? ""
    : plainProse(record.feedback, metadata);
  const impact = truncated?.includes("observed_impact")
    ? ""
    : plainProse(record.observed_impact, metadata);

  if (!feedback && !impact) return undefined;
  const combined = [feedback, impact].filter(Boolean).join("\n");
  const comparable = normalized(combined);
  let summary = (
    PRIVATE_VALUE_LABEL.test(comparable) || looksPrivate(comparable, metadata)
      ? feedback
      : combined
  ).slice(0, MAX_SUMMARY_CHARS);
  // JS measures UTF-16 code units. Do not split a surrogate pair at the limit.
  summary = summary.replace(/[\uD800-\uDBFF]$/u, "").trimEnd();
  const tool =
    typeof tool_name === "string" &&
    TOOL_NAME.test(tool_name) &&
    !LOCATION_LIKE_TOOL.test(tool_name) &&
    !looksPrivate(tool_name, metadata)
      ? tool_name
      : "agentlink";
  return summary
    ? { id, tool, category: category ?? "uncategorized", summary }
    : undefined;
}
