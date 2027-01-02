import {
  MAX_AUTOMATIC_FOLLOW_UPS,
  retriesFollowUp,
  type FollowUpStop,
} from "./pullFollowUp.js";
import { needsOwner } from "./improvementTriage.js";
import { isActiveRun, type JobDefinition, type JobRun } from "./jobStore.js";
import type { SessionAlert } from "./sessionWatch.js";
import {
  AUTOMATIC_WORK_PAUSED,
  downloadRetryAt,
  evidenceFor,
  type TaskRun,
} from "./taskStore.js";

import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { syncDirectory, writeFileAtomic } from "./atomicFile.js";
import type { FeedbackReport } from "./feedbackIntake.js";

/**
 * The owner's inbox: things the Assistant did or needs while nobody was
 * watching (finished, failed or blocked job runs and coding tasks, runs,
 * tasks or chats waiting for an approval, and chats that replied). Kept in
 * `<dataRoot>/inbox/inbox.json`,
 * replaced atomically.
 * The inbox is the record of these events; notifications are best effort.
 */

/** Entries kept; the oldest read ones go first. */
export const MAX_INBOX_ENTRIES = 500;
const MAX_FEEDBACK_RECEIPTS = 10_000;
const MAX_FEEDBACK_ENTRIES = 100;
const MAX_TITLE_LENGTH = 200;
const MAX_BODY_LENGTH = 500;
const MORE_ACTIVITY = " More on the pull request.";

export type InboxEntryKind =
  | "run_completed"
  | "run_failed"
  | "run_blocked"
  | "needs_approval"
  /** A task's draft pull request was opened or updated. */
  | "task_pr_activity"
  | "task_published"
  /** A task is ready with its evidence but was not published. */
  | "task_ready"
  | "task_blocked"
  | "task_failed"
  /** A chat or task has been working a long time (the runaway guard). */
  | "session_long_running"
  /** A chat or task looks stuck: repeating itself, or gone quiet. */
  | "session_stuck"
  /** A backup failed, or none has succeeded for over a day. */
  | "backup_failed"
  | "session_capacity"
  /** The server started from a restored backup. */
  | "restored"
  /** A chat's turn was stopped (for an upgrade); asking again continues. */
  | "chat_interrupted"
  /** A chat finished its reply and is waiting for the owner. */
  | "chat_replied"
  /** Audit checkpoints are not reaching the witness, or the log no longer matches them. */
  | "audit_checkpoint"
  /** An MCP server's tools changed, so they ask again. */
  | "mcp_changed"
  /** A watch found a change that matters. */
  | "watch_changed"
  /** A briefing arrived. */
  | "briefing"
  /** A job's run used far more than usual, or watches told you a lot today. */
  | "job_noisy"
  /** A native client submitted feedback. Inbox only, never sent as push. */
  | "feedback_received";

export interface InboxEntry {
  readonly id: string;
  readonly kind: InboxEntryKind;
  readonly capacityLevel?: "warning" | "blocked";
  readonly capacitySource?: "chat" | "disk";
  readonly createdAt: number;
  readonly title: string;
  /** A short summary or reason. */
  readonly body?: string;
  readonly projectId: string;
  /** The chat it is about, if any. */
  readonly sessionId?: string;
  readonly jobId?: string;
  readonly runId?: string;
  /** The coding task it is about. */
  readonly taskId?: string;
  readonly read: boolean;
}

export type NewInboxEntry = Omit<InboxEntry, "id" | "createdAt" | "read">;

export interface InboxStore {
  /** Newest first. */
  list(): readonly InboxEntry[];
  unreadCount(): number;
  /**
   * Add an entry, unless an unread one of the same kind for the same run
   * or task is already there. Resolves to the entry added, if any.
   */
  add(entry: NewInboxEntry, now: number): Promise<InboxEntry | undefined>;
  /** Record once by submission ID, even if the visible entry was evicted. */
  addFeedback(report: FeedbackReport, now: number): Promise<boolean>;
  pullClosed(taskId: string, number: number, commit: string): boolean;
  pullOutcome(
    taskId: string,
    number: number,
    commit: string,
  ): "merged" | "closed" | undefined;
  recordPull(
    task: TaskRun,
    activity: import("./pullActivity.js").PullActivity,
    now: number,
    /** New events to also keep for an automatic follow-up. */
    followUp?: (event: import("./pullActivity.js").PullEvent) => boolean,
  ): Promise<boolean>;
  /** Events recorded for an automatic follow-up, acted on or not. */
  pullFollowUps(taskId: string, number: number): readonly string[];
  /** Mark entries read: these IDs, or every entry. Resolves to how many. */
  markRead(ids: readonly string[] | "all"): Promise<number>;
  /** Mark a run's unread entries of one kind read (it moved on). */
  markRunRead(runId: string, kind: InboxEntryKind): Promise<number>;
  /** Mark a task's unread entries read (it is working again). */
  markTaskRead(taskId: string): Promise<number>;
  /** Mark a chat's unread entries read (the owner opened it). */
  markSessionRead(about: {
    readonly projectId: string;
    readonly sessionId: string;
  }): Promise<number>;
  /**
   * Delete the entries about a deleted chat or task, read or not, from the
   * file. Resolves to how many.
   */
  remove(about: {
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly taskId?: string;
  }): Promise<number>;
  flush(): Promise<void>;
}

interface StoredInbox {
  readonly schemaVersion: 1;
  readonly entries: InboxEntry[];
  /** Receipts outlive the bounded display list. No report contents are kept here. */
  readonly feedbackIds?: readonly string[];
  readonly pulls?: Record<
    string,
    {
      number: number;
      closedAt?: string;
      merged?: boolean;
      keys: string[];
      /** The keys recorded while automatic follow-ups were allowed. */
      followUps?: string[];
    }
  >;
}

const FEEDBACK_TITLES = {
  bug: "Bug report",
  improvement: "Improvement",
  feature_request: "Feature request",
  uncategorized: "Feedback",
} as const;

/** The finished run to compare `run` with, from the job's newest-first runs. */
export function previousRun(
  run: JobRun,
  job: Pick<JobDefinition, "watch">,
  history: readonly JobRun[],
): JobRun | undefined {
  return history.find(
    (other) =>
      other.runId !== run.runId &&
      !isActiveRun(other) &&
      // A skipped watch never checked the page or retried the judgement.
      (!job.watch || other.status !== "skipped"),
  );
}

/**
 * The inbox entry a run's new record calls for, if any. Runs that are
 * queued, running, skipped or cancelled by the owner raise none.
 */
export function inboxEntryForRun(
  run: JobRun,
  job: Pick<JobDefinition, "name"> &
    Partial<Pick<JobDefinition, "watch" | "briefing">>,
  /** The job's run before this one, for a watch that keeps failing. */
  previous?: JobRun,
): NewInboxEntry | undefined {
  const base = {
    projectId: run.projectId,
    jobId: run.jobId,
    runId: run.runId,
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
  };
  const body = (text: string | undefined) =>
    text ? { body: truncate(text, MAX_BODY_LENGTH) } : {};
  if (job.briefing && run.status === "completed") {
    const unsourced = run.briefing?.unsourced ?? 0;
    return {
      ...base,
      kind: "briefing",
      title:
        unsourced > 0
          ? `${job.name} (${unsourced} ${unsourced === 1 ? "item" : "items"} without a source)`
          : job.name,
      ...body(run.summary),
    };
  }
  if (job.watch) {
    // A watch tells you about relevant changes only, and about a page it
    // cannot read once, not every check.
    if (run.status === "completed") {
      return run.watch?.notified
        ? {
            ...base,
            kind: "watch_changed",
            title: `${job.name}: changed`,
            ...body(run.summary),
          }
        : undefined;
    }
    // Judging kept failing: hand the change over, whatever was said before.
    if (run.watch?.abandoned) {
      return {
        ...base,
        kind: "run_failed",
        title: `${job.name}: could not judge a change`,
        ...body(
          joinLines(
            "The page changed, but the model kept failing to judge it, so please look yourself. The watch is checking for new changes again.",
            run.summary,
          ),
        ),
      };
    }
    // A failed judgement is retried. Alert again only when the failure
    // changes or another outcome breaks the streak.
    if (
      (run.status === "failed" ||
        run.status === "blocked_auth" ||
        run.status === "blocked_quota") &&
      run.watch?.outcome === "changed" &&
      previous?.watch?.outcome === "changed" &&
      previous.status === run.status &&
      previous.error === run.error
    ) {
      return undefined;
    }
    if (
      run.status === "failed" &&
      run.watch?.outcome === "fetch_failed" &&
      previous?.watch?.outcome === "fetch_failed" &&
      previous.error === run.error
    ) {
      return undefined;
    }
  }
  switch (run.status) {
    case "completed":
      return {
        ...base,
        kind: "run_completed",
        title: `${job.name} finished`,
        ...body(run.summary),
      };
    case "awaiting_approval":
      return {
        ...base,
        kind: "needs_approval",
        title: `${job.name} needs your approval`,
        body: "The run is paused until you allow or deny its request.",
      };
    case "blocked_auth":
      return {
        ...base,
        kind: "run_blocked",
        title: `${job.name} could not run`,
        body: withDetail(
          "The model provider's sign-in is missing or has expired.",
          run.errorDetail,
        ),
      };
    case "blocked_quota":
      return {
        ...base,
        kind: "run_blocked",
        title: `${job.name} could not run`,
        body: withDetail(
          "The model provider refused the run (usage or rate limits).",
          run.errorDetail,
        ),
      };
    case "failed":
      return {
        ...base,
        kind: "run_failed",
        title: `${job.name} failed`,
        // What went wrong when known; the bare error code otherwise.
        ...body(run.errorDetail ?? run.error),
      };
    case "interrupted":
      return {
        ...base,
        kind: "run_failed",
        title: `${job.name} was interrupted`,
        body: "The server restarted during the run. Its chat keeps what it did.",
      };
    case "cancelled":
      // The owner stopping a run needs no reminder; an approval nobody
      // answered does.
      return run.error === "approval_expired"
        ? {
            ...base,
            kind: "run_failed",
            title: `${job.name} was cancelled`,
            body: "Nobody answered its approval in time.",
          }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * The inbox entry a task's record calls for, if any: published, ready but
 * not published, blocked, failed, or waiting for an approval. Working,
 * queued and owner-cancelled tasks raise none.
 */
export function inboxEntryForTask(task: TaskRun): NewInboxEntry | undefined {
  const stopped = task.automaticFollowUp?.stopped;
  if (stopped) return inboxEntryForFollowUpStop(task, stopped);
  // Another automatic attempt follows: nothing for the owner yet.
  if (retriesFollowUp(task) || downloadRetryAt(task) !== undefined) {
    return undefined;
  }
  const name = taskName(task.objective);
  const base = {
    projectId: task.projectId,
    taskId: task.id,
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
  };
  const evidence = taskEvidenceLine(task);
  switch (task.state) {
    case "published":
      // The attempt never ran: the pull request is as it was.
      if (
        task.error === "follow_up_not_allowed" ||
        task.error === "follow_up_pull_closed"
      ) {
        return undefined;
      }
      if (task.error === "follow_up_no_change") {
        return {
          ...base,
          kind: "task_blocked",
          title: `Automatic follow-up made no change: ${name}`,
          body: joinLines(
            task.pullRequest
              ? `PR #${task.pullRequest.number} is unchanged. Open the task chat to decide what to do.`
              : undefined,
            task.summary,
          ),
        };
      }
      return {
        ...base,
        kind: "task_published",
        title: `Draft PR ready: ${name}`,
        body: joinLines(
          task.pullRequest
            ? `#${task.pullRequest.number} ${task.pullRequest.url}`
            : undefined,
          evidence,
        ),
      };
    case "ready":
      return {
        ...base,
        kind: "task_ready",
        title: `Task ready: ${name}`,
        body: joinLines(notPublishedReason(task), evidence),
      };
    case "awaiting_approval":
      return {
        ...base,
        kind: "needs_approval",
        title: `Task needs your approval: ${name}`,
        body: "The task is paused until you allow or deny its request.",
      };
    case "blocked_review":
      return {
        ...base,
        kind: "task_blocked",
        title: `Task not reviewed: ${name}`,
        body: joinLines(
          "No reviewer on another provider could review it. Resume it once one is available, or publish it without a review.",
          task.errorDetail,
        ),
      };
    case "blocked_auth":
      return {
        ...base,
        kind: "task_blocked",
        title: `Task blocked: ${name}`,
        body: withDetail(
          "The model provider's sign-in is missing or has expired.",
          task.errorDetail,
        ),
      };
    case "blocked_quota":
      return {
        ...base,
        kind: "task_blocked",
        title: `Task blocked: ${name}`,
        body: withDetail(
          "The model provider refused it (usage or rate limits).",
          task.errorDetail,
        ),
      };
    case "failed":
      return {
        ...base,
        kind: "task_failed",
        title: `Task failed: ${name}`,
        body: joinLines(task.errorDetail ?? task.error, evidence),
      };
    case "interrupted":
      // The owner did this, and it carries on when they end the pause.
      if (task.error === AUTOMATIC_WORK_PAUSED) return undefined;
      return {
        ...base,
        kind: "task_failed",
        title: `Task interrupted: ${name}`,
        body: "The server restarted while it worked. Resume it to continue in the same chat and clone.",
      };
    case "cancelled":
      if (task.error === "triage_no_change" && task.triage?.update) {
        return {
          ...base,
          kind: "task_blocked",
          title: `Dependency update reviewed: #${task.triage.update.number}`,
          body: joinLines(
            task.triage.review?.summary,
            "The whole review is a comment on the pull request. Merging it is up to you.",
          ),
        };
      }
      if (task.error === "triage_no_change") {
        const { cleanup, finding, idea, verdict } = task.triage ?? {};
        if (verdict && needsOwner(verdict)) {
          return {
            ...base,
            kind: "task_blocked",
            title: `Needs your decision: ${name}`,
            body: joinLines(
              verdict.question,
              verdict.reason,
              ...(verdict.options ?? []).map(
                (option, index) =>
                  `${index + 1}. ${option}${index === 0 ? " (recommended)" : ""}`,
              ),
              "Answer in Tasks → Improvement backlog, or in the Feedback section of the VS Code sidebar if it forwards feedback here.",
            ),
          };
        }
        if (cleanup) {
          return {
            ...base,
            kind: "task_blocked",
            title: `Clean-up changed nothing: ${name}`,
            body: joinLines(
              verdict?.reason,
              "Each finding has its own decision in Tasks → Improvement backlog.",
            ),
          };
        }
        if (verdict?.decision === "hold") {
          return {
            ...base,
            kind: "task_blocked",
            title: `Finding held for related work: ${name}`,
            body: joinLines(
              verdict.reason,
              "It is done along with other work on the same files, or once its area has enough for a clean-up.",
            ),
          };
        }
        return {
          ...base,
          kind: "task_blocked",
          title: idea
            ? `Idea not built: ${name}`
            : `${finding ? "Finding" : "Feedback"} needs no change: ${name}`,
          body: joinLines(
            verdict?.reason,
            `To have it ${idea ? "built" : finding ? "done" : "fixed"} anyway, say so in the task chat.`,
          ),
        };
      }
      return task.error === "approval_expired"
        ? {
            ...base,
            kind: "task_failed",
            title: `Task cancelled: ${name}`,
            body: "Nobody answered its approval in time.",
          }
        : undefined;
    default:
      return undefined;
  }
}

/** Automatic follow-ups stopped: the owner decides what happens next. */
function inboxEntryForFollowUpStop(
  task: TaskRun,
  reason: FollowUpStop,
): NewInboxEntry {
  const number = task.pullRequest?.number;
  return {
    projectId: task.projectId,
    taskId: task.id,
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    kind: "task_blocked",
    title: `PR #${number} needs you: ${taskName(task.objective)}`,
    body: joinLines(
      {
        attempt_limit: `${MAX_AUTOMATIC_FOLLOW_UPS} automatic follow-ups did not settle it, so they have stopped.`,
        branch_moved:
          "The pull request or its branch changed outside this task, so automatic follow-ups have stopped. Nothing was pushed over it.",
        clone_changed:
          "The task's chat or clone is missing or changed, so automatic follow-ups have stopped.",
        runner_failed:
          "The container the task's chats run in kept failing, so automatic follow-ups have stopped.",
      }[reason],
      "Write in the task chat to continue; that also allows new attempts.",
      task.state === "published" ? undefined : (task.errorDetail ?? task.error),
    ),
  };
}

/**
 * The inbox entry for a runaway-guard alert. Only a notice: the work goes
 * on until the owner stops it. `name` is the chat's or task's name.
 */
export function inboxEntryForSessionAlert(
  alert: SessionAlert,
  name: string | undefined,
): NewInboxEntry {
  const label = name ? `"${truncate(name, 80)}"` : "A chat";
  const base = {
    projectId: alert.projectId,
    sessionId: alert.sessionId,
  };
  const hours = Math.max(1, Math.floor(alert.elapsedMs / 3_600_000));
  const running = `It has been working for ${hours === 1 ? "an hour" : `${hours} hours`}.`;
  switch (alert.kind) {
    case "long_running":
      return {
        ...base,
        kind: "session_long_running",
        title: `${label} is still working`,
        body: `${running} It keeps going until it finishes or you stop it.`,
      };
    case "repeating":
      return {
        ...base,
        kind: "session_stuck",
        title: `${label} may be stuck`,
        body: `It has run ${alert.toolName ?? "the same tool"} with the same input ${alert.repeats ?? "many"} times in a row. Stop it, or let it keep going.`,
      };
    case "quiet":
      return {
        ...base,
        kind: "session_stuck",
        title: `${label} may be stuck`,
        body: "It has shown no new output or results for a while. Stop it, or let it keep going.",
      };
  }
}

/** The objective's first line, short enough for a title. */
function taskName(objective: string): string {
  const line =
    objective
      .split("\n")
      .map((entry) => entry.trim())
      .find(Boolean) ?? "Coding task";
  return truncate(line, 80);
}

/** Commit, validation and review for the task's head commit. */
function taskEvidenceLine(task: TaskRun): string | undefined {
  const head = task.headCommit;
  if (!head) return undefined;
  const { validation, review } = evidenceFor(task, head);
  const parts = [`Commit ${head.slice(0, 7)}`];
  if (validation) {
    const passed = validation.commands.filter(
      (command) => command.exitCode === 0 && !command.timedOut,
    ).length;
    parts.push(
      validation.passed
        ? `validation passed (${passed}/${validation.commands.length})`
        : `validation failed (${passed}/${validation.commands.length} passed)`,
    );
  }
  if (review) {
    const blocking = review.findings.filter(
      (finding) => finding.severity === "blocking",
    ).length;
    parts.push(
      review.verdict === "approve"
        ? `approved by ${review.model}`
        : `${blocking} open finding${blocking === 1 ? "" : "s"} from ${review.model}`,
    );
  } else if (task.state !== "failed") {
    parts.push("not reviewed");
  }
  return `${parts.join(", ")}.`;
}

/** Why a ready task is waiting for the owner instead of published. */
function notPublishedReason(task: TaskRun): string {
  if (task.error === "finding_out_of_scope") {
    return withDetail(
      "This code review change is not published by itself. Publish it from Tasks if you want it.",
      task.errorDetail,
    );
  }
  if (task.error) {
    return withDetail(`Publishing failed (${task.error}).`, task.errorDetail);
  }
  if (task.openFindings) {
    return "The review still has blocking findings: publish it yourself if they can wait.";
  }
  return "Not published: give the repository a GitHub connection to publish it, or publish it from Tasks.";
}

function joinLines(...lines: (string | undefined)[]): string | undefined {
  const text = lines.filter(Boolean).join("\n");
  return text || undefined;
}

export async function openInboxStore(options: {
  readonly directory: string;
  /** Entries kept (tests); `MAX_INBOX_ENTRIES` by default. */
  readonly maxEntries?: number;
}): Promise<InboxStore> {
  const maxEntries = options.maxEntries ?? MAX_INBOX_ENTRIES;
  const file = path.join(options.directory, "inbox.json");
  const stored = await readInbox(file);
  /** Oldest first. */
  let entries = stored.entries;
  const feedbackIds = new Set(stored.feedbackIds);

  let writes: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = writes.then(operation);
    writes = next.catch(() => undefined);
    return next;
  };
  let directoryReady = false;
  let pulls = stored.pulls ?? {};
  const persist = async (
    nextEntries: InboxEntry[],
    feedbackId?: string,
    nextPulls = pulls,
  ) => {
    if (!directoryReady) {
      await fs.mkdir(options.directory, { recursive: true, mode: 0o700 });
      // Persist the directory itself as well as the file inside it.
      await syncDirectory(path.dirname(options.directory));
      directoryReady = true;
    }
    const ids = [...feedbackIds];
    if (feedbackId !== undefined) ids.push(feedbackId);
    const expired = ids.splice(
      0,
      Math.max(0, ids.length - MAX_FEEDBACK_RECEIPTS),
    );
    const content: StoredInbox = {
      schemaVersion: 1,
      entries: nextEntries,
      ...(Object.keys(nextPulls).length ? { pulls: nextPulls } : {}),
      ...(ids.length > 0 ? { feedbackIds: ids } : {}),
    };
    await writeFileAtomic(file, `${JSON.stringify(content)}\n`);
    // Only visible/acknowledged after the entry and its receipt reach disk.
    entries = nextEntries;
    pulls = nextPulls;
    if (feedbackId !== undefined) feedbackIds.add(feedbackId);
    for (const id of expired) feedbackIds.delete(id);
  };

  const prune = (next: InboxEntry[]) => {
    while (next.length > maxEntries) {
      const drop = next.findIndex((entry) => entry.read);
      next.splice(drop < 0 ? 0 : drop, 1);
    }
    return next;
  };

  const markWhere = (matches: (entry: InboxEntry) => boolean) =>
    serialize(async () => {
      let changed = 0;
      const next = entries.map((entry) => {
        if (entry.read || !matches(entry)) return entry;
        changed += 1;
        return { ...entry, read: true };
      });
      if (changed > 0) await persist(next);
      return changed;
    });

  return {
    list: () => [...entries].reverse(),
    unreadCount: () => entries.filter((entry) => !entry.read).length,
    add(input, now) {
      return serialize(async () => {
        const next = [...entries];
        if (input.kind === "session_capacity") {
          const previous = next.findIndex(
            (entry) =>
              !entry.read &&
              entry.kind === input.kind &&
              entry.capacitySource === input.capacitySource &&
              entry.projectId === input.projectId,
          );
          if (previous >= 0) {
            const entry = next[previous]!;
            if (entry.capacityLevel === input.capacityLevel) return undefined;
            next[previous] = { ...entry, read: true };
          }
        }
        if (
          (input.runId || input.taskId) &&
          next.some(
            (entry) =>
              !entry.read &&
              entry.kind === input.kind &&
              (input.runId
                ? entry.runId === input.runId
                : entry.taskId === input.taskId),
          )
        ) {
          return undefined;
        }
        // One unread runaway or "needs you" notice per chat and kind.
        if (
          isPerChatKind(input) &&
          next.some(
            (entry) =>
              !entry.read &&
              entry.kind === input.kind &&
              entry.projectId === input.projectId &&
              entry.sessionId === input.sessionId,
          )
        ) {
          return undefined;
        }
        const entry: InboxEntry = {
          ...input,
          title: truncate(input.title, MAX_TITLE_LENGTH),
          ...(input.body
            ? { body: truncate(input.body, MAX_BODY_LENGTH) }
            : {}),
          id: randomUUID(),
          createdAt: now,
          read: false,
        };
        next.push(entry);
        await persist(prune(next));
        return entry;
      });
    },
    addFeedback(report, now) {
      return serialize(async () => {
        const id = report.id.toLowerCase();
        if (feedbackIds.has(id)) return false;
        const entry: InboxEntry = {
          id: randomUUID(),
          kind: "feedback_received",
          projectId: "",
          title: `${FEEDBACK_TITLES[report.category]}: ${report.tool}`,
          body: report.summary,
          createdAt: now,
          read: false,
        };
        // A submit-only credential must never displace unread work or approvals.
        const next = [...entries];
        const feedback = next.filter(
          (item) => item.kind === "feedback_received",
        );
        if (
          feedback.length >= MAX_FEEDBACK_ENTRIES ||
          next.length >= maxEntries
        ) {
          const drop =
            feedback.find((item) => item.read) ??
            feedback[0] ??
            next.find((item) => item.read);
          if (!drop) throw new Error("Inbox full of unread work");
          next.splice(next.indexOf(drop), 1);
        }
        await persist([...next, entry], id);
        return true;
      });
    },
    pullClosed(id, number, commit) {
      return pulls[id]?.number === number && pulls[id].closedAt === commit;
    },
    pullOutcome(id, number, commit) {
      const receipt = pulls[id];
      if (
        receipt?.number !== number ||
        receipt.closedAt !== commit ||
        typeof receipt.merged !== "boolean"
      )
        return undefined;
      return receipt.merged ? "merged" : "closed";
    },
    pullFollowUps(id, number) {
      return pulls[id]?.number === number ? (pulls[id].followUps ?? []) : [];
    },
    recordPull(task, activity, now, followUp) {
      return serialize(async () => {
        const number = task.pullRequest!.number;
        const prior = pulls[task.id];
        const seen = new Set(prior?.number === number ? prior.keys : []);
        const fresh = activity.events.filter(({ key }) => !seen.has(key));
        const closed = activity.state === "closed";
        if (!fresh.length && !closed) return false;
        for (const event of fresh) seen.add(event.key);
        const followUps = [
          ...(prior?.number === number ? (prior.followUps ?? []) : []),
          ...(followUp ? fresh.filter(followUp).map(({ key }) => key) : []),
        ].slice(-5000);
        const receipts = {
          ...pulls,
          [task.id]: {
            number,
            ...(closed ? { closedAt: task.publishedCommit } : {}),
            ...(closed && typeof activity.merged === "boolean"
              ? { merged: activity.merged }
              : {}),
            keys: [...seen].slice(-5000),
            ...(followUps.length ? { followUps } : {}),
          },
        };
        const next = entries.filter(
          (entry) =>
            entry.taskId !== task.id ||
            entry.kind !== "task_pr_activity" ||
            entry.read,
        );
        if (!closed) {
          const previous = entries.find(
            (entry) =>
              entry.taskId === task.id &&
              entry.kind === "task_pr_activity" &&
              !entry.read,
          );
          const body = [...fresh.map((event) => event.summary), previous?.body]
            .filter(Boolean)
            .join(" · ");
          next.push({
            id: randomUUID(),
            kind: "task_pr_activity",
            projectId: task.projectId,
            taskId: task.id,
            sessionId: task.sessionId,
            title: `PR #${number}: GitHub activity (${activity.head.slice(0, 8)})`,
            // These events are not reported again, so say when some are cut.
            body:
              body.length > MAX_BODY_LENGTH
                ? `${truncate(body, MAX_BODY_LENGTH - MORE_ACTIVITY.length)}${MORE_ACTIVITY}`
                : truncate(body, MAX_BODY_LENGTH),
            createdAt: now,
            read: false,
          });
        }
        // The receipt and notification must survive a crash together.
        const changed = !closed || next.length !== entries.length;
        await persist(prune(next), undefined, receipts);
        return changed;
      });
    },
    markRead(ids) {
      if (ids === "all") return markWhere(() => true);
      const wanted = new Set(ids);
      return markWhere((entry) => wanted.has(entry.id));
    },
    markRunRead(runId, kind) {
      return markWhere((entry) => entry.runId === runId && entry.kind === kind);
    },
    markTaskRead(taskId) {
      return markWhere((entry) => entry.taskId === taskId);
    },
    markSessionRead(about) {
      return markWhere(
        (entry) =>
          entry.sessionId === about.sessionId &&
          entry.projectId === about.projectId,
      );
    },
    remove(about) {
      return serialize(async () => {
        const matches = (entry: InboxEntry) =>
          (about.taskId !== undefined && entry.taskId === about.taskId) ||
          (about.sessionId !== undefined &&
            entry.sessionId === about.sessionId &&
            (about.projectId === undefined ||
              entry.projectId === about.projectId));
        const next = entries.filter((entry) => !matches(entry));
        const removed = entries.length - next.length;
        if (about.taskId && pulls[about.taskId]) {
          const remaining = { ...pulls };
          delete remaining[about.taskId];
          await persist(next, undefined, remaining);
        } else if (removed > 0) await persist(next);
        return removed;
      });
    },
    async flush() {
      await writes;
    },
  };
}

async function readInbox(file: string): Promise<StoredInbox> {
  const empty = (): StoredInbox => ({ schemaVersion: 1, entries: [] });
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
    throw error;
  }
  let parsed: Partial<StoredInbox> | null;
  try {
    parsed = JSON.parse(raw) as Partial<StoredInbox> | null;
  } catch {
    // Preserve the existing recovery behavior for an unreadable Inbox.
    return empty();
  }
  const ids = Array.isArray(parsed?.feedbackIds)
    ? parsed.feedbackIds
        .filter((id) => typeof id === "string" && id.length === 36)
        .slice(-MAX_FEEDBACK_RECEIPTS)
    : undefined;
  return {
    schemaVersion: 1,
    entries:
      parsed?.schemaVersion === 1 && Array.isArray(parsed.entries)
        ? parsed.entries.filter(isEntry)
        : [],
    ...(ids === undefined ? {} : { feedbackIds: ids }),
    ...(parsed?.schemaVersion === 1 && parsed.pulls
      ? { pulls: parsed.pulls }
      : {}),
  };
}

/** The inbox entry for a failed or overdue backup. */
export function inboxEntryForBackupProblem(
  problem:
    | { readonly kind: "failed"; readonly error: string }
    | { readonly kind: "overdue"; readonly lastSuccessAt?: number },
  projectId: string,
  timeZone?: string,
): NewInboxEntry {
  if (problem.kind === "failed") {
    return {
      projectId,
      kind: "backup_failed",
      title: "A backup failed",
      body: withDetail(
        "The last backup did not finish. Nothing else is affected; it tries again within the hour.",
        problem.error,
      ),
    };
  }
  return {
    projectId,
    kind: "backup_failed",
    title: "No backup for over a day",
    body: problem.lastSuccessAt
      ? `The last good backup was ${new Date(problem.lastSuccessAt).toLocaleString("en-AU", timeZone ? { timeZone } : {})}. Check that the backup service and its store are running.`
      : "No backup has finished yet. Check that the backup service and its store are running.",
  };
}

/** The inbox entry for a start from a restored backup. */
export function inboxEntryForRestore(
  restored: {
    readonly snapshotId: string;
    readonly snapshotTime: string;
    readonly reason?: string;
  },
  pausedJobs: readonly string[],
  projectId: string,
): NewInboxEntry {
  const taken = Date.parse(restored.snapshotTime);
  const backup = `backup ${restored.snapshotId.slice(0, 8)}${Number.isFinite(taken) ? `, taken ${new Date(taken).toISOString().replace("T", " ").slice(0, 16)} UTC` : ""}`;
  if (restored.reason === "upgrade-rollback") {
    return {
      projectId,
      kind: "restored",
      title: "An upgrade failed and was rolled back",
      body: joinLines(
        `An upgrade did not pass its checks, so the Assistant went back to the version before it, with its records from ${backup} (taken just before the upgrade). Work that was stopped for the upgrade is interrupted; resume it from Tasks.`,
        pausedJobs.length > 0
          ? `Paused scheduled jobs until you turn them back on in Jobs: ${pausedJobs.join(", ")}.`
          : undefined,
      ),
    };
  }
  return {
    projectId,
    kind: "restored",
    title: "Restored from a backup",
    body: joinLines(
      `The Assistant was restored from ${backup}. Anything after that is not here, and work that was running then is interrupted (resume it from Tasks).`,
      pausedJobs.length > 0
        ? `Paused scheduled jobs until you turn them back on in Jobs: ${pausedJobs.join(", ")}.`
        : undefined,
    ),
  };
}

/** The inbox entry for a chat turn stopped by a drain at its deadline. */
export function inboxEntryForInterruptedChat(chat: {
  readonly projectId: string;
  readonly sessionId: string;
}): NewInboxEntry {
  return {
    projectId: chat.projectId,
    sessionId: chat.sessionId,
    kind: "chat_interrupted",
    title: "A chat was stopped for an upgrade",
    body: "It was still working when the Assistant was upgraded. Open the chat and ask it to carry on.",
  };
}

/**
 * The inbox entry for an ordinary chat that stopped for the owner: an
 * approval card, or a finished reply. Opening the chat reads it. `name` is
 * the chat's title.
 */
export function inboxEntryForChat(
  chat: {
    readonly projectId: string;
    readonly sessionId: string;
    readonly reason: "approval" | "replied";
  },
  name: string | undefined,
): NewInboxEntry {
  const label = name?.trim() ? `"${truncate(name, 80)}"` : "A chat";
  const base = { projectId: chat.projectId, sessionId: chat.sessionId };
  return chat.reason === "approval"
    ? {
        ...base,
        kind: "needs_approval",
        title: `${label} needs your approval`,
        body: "The chat is paused until you allow or deny its request.",
      }
    : {
        ...base,
        kind: "chat_replied",
        title: `${label} replied`,
        body: "It finished and is waiting for you.",
      };
}

/** The inbox entry for a checkpoint that failed, or a log that no longer matches. */
export function inboxEntryForCheckpointProblem(
  problem:
    | { readonly kind: "failed"; readonly error: string }
    | { readonly kind: "mismatch"; readonly problems: readonly string[] },
  projectId: string,
): NewInboxEntry {
  if (problem.kind === "failed") {
    return {
      projectId,
      kind: "audit_checkpoint",
      title: "Audit checkpoints are not reaching the backup store",
      body: withDetail(
        "The audit log's latest entries are not checkpointed yet. It tries again every 10 minutes; check that the backup service and its store are running.",
        problem.error,
      ),
    };
  }
  return {
    projectId,
    kind: "audit_checkpoint",
    title: "The audit log does not match its checkpoints",
    body: truncate(
      `The task audit log was changed after it was checkpointed: ${problem.problems.join("; ")}. Run \`agentlink-server audit-check --checkpoints\` on the server for details.`,
      MAX_BODY_LENGTH,
    ),
  };
}

/** The inbox entry for MCP tools that changed and ask again. */
export function inboxEntryForMcpChange(
  server: { readonly label: string },
  changed: readonly string[],
  projectId: string,
): NewInboxEntry {
  return {
    projectId,
    kind: "mcp_changed",
    title: `Tools on "${truncate(server.label, 60)}" changed`,
    body: truncate(
      `${changed.join(", ")} changed on the server, so ${changed.length === 1 ? "it asks" : "they ask"} you before each call again, and any call waiting for approval was cancelled. Set ${changed.length === 1 ? "it" : "them"} back to Run in the MCP panel if the change looks right.`,
      MAX_BODY_LENGTH,
    ),
  };
}

/** Runaway-guard notices, which offer Stop and Keep going. */
/** A run that used far more of the model than the job usually does. */
export function inboxEntryForUnusualUsage(
  run: JobRun,
  job: Pick<JobDefinition, "name">,
  usualTokens: number,
): NewInboxEntry {
  const tokens = (run.usage?.inputTokens ?? 0) + (run.usage?.outputTokens ?? 0);
  return {
    kind: "job_noisy",
    projectId: run.projectId,
    jobId: run.jobId,
    runId: run.runId,
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    title: `${job.name} used more than usual`,
    body: `This run used ${tokens.toLocaleString("en-AU")} tokens in ${run.usage?.requests ?? 0} model requests, over three times its usual ${usualTokens.toLocaleString("en-AU")}. Nothing was stopped.`,
  };
}

/** Watches together told the owner more than the day's guard. */
export function inboxEntryForWatchNoise(
  count: number,
  projectId: string,
): NewInboxEntry {
  return {
    kind: "job_noisy",
    projectId,
    title: "Watches are busy today",
    body: `Your watches have told you about ${count} changes today. Each watch still stops at its own daily limit; change a watch's limit or what matters in a chat if this is too many.`,
  };
}

export function isSessionAlertKind(kind: InboxEntryKind): boolean {
  return kind === "session_long_running" || kind === "session_stuck";
}

/** Kinds kept to one unread entry per chat: runaway and chat notices. */
function isPerChatKind(entry: NewInboxEntry): boolean {
  if (isSessionAlertKind(entry.kind)) return true;
  // A run's or task's approval is kept once per run or task instead.
  if (entry.runId || entry.taskId || !entry.sessionId) return false;
  return entry.kind === "chat_replied" || entry.kind === "needs_approval";
}

function isEntry(value: unknown): value is InboxEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.id === "string" &&
    typeof entry.kind === "string" &&
    typeof entry.createdAt === "number" &&
    typeof entry.title === "string" &&
    typeof entry.projectId === "string" &&
    typeof entry.read === "boolean"
  );
}

/** A fixed explanation, then what the provider actually said. */
function withDetail(text: string, detail: string | undefined): string {
  return detail ? `${text} ${detail}` : text;
}

function truncate(value: string, max: number): string {
  const text = value.replace(/\s+/gu, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
