import { createHash } from "node:crypto";

/**
 * Whether a pull request still says what the Assistant wrote. The
 * description ends with a hidden line holding a digest of the title and the
 * description it was published with. Text that no longer matches, or has no
 * such line, may be someone's own words and is left alone.
 */

export interface PullText {
  readonly title: string;
  readonly body: string;
}

const MARKER = /\n\n<!-- agentlink-text ([0-9a-f]{64}) ([0-9a-f]{64}) -->\s*$/u;

/** GitHub's editor saves CRLF line ends, and trims titles. */
function digest(text: string): string {
  return createHash("sha256")
    .update(text.replace(/\r\n?/gu, "\n").trim())
    .digest("hex");
}

function marked(body: string, title: string): string {
  return `${body}\n\n<!-- agentlink-text ${title} ${digest(body)} -->`;
}

/** The description to publish, able to show later that nobody edited it. */
export function markedPullBody(text: PullText): string {
  return marked(text.body, digest(text.title));
}

/**
 * What may replace the current text. An edited description keeps both; an
 * edited title keeps only the title, now and in later updates.
 */
export function pullTextUpdate(
  current: PullText,
  next: PullText,
): { readonly title?: string; readonly body: string } | undefined {
  const body = current.body.replace(/\r\n?/gu, "\n");
  const match = MARKER.exec(body);
  if (!match || digest(body.slice(0, match.index)) !== match[2]) {
    return undefined;
  }
  const title = match[1]!;
  return digest(current.title) === title
    ? { title: next.title, body: markedPullBody(next) }
    : { body: marked(next.body, title) };
}
