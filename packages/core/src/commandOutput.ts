/**
 * VS Code's command output filter, shared so standalone hosts return the same
 * `output_grep` / `output_head` / `output_tail` / `output_offset` results.
 * Order: redact, grep, offset, then head or tail. Without an explicit filter
 * the last 200 lines are kept. Output is bounded to 64 KiB.
 */

const DEFAULT_OUTPUT_LINES = 200;
const MAX_FILTERED_OUTPUT_BYTES = 64 * 1024;

const encoder = new TextEncoder();
const byteLength = (value: string): number => encoder.encode(value).length;

export interface CommandOutputFilterOptions {
  output_head?: number;
  output_tail?: number;
  output_offset?: number;
  output_grep?: string;
  output_grep_context?: number;
}

/**
 * JSON Schema properties for VS Code's output filters, as `execute_command`
 * and `get_terminal_output` advertise them.
 */
export const COMMAND_OUTPUT_FILTER_SCHEMA_PROPERTIES = Object.freeze({
  output_head: {
    type: "integer",
    minimum: 0,
    description:
      "Return only the first N lines of output. Overrides the default 200-line tail cap.",
  },
  output_tail: {
    type: "integer",
    minimum: 0,
    description:
      "Return only the last N lines of output. Overrides the default 200-line tail cap.",
  },
  output_offset: {
    type: "integer",
    minimum: 0,
    description:
      'Skip first N lines/entries before applying head/tail, equivalent to "| tail -n +N | head -N". Defaults to 0.',
  },
  output_grep: {
    type: "string",
    description:
      "Filter output to lines matching this regex pattern (case-insensitive). Applied before head/tail. Use this instead of piping through grep.",
  },
  output_grep_context: {
    type: "integer",
    minimum: 0,
    description:
      "Number of context lines around each grep match (like grep -C). Only used with output_grep.",
  },
} as const);

/** The output filter fields of a tool input, ignoring anything invalid. */
export function parseCommandOutputFilter(
  value: unknown,
): CommandOutputFilterOptions | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const input = value as Record<string, unknown>;
  const count = (field: unknown) =>
    typeof field === "number" && Number.isFinite(field) && field >= 0
      ? Math.floor(field)
      : undefined;
  const filter: CommandOutputFilterOptions = {};
  for (const key of [
    "output_head",
    "output_tail",
    "output_offset",
    "output_grep_context",
  ] as const) {
    const parsed = count(input[key]);
    if (parsed !== undefined) filter[key] = parsed;
  }
  if (typeof input.output_grep === "string") {
    filter.output_grep = input.output_grep;
  }
  return Object.keys(filter).length > 0 ? filter : undefined;
}

export interface CommandOutputFilterResult {
  filtered: string;
  totalLines: number;
  linesShown: number;
  truncated: boolean;
}

/**
 * Filter command output by grep pattern and/or head/tail line limits.
 * Order: grep first → then head/tail on the filtered result.
 * If no explicit filter is given, defaults to last DEFAULT_OUTPUT_LINES lines.
 */
export function filterCommandOutput(
  fullOutput: string,
  options: CommandOutputFilterOptions,
): CommandOutputFilterResult {
  const redactedOutput = redactCommandOutput(fullOutput);
  // Strip trailing newline before splitting to avoid off-by-one
  const trimmed = redactedOutput.endsWith("\n")
    ? redactedOutput.slice(0, -1)
    : redactedOutput;
  const allLines = trimmed.length === 0 ? [] : trimmed.split("\n");
  const totalLines = allLines.length;

  const hasExplicitFilter =
    options.output_head !== undefined ||
    options.output_tail !== undefined ||
    options.output_offset !== undefined ||
    options.output_grep !== undefined;

  let lines = allLines;

  // Step 1: grep filter
  if (options.output_grep !== undefined) {
    const context = options.output_grep_context ?? 0;
    lines = grepLines(lines, options.output_grep, context);
  }

  // Step 2: offset (skip first N lines/matches)
  if (options.output_offset !== undefined && options.output_offset > 0) {
    lines = lines.slice(options.output_offset);
  }

  // Step 3: head/tail (head wins if both specified)
  if (options.output_head !== undefined) {
    lines = lines.slice(0, options.output_head);
  } else if (options.output_tail !== undefined) {
    lines = options.output_tail === 0 ? [] : lines.slice(-options.output_tail);
  } else if (!hasExplicitFilter && totalLines > DEFAULT_OUTPUT_LINES) {
    // Default cap: last N lines when no explicit filter
    lines = lines.slice(-DEFAULT_OUTPUT_LINES);
  }

  const trailingNewline = redactedOutput.endsWith("\n") ? "\n" : "";
  const byteBounded = boundOutputBytes(
    lines,
    options,
    MAX_FILTERED_OUTPUT_BYTES - byteLength(trailingNewline),
  );

  // Preserve trailing newline if the original output had one
  const retainedTrailingNewline =
    byteBounded.lines.length > 0 ? trailingNewline : "";
  return {
    filtered: byteBounded.lines.join("\n") + retainedTrailingNewline,
    totalLines,
    linesShown: byteBounded.lines.length,
    truncated: byteBounded.truncated,
  };
}

function boundOutputBytes(
  lines: string[],
  options: CommandOutputFilterOptions,
  maxBytes: number,
): { lines: string[]; truncated: boolean } {
  const keepTail =
    options.output_head === undefined &&
    (options.output_tail !== undefined ||
      (options.output_grep === undefined &&
        options.output_offset === undefined));
  const selected = keepTail ? [...lines].reverse() : lines;
  const bounded: string[] = [];
  let bytes = 0;

  for (const line of selected) {
    const separatorBytes = bounded.length > 0 ? 1 : 0;
    const lineBytes = byteLength(line);
    if (bytes + separatorBytes + lineBytes <= maxBytes) {
      bounded.push(line);
      bytes += separatorBytes + lineBytes;
      continue;
    }

    if (bounded.length === 0) {
      bounded.push(
        keepTail
          ? truncateUtf8Tail(line, maxBytes)
          : truncateUtf8(line, maxBytes),
      );
    }
    return {
      lines: keepTail ? bounded.reverse() : bounded,
      truncated: true,
    };
  }

  return { lines: keepTail ? bounded.reverse() : bounded, truncated: false };
}

function truncateUtf8(value: string, maxBytes: number): string {
  let result = "";
  let bytes = 0;
  for (const codePoint of value) {
    const codePointBytes = byteLength(codePoint);
    if (bytes + codePointBytes > maxBytes) break;
    result += codePoint;
    bytes += codePointBytes;
  }
  return result;
}

function truncateUtf8Tail(value: string, maxBytes: number): string {
  let result = "";
  let bytes = 0;
  for (const codePoint of [...value].reverse()) {
    const codePointBytes = byteLength(codePoint);
    if (bytes + codePointBytes > maxBytes) break;
    result = codePoint + result;
    bytes += codePointBytes;
  }
  return result;
}

/**
 * Filter lines matching a regex pattern, with optional context lines (like grep -C).
 */
function grepLines(
  lines: string[],
  pattern: string,
  context: number,
): string[] {
  // The filter is always case-insensitive. Accept ripgrep/PCRE-style `(?i)`
  // at the start as a redundant flag so callers can reuse familiar patterns.
  const normalizedPattern = pattern.startsWith("(?i)")
    ? pattern.slice("(?i)".length)
    : pattern;
  if (normalizedPattern.length === 0) {
    return [];
  }

  let regex: RegExp;
  try {
    regex = new RegExp(normalizedPattern, "i");
  } catch {
    // If the pattern is invalid regex, treat the normalized input as literal text.
    regex = new RegExp(escapeRegex(normalizedPattern), "i");
  }

  // Collect matching line indices, expanding with context ranges
  const matchIndices = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (regex.test(lines[i]!)) {
      for (
        let j = Math.max(0, i - context);
        j <= Math.min(lines.length - 1, i + context);
        j++
      ) {
        matchIndices.add(j);
      }
    }
  }

  const sorted = Array.from(matchIndices).sort((a, b) => a - b);

  // No context → no separators needed
  if (context === 0) {
    return sorted.map((i) => lines[i]!);
  }

  // Insert "--" separators between non-contiguous groups
  const result: string[] = [];
  for (let k = 0; k < sorted.length; k++) {
    if (k > 0 && sorted[k] !== sorted[k - 1]! + 1) {
      result.push("--");
    }
    result.push(lines[sorted[k]!]!);
  }
  return result;
}

/** Redact `*_TOKEN=` style assignments and Kubernetes Secret data. */
export function redactCommandOutput(output: string): string {
  return redactKubernetesSecretData(output).replace(
    /^((?:export[ \t]+)?(?:[A-Z_][A-Z0-9_]*_)?(?:TOKEN|SECRET|API_KEY|PASSWORD)=)([^\r\n]+)/gim,
    (_match, prefix: string, value: string) =>
      prefix + (value === "''" || value === '""' ? value : "[REDACTED]"),
  );
}

function redactKubernetesSecretData(output: string): string {
  if (/^\s*[{[]/.test(output)) {
    try {
      const parsed: unknown = JSON.parse(output);
      let redacted = false;
      const redactObject = (value: unknown): void => {
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) {
          value.forEach(redactObject);
          return;
        }
        const object = value as Record<string, unknown>;
        if (object.kind === "Secret") {
          for (const field of ["data", "stringData"]) {
            const data = object[field];
            if (data && typeof data === "object" && !Array.isArray(data)) {
              for (const key of Object.keys(data)) {
                (data as Record<string, unknown>)[key] = "[REDACTED]";
                redacted = true;
              }
            }
          }
        }
        if (object.items) redactObject(object.items);
      };
      redactObject(parsed);
      if (redacted) {
        const trailingNewlines = output.match(/(?:\r?\n)+$/)?.[0] ?? "";
        return (
          JSON.stringify(parsed, null, output.includes("\n") ? 2 : 0) +
          trailingNewlines
        );
      }
    } catch {
      // Ordinary terminal output need not be valid JSON.
    }
  }
  // Go-template errors print the entire object after the useful error detail.
  // A failed Secret template may include .data even when the command requested
  // metadata only. Do not try to parse arbitrary shell output as a Secret.
  if (/kind:Secret\b/i.test(output) && /raw data was:/i.test(output)) {
    const disclosure =
      /(?:raw data was:|object given to template engine was:)/i.exec(output);
    if (disclosure) {
      output = `${output.slice(0, disclosure.index)}[Kubernetes Secret object redacted]`;
    }
  }
  return output
    .split(/(---\s*\n)/)
    .map((document) => {
      if (!/^\s*kind:\s*Secret\s*(?:#.*)?$/im.test(document)) {
        return document;
      }

      const lines = document.split("\n");
      let inData = false;
      let dataIndent = -1;
      return lines
        .map((line) => {
          const indentation = line.length - line.trimStart().length;
          if (/^\s*(?:data|stringData):\s*(?:#.*)?$/.test(line)) {
            inData = true;
            dataIndent = indentation;
            return line;
          }
          if (inData && line.trim() && indentation <= dataIndent) {
            inData = false;
          }
          if (inData && /^\s*[^:#][^:]*:\s*\S/.test(line)) {
            return line.replace(/(:\s*)\S.*$/, "$1[REDACTED]");
          }
          return line;
        })
        .join("\n");
    })
    .join("");
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
