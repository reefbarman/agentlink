import { parseGitHubRepository } from "./githubApi.js";
import type { GitHubConnection } from "./githubConnections.js";
import { quiet } from "./pullReplies.js";
import { describeAnswer, describeFinding } from "./taskReview.js";
import type { PublishPermission } from "./taskRepositories.js";
import { evidenceFor, type TaskRun } from "./taskStore.js";

/**
 * When a task may be published, and what its draft pull request says.
 * Publishing needs the repository's standing permission, its connection,
 * and evidence for the exact head commit: the implementation, passing
 * validation (when the repository has commands) and a review.
 */

/** GitHub's own limit is 256. */
const MAX_TITLE_LENGTH = 200;

const MAX_BODY_LENGTH = 55_000;
/** Commits named in the description. */
const MAX_LISTED_COMMITS = 50;

export interface PublishProblem {
  readonly code: string;
  readonly detail?: string;
}

export function publishProblem(input: {
  readonly task: TaskRun;
  readonly validationCommands: readonly string[];
  readonly permission: PublishPermission | undefined;
  readonly connection: GitHubConnection | undefined;
  readonly publisherConfigured: boolean;
  /** The owner asked to publish without a review. */
  readonly allowUnreviewed: boolean;
  /** Publishing on its own after the task became ready. */
  readonly automatic: boolean;
}): PublishProblem | undefined {
  const { task } = input;
  if (!input.publisherConfigured) {
    return {
      code: "publisher_not_configured",
      detail: "The server has no publisher, so it cannot push to GitHub.",
    };
  }
  if (!parseGitHubRepository(task.repository)) {
    return { code: "repository_not_github" };
  }
  if (!input.permission) {
    return {
      code: "publish_permission_missing",
      detail:
        "Grant this repository permission to publish (with a GitHub connection) first.",
    };
  }
  if (!input.connection) return { code: "connection_not_found" };
  if (
    task.connectionId &&
    task.connectionId !== input.permission.connectionId
  ) {
    return {
      code: "connection_changed",
      detail:
        "The repository now publishes with another GitHub connection than this task's commits credit. Start the task again, or grant its original connection.",
    };
  }
  const head = task.headCommit;
  const evidence = evidenceFor(task, head);
  if (!head || !evidence.implementation) {
    return { code: "implementation_not_current" };
  }
  if (input.validationCommands.length > 0) {
    const validation = evidence.validation;
    const ran = validation?.commands.map((result) => result.command) ?? [];
    const current =
      validation?.passed === true &&
      ran.length === input.validationCommands.length &&
      ran.every(
        (command, index) => command === input.validationCommands[index],
      );
    if (!current) {
      return {
        code: "validation_not_passed",
        detail:
          "The repository's validation commands have not passed on this commit.",
      };
    }
  }
  if (!evidence.review) {
    if (input.allowUnreviewed && !input.automatic) return undefined;
    return {
      code: "review_missing",
      detail: "No review of this commit; publish it without one explicitly.",
    };
  }
  if (input.automatic && evidence.review.verdict !== "approve") {
    return {
      code: "review_open_findings",
      detail: "The review still has blocking findings: publish it yourself.",
    };
  }
  return undefined;
}

/**
 * The first commit names the change; later ones are fixes to it. `messages`
 * are the task's commit messages, oldest first.
 */
export function pullRequestTitle(
  task: TaskRun,
  messages: readonly string[],
): string {
  const title =
    messages.map(firstLine).find(Boolean) ?? `AgentLink task ${task.id}`;
  return title.length > MAX_TITLE_LENGTH
    ? `${title.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`
    : title;
}

function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map((entry) => entry.trim())
      .find(Boolean) ?? ""
  );
}

/**
 * The change in its commits' words, then the evidence for the exact head.
 * Not the objective (instructions to a model) or the chat's last message,
 * which can be about something other than this commit.
 */
export function pullRequestBody(
  task: TaskRun,
  messages: readonly string[],
): string {
  const head = task.headCommit ?? "";
  const evidence = evidenceFor(task, head);
  const lines: string[] = [];
  const description = commitDescription(messages[0] ?? "");
  if (description) lines.push(quiet(description), "");
  if (messages.length > 1) {
    lines.push("### Commits", "");
    for (const message of messages.slice(0, MAX_LISTED_COMMITS)) {
      lines.push(`- ${quiet(firstLine(message)) || "(no message)"}`);
    }
    if (messages.length > MAX_LISTED_COMMITS) {
      lines.push(`- and ${messages.length - MAX_LISTED_COMMITS} more`);
    }
    lines.push("");
  }
  lines.push("### Checks", "");
  const validation = evidence.validation;
  if (!validation) {
    lines.push("No validation commands are set for this repository.");
  } else {
    for (const result of validation.commands) {
      const status = result.timedOut
        ? "timed out"
        : result.exitCode === 0
          ? "passed"
          : `failed (exit ${result.exitCode ?? "signal"})`;
      lines.push(
        `- \`${result.command.replace(/`/gu, "'")}\`: ${status} (${formatDuration(result.durationMs)})`,
      );
    }
  }
  lines.push("", "### Review", "");
  const review = evidence.review;
  const answers = task.suggestionAnswers ?? [];
  if (!review) {
    lines.push("Not reviewed: published without a review by the owner.");
  } else {
    lines.push(
      `${review.verdict === "approve" ? "Approved" : "Changes requested"} by \`${review.model}\`${task.fixRounds ? ` after ${task.fixRounds} fix round${task.fixRounds === 1 ? "" : "s"}` : ""}.`,
    );
    // Answered ones are below, when the answer changed nothing.
    const open = review.findings.filter(
      (finding) =>
        finding.severity === "blocking" ||
        !answers.some((answer) => answer.review === review.sessionId),
    );
    if (open.length > 0) {
      lines.push(
        "",
        "Not acted on, for you to judge:",
        "",
        ...open.map(describeFinding),
      );
    }
  }
  if (answers.length > 0) {
    lines.push(
      "",
      "The implementer's answers to the reviewer's suggestions:",
      "",
      ...answers.map((answer) => quiet(describeAnswer(answer))),
    );
  }
  lines.push(
    "",
    "---",
    `Opened by AgentLink Assistant for task \`${task.id}\` at \`${head.slice(0, 12)}\`. The checks above ran on that exact commit.`,
  );
  const body = lines.join("\n");
  return body.length > MAX_BODY_LENGTH
    ? `${body.slice(0, MAX_BODY_LENGTH)}\n\n(Shortened.)`
    : body;
}

/**
 * A commit message without its subject and credits. GitHub shows every line
 * end in a pull request, so lines wrapped for a terminal are joined again.
 */
function commitDescription(message: string): string {
  const joined: string[] = [];
  let fenced = false;
  let open = false;
  for (const line of message.trim().split("\n").slice(1)) {
    if (/^(?:co-authored-by|signed-off-by):/iu.test(line)) continue;
    const text = line.trimEnd();
    const fence = /^\s*(?:```|~~~)/u.test(text);
    // Headings, lists, quotes, tables and indented code start their own line.
    const starts = /^(?:\s{4}|\t|\s*(?:[>#|]|(?:[-*+]|\d+[.)])\s))/u.test(text);
    if (open && text && !fence && !fenced && !starts) {
      joined.push(`${joined.pop()!} ${text.trim()}`);
      continue;
    }
    joined.push(text);
    if (fence) fenced = !fenced;
    open =
      text !== "" && !fence && !fenced && !/^(?:\s{4}|\t|\s*[#|])/u.test(text);
  }
  return joined.join("\n").trim();
}

function formatDuration(ms: number): string {
  return ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} s`;
}
