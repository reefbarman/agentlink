import type { CoreModelBackend } from "@agentlink/core";

import { isHighConfidenceSecretKey } from "../../../src/shared/structuredSecretRedaction.js";

/**
 * What a runner's tools were asked to do, for its log: when a runner freezes
 * or dies, this is how to tell what it was working on. Written before the
 * tool runs, with secrets removed and long text cut.
 */

const REDACTED = "[REDACTED]";
const MAX_VALUE_LENGTH = 300;
const MAX_LINE_LENGTH = 2_000;
/** Longer text is cut before it is searched for secrets, to keep that cheap. */
const MAX_SEARCHED_LENGTH = 4_000;
const MAX_DEPTH = 6;
const MAX_ITEMS = 20;

/** File contents: their size says enough, and they can hold anything. */
const CONTENT_KEYS = new Set(["content", "diff"]);
/** Maps whose values are often credentials, whatever they are called. */
const VALUE_MAP_KEYS = new Set(["env", "environment", "headers"]);

const SECRET_NAME =
  "(?:password|passwd|passphrase|secret|token|credentials?|api[_-]?key|access[_-]?key|private[_-]?key)";
const VALUE = "(?:\"[^\"]*\"?|'[^']*'?|[^\\s\"'&;,]+)";

const SECRETS: ReadonlyArray<readonly [pattern: RegExp, replacement: string]> =
  [
    [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
      REDACTED,
    ],
    // Well-known token shapes, and JWTs.
    [
      /\b(?:sk-[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|glpat-[\w-]{20,}|xox[abposr]-[\w-]{10,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*)/gu,
      REDACTED,
    ],
    [/(\bauthorization["']?\s*[:=]\s*["']?)[^"'\r\n]+/giu, `$1${REDACTED}`],
    [/(\bbearer\s+)[\w.~+/=-]{8,}/giu, `$1${REDACTED}`],
    [/(\b(?:set-)?cookie["']?\s*[:=]\s*["']?)[^"'\r\n]+/giu, `$1${REDACTED}`],
    // curl's -u name:password, --user, -b and --cookie
    [
      new RegExp(
        `((?:^|\\s)(?:-[A-Za-z]*[ub]|--(?:proxy-)?user|--cookie)(?:\\s+|=)?)(?=\\S*[:=])${VALUE}`,
        "gu",
      ),
      `$1${REDACTED}`,
    ],
    // https://user:password@host
    [/(\/\/[^\s/:@]*:)[^\s/@]+@/gu, `$1${REDACTED}@`],
    // name=value, "name": "value"
    [
      new RegExp(`(\\b[\\w-]*${SECRET_NAME}["']?\\s*[=:]\\s*)${VALUE}`, "giu"),
      `$1${REDACTED}`,
    ],
    // --password value
    [
      new RegExp(`(--?[\\w-]*${SECRET_NAME}\\s+)${VALUE}`, "giu"),
      `$1${REDACTED}`,
    ],
    // SOME_KEY=value, as environment variables are named.
    [
      new RegExp(`(\\b[A-Z][A-Z0-9_]*_(?:KEY|PAT|PASS|AUTH)=)${VALUE}`, "gu"),
      `$1${REDACTED}`,
    ],
  ];

/** `text` without the credentials it can be seen to hold. */
export function redactSecrets(text: string): string {
  let redacted = text;
  for (const [pattern, replacement] of SECRETS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted;
}

function redactValue(value: unknown, key: string, depth: number): unknown {
  if (value === null || typeof value === "number") return value;
  if (typeof value === "boolean") return value;
  if (isHighConfidenceSecretKey(key)) return REDACTED;
  if (typeof value === "string") {
    if (CONTENT_KEYS.has(key)) return `[${value.length} characters]`;
    const text = redactSecrets(value.slice(0, MAX_SEARCHED_LENGTH));
    return text.length > MAX_VALUE_LENGTH || value.length > MAX_SEARCHED_LENGTH
      ? `${text.slice(0, MAX_VALUE_LENGTH)}… [${value.length} characters]`
      : text;
  }
  if (typeof value !== "object" || depth >= MAX_DEPTH) return "[…]";
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ITEMS)
      .map((item) => redactValue(item, key, depth + 1));
    return value.length > MAX_ITEMS
      ? [...items, `[${value.length} items]`]
      : items;
  }
  const hideValues = VALUE_MAP_KEYS.has(key.toLowerCase());
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      hideValues ? REDACTED : redactValue(item, name, depth + 1),
    ]),
  );
}

/** One line of JSON describing a tool call's input. */
export function describeToolInput(input: unknown): string {
  const line = JSON.stringify(redactValue(input, "", 0)) ?? "";
  return line.length > MAX_LINE_LENGTH
    ? `${line.slice(0, MAX_LINE_LENGTH)}…`
    : line;
}

/**
 * The same backend, logging every tool call a model asks for as it arrives.
 * Taken from the model's reply, so background agents' calls are logged too.
 */
export function withToolInputLog(
  backend: CoreModelBackend,
  log: (line: string) => void,
): CoreModelBackend {
  return {
    ...backend,
    async *stream(request, context) {
      for await (const event of backend.stream(request, context)) {
        if (event.type === "tool_done") {
          log(
            `Tool ${event.toolName} (${event.toolCallId}): ${describeToolInput(event.input)}`,
          );
        }
        yield event;
      }
    },
  };
}
