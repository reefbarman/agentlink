import { randomUUID } from "node:crypto";

import { MAX_AUTOMATIC_FOLLOW_UPS, type FollowUpStop } from "./pullFollowUp.js";
import type { TaskRun } from "./taskStore.js";

/**
 * What the Assistant says on a backlog task's pull request when an automatic
 * follow-up ends. Replies are stored with the outcome and posted afterwards.
 */

/** Waiting to be posted; kept on the task until it is. */
export interface PullReply {
  /** In the comment's hidden marker, so it is never posted twice. */
  readonly key: string;
  readonly at: number;
  /** Where it belongs. A later pull request of the task does not get it. */
  readonly pull: number;
  readonly connectionId: string;
  readonly commit: string;
  /** The inline review comment to answer; a plain comment when absent. */
  readonly thread?: number;
  readonly body: string;
}

/** How an automatic follow-up ended, for whoever is reading GitHub. */
export type FollowUpResult = "fixed" | "no_change" | "blocked" | FollowUpStop;

const NEEDS_OWNER =
  "It needs the owner now: a message in the task's chat carries on from here.";

function headline(result: FollowUpResult, commit: string): string {
  switch (result) {
    case "fixed":
      return `I pushed a follow-up in ${commit}. The repository's checks passed on it and another model approved it.`;
    case "no_change":
      return "I looked into this and made no change.";
    case "attempt_limit":
      return `I have used all ${MAX_AUTOMATIC_FOLLOW_UPS} automatic follow-ups on this pull request, so I have stopped. ${NEEDS_OWNER}`;
    case "branch_moved":
      return `This pull request or its branch changed outside my task, so I have stopped rather than push over it. ${NEEDS_OWNER}`;
    case "clone_changed":
      return `My copy of this work is missing or changed, so I have stopped. ${NEEDS_OWNER}`;
    case "runner_failed":
      return `The environment I work in kept failing, so I have stopped and pushed nothing for this follow-up. ${NEEDS_OWNER}`;
    case "blocked":
      // The reason can name things on the server: the Inbox has it.
      return `I could not finish this follow-up and pushed nothing for it. ${NEEDS_OWNER}`;
  }
}

/**
 * What is certainly code on GitHub, where an `@` is not a mention: a closed
 * fence on its own lines, or a span between single, unescaped backticks.
 */
const CODE = /(^```[^\n`]*\n[\s\S]*?^```[ \t]*$|(?<![\\`])`[^`\n]+`(?!`))/gmu;

/**
 * A model's words on GitHub: nobody is notified and no other bot is called
 * by an `@name` in them, and nothing hides in an HTML comment.
 */
export function quiet(text: string): string {
  const quieted = text
    .split(CODE)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(/@(?=[A-Za-z0-9])/gu, "@\u200b"),
    )
    .join("")
    .replace(/<!--/gu, "&lt;!--");
  // The summary may have been shortened inside a code block.
  return (quieted.match(/```/gu)?.length ?? 0) % 2 === 1
    ? `${quieted}\n\`\`\``
    : quieted;
}

/**
 * The replies for one ended follow-up. One review thread is answered there;
 * anything else gets one comment, and each thread a pointer to it.
 */
export function pullReplies(
  task: TaskRun,
  result: FollowUpResult,
  at: number,
): PullReply[] {
  const { pullRequest, connectionId, publishedCommit: commit } = task;
  if (!pullRequest || !connectionId || !commit) return [];
  const { running, threads = [], elsewhere } = task.automaticFollowUp ?? {};
  const answered = running ? threads : [];
  const explained = result === "fixed" || result === "no_change";
  const body = [
    headline(result, commit),
    ...(explained && task.summary ? [quiet(task.summary.trim())] : []),
  ].join("\n\n");
  const reply = (text: string, thread?: number): PullReply => ({
    key: randomUUID(),
    at,
    pull: pullRequest.number,
    connectionId,
    commit,
    ...(thread === undefined ? {} : { thread }),
    body: text,
  });
  if (answered.length === 1 && !elsewhere) return [reply(body, answered[0])];
  const pointer =
    result === "fixed"
      ? `I looked at this in the follow-up pushed as ${commit}. My comment on this pull request says what changed and why.`
      : "I looked at this. My comment on this pull request says how it ended.";
  return [reply(body), ...answered.map((thread) => reply(pointer, thread))];
}
