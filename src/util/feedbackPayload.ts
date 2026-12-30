import { isSafeCandidateText } from "../shared/memoryCandidates.js";
import type { FeedbackRecord } from "./feedbackStore.js";

export interface FeedbackPayload {
  id: string;
  tool: string;
  category: "bug" | "improvement" | "feature_request" | "uncategorized";
  summary: string;
  /** What happened, with private-looking parts replaced by `[removed]`. */
  detail?: string;
  /** The suggested change, filtered the same way. */
  suggestion?: string;
  /** AgentLink version the report was made with. */
  version?: string;
}

const MAX_SUMMARY_CHARS = 500;
const MAX_DETAIL_CHARS = 4_000;
const MAX_SUGGESTION_CHARS = 2_000;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][\w.+-]{1,60})?$/;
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

// Named values too short or ordinary for the labels above.
const SHORT_SECRET_LABEL =
  /\b(?:pin|pwd|pass(?:code|phrase))['"]?\s*(?:[=:]|\bis\b)|(?:^|\s)--?(?:pin|pwd|pass(?:code|phrase)?|auth|user(?:name)?)[=\s]/i;
// `-a value`, `-pValue` and `--name Value1` can carry a credential.
const OPTION_VALUE =
  /(?:^|\s)(?:-[a-z]{1,3}\s+[^\s-]|-[a-z][\w-]{3,}|--[a-z][\w-]*\s+(?!\p{Ll}+(?:[\s.,;:!?)]|$))[^\s-])/iu;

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
      SHORT_SECRET_LABEL.test(text) ||
      OPTION_VALUE.test(text) ||
      looksPrivate(text, metadata)
    ) {
      break;
    }
    lines.push(text);
  }
  // Joining prose can expose markers or identifiers that straddle a line break.
  const prose = lines.join(" ");
  return PRIVATE_VALUE_LABEL.test(prose) ||
    SHORT_SECRET_LABEL.test(prose) ||
    OPTION_VALUE.test(prose) ||
    looksPrivate(prose, metadata)
    ? ""
    : prose;
}

const REMOVED = "[removed]";
// Raw output, markup or a key block starts here: nothing after it is prose.
const DUMP =
  /-----\s*(?:BEGIN|END)\b|```|~~~|<\/?[a-z!?]|["']\s*:\s*["'[{\d]|^\$\s|^(?:tool\s+(?:params|parameters|results?)|raw\s+(?:output|input|results?)|stack\s*trace|stderr|stdout|request body|response body)\b/i;
// What comes before a quoted value: `name=` or a command option.
const VALUE_PREFIX = /(?:=|(?:^|\s)--?[a-z][\w-]*\s)$/i;
// A quoted name with spaces and a path separator goes as a whole.
const QUOTED_PATH =
  /"[^"]{1,400}"|`[^`]{1,400}`|“[^”]{1,400}”|(?<![\p{L}\p{N}])'[^']{1,400}'(?![\p{L}\p{N}])/gu;
// A folder on this machine, whose name may go on after a space. It can follow
// an option name, as in `--output=/Users/...`.
const LOCAL_PATH =
  /(?:^|[=:,("'`])(?:\/(?=[^/\s])|~[\w.-]*[\\/]|\\|[a-z]:[\\/]|file:)/i;
const OPENING = "`\"'“‘([{";
const CLOSING = "`\"'”’)]}.,;:!?";
const MAX_WORD_CHARS = 200;
const NUMBERS = /^v?[+-]?\d+(?:[.,/:x+-]+\d+){0,2}[%+]?$/i;
const RELEASE = /^v?\d+\.\d+(?:\.\d+)?(?:[-+][\w.+-]{1,60})?$/i;
// `name=true`, or alternative options such as `--no-commit/-n`.
const FLAG =
  /^(?:[\w-]{1,64}[=:](?:true|false|null|undefined)|--?[a-z][\w-]*(?:\/--?[a-z][\w-]*)+)$/i;
// `-a value` and `--user value1` can carry a credential; `-pValue` can too.
const OPTION = /^(?:-[a-z]{1,3}|--[a-z][\w-]*)$/i;
const JOINED_OPTION = /^-[a-z][\w-]{3,}$/i;
const PLAIN = /^[\p{L}\p{M}\p{N}_$+#*?!&|^'’"“”,;:().…–—-]+$/u;

/** Whether a word, without its surrounding punctuation, may be sent. */
function safeWord(word: string, metadata: readonly string[]): boolean {
  if (!word) return true;
  if (word.length > 80 || looksPrivate(word, metadata)) return false;
  if (NUMBERS.test(word) || RELEASE.test(word) || FLAG.test(word)) return true;
  if (JOINED_OPTION.test(word)) return false;
  return (
    PLAIN.test(word) &&
    // A dotted name can be a host or a file; a colon can join a key and value.
    (!/[.:](?=[\p{L}\p{N}_$-])/u.test(word) || /^(?:e\.g|i\.e)$/i.test(word))
  );
}

/** A word between its surrounding punctuation. */
function trimWord(token: string) {
  let start = 0;
  let end = token.length;
  while (start < end && OPENING.includes(token[start]!)) start++;
  while (end > start && CLOSING.includes(token[end - 1]!)) end--;
  return {
    open: token.slice(0, start),
    core: token.slice(start, end),
    close: token.slice(end),
  };
}

/**
 * Prose with each private-looking word taken out, rather than the whole
 * text: real reports nearly always name a file or a command. Anything that
 * may carry on past a word (a labelled secret, a dump, an identifier with
 * spaces) ends the text there instead.
 */
function redactedProse(
  value: unknown,
  metadata: readonly string[],
  limit: number,
): string | undefined {
  if (
    typeof value !== "string" ||
    value.length > MAX_SOURCE_CHARS ||
    value.trimEnd().endsWith("…(truncated)") ||
    UNSAFE_CHARACTERS.test(value)
  ) {
    return undefined;
  }
  const words: string[] = [];
  const remove = () => {
    if (words.at(-1) !== REMOVED) words.push(REMOVED);
  };
  let size = 0;
  text: for (const line of value.split(/\r\n|[\r\n\u2028\u2029]/u)) {
    if (/^(?: {4}|\t)/.test(line)) {
      remove();
      break;
    }
    const prose = normalized(line).replace(
      QUOTED_PATH,
      (span: string, at: number, whole: string) =>
        span.includes(" ") &&
        (/[\\/]/.test(span) ||
          VALUE_PREFIX.test(whole.slice(Math.max(0, at - 80), at)))
          ? `${span[0]}/${span.at(-1)}`
          : span,
    );
    for (const sentence of prose.split(/(?<=[.!?;])\s+/u)) {
      if (
        DUMP.test(sentence) ||
        PRIVATE_VALUE_LABEL.test(sentence) ||
        SHORT_SECRET_LABEL.test(sentence) ||
        !isSafeCandidateText(sentence) ||
        referencesMetadata(sentence, metadata)
      ) {
        remove();
        break text;
      }
      let path = false;
      let option = "";
      for (const token of sentence.split(" ")) {
        if (!token) continue;
        const { open, core, close } = trimWord(token);
        const argument =
          option !== "" &&
          core !== "" &&
          !OPTION.test(core) &&
          (!option.startsWith("--") || !/^\p{Ll}+$/u.test(core));
        option = close === "" && OPTION.test(core) ? core : "";
        if (token.length > MAX_WORD_CHARS) {
          remove();
        } else if (path || LOCAL_PATH.test(core)) {
          remove();
          // Without closing punctuation the name may continue.
          path = close === "";
        } else if (!argument && safeWord(core, metadata)) {
          words.push(`${open}${core}${close}`.replace(/[`[\]{}]/gu, ""));
        } else {
          remove();
          // A quoted value with no end in sight.
          path = argument && open !== "" && close === "";
        }
        size += token.length + 1;
      }
      if (size > limit * 2) break text;
    }
  }
  const text = words.filter(Boolean).join(" ");
  // Joining lines can expose an identifier that straddled a break.
  if (
    PRIVATE_VALUE_LABEL.test(text) ||
    looksPrivate(text, metadata) ||
    !/\p{L}/u.test(text.replaceAll(REMOVED, ""))
  ) {
    return undefined;
  }
  return text
    .slice(0, limit)
    .replace(/[\uD800-\uDBFF]$/u, "")
    .trimEnd();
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
  if (!summary) return undefined;
  const detail = truncated?.includes("feedback")
    ? undefined
    : redactedProse(record.feedback, metadata, MAX_DETAIL_CHARS);
  const suggestion = truncated?.includes("suggested_change")
    ? undefined
    : redactedProse(record.suggested_change, metadata, MAX_SUGGESTION_CHARS);
  const version = record.extension_version;
  return {
    id,
    tool,
    category: category ?? "uncategorized",
    summary,
    // Already whole in the summary: nothing to add.
    ...(detail && !summary.startsWith(detail) ? { detail } : {}),
    ...(suggestion ? { suggestion } : {}),
    ...(typeof version === "string" && VERSION.test(version)
      ? { version }
      : {}),
  };
}
