import * as fs from "fs";
import * as path from "path";

/** Newest condense debug dumps kept per project; older ones are deleted. */
export const MAX_CONDENSE_DEBUG_DUMPS = 20;

/** Longest tool input or result written verbatim into a debug transcript. */
export const MAX_DEBUG_TRANSCRIPT_TOOL_CHARS = 4_000;

const TRUNCATED_TAIL_CHARS = 1_000;

/**
 * Shorten long text for debug transcripts, keeping the start and end so the
 * shape of the output stays visible.
 */
export function truncateDebugText(
  text: string,
  maxChars: number = MAX_DEBUG_TRANSCRIPT_TOOL_CHARS,
): string {
  if (text.length <= maxChars) {
    return text;
  }
  const tailChars = Math.min(TRUNCATED_TAIL_CHARS, Math.floor(maxChars / 4));
  const headChars = maxChars - tailChars;
  const omitted = text.length - headChars - tailChars;
  return (
    text.slice(0, headChars) +
    `\n… [${omitted.toLocaleString()} characters omitted] …\n` +
    text.slice(text.length - tailChars)
  );
}

/**
 * Delete all but the newest `keep` dump directories directly under `root`.
 * Only directories are considered; failures are reported, not thrown.
 */
export function pruneCondenseDebugDumps(
  root: string,
  keep: number = MAX_CONDENSE_DEBUG_DUMPS,
): { removed: string[]; errors: string[] } {
  const removed: string[] = [];
  const errors: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    return { removed, errors: [String(err)] };
  }

  const dumps: Array<{ name: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    try {
      const { mtimeMs } = fs.statSync(path.join(root, entry.name));
      dumps.push({ name: entry.name, mtimeMs });
    } catch (err) {
      errors.push(String(err));
    }
  }

  dumps.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const dump of dumps.slice(Math.max(0, keep))) {
    try {
      fs.rmSync(path.join(root, dump.name), { recursive: true, force: true });
      removed.push(dump.name);
    } catch (err) {
      errors.push(String(err));
    }
  }
  return { removed, errors };
}
