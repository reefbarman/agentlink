/**
 * The hidden last line of each comment the Assistant posts. It shows whether
 * a comment was already posted, and keeps the PR watcher from reading the
 * Assistant's own words as feedback, whichever account it posts as.
 */
export const PULL_COMMENT_KEY_PATTERN = /^[0-9a-f-]{36}$/u;
const MARKED = /<!-- agentlink-assistant [0-9a-f-]{36} -->\s*$/u;

export function pullCommentMarker(key: string): string {
  return `<!-- agentlink-assistant ${key} -->`;
}

export function isAssistantComment(body: string): boolean {
  return MARKED.test(body);
}
