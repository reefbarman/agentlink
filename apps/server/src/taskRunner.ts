import type { AgentModelReference } from "@agentlink/core";
import type { EmbeddedAgentTurnEvent } from "@agentlink/protocol";
import type { TodoItem } from "@agentlink/protocol/chat-transcript";

import type { AssistantServerAuth } from "./assistantServer.js";
import type { GitHubConnectionStore } from "./githubConnections.js";
import { HttpError } from "./httpJson.js";
import { parseUpdateReview } from "./dependencyUpdates.js";
import {
  mayHold,
  parseTriageVerdict,
  triageGrantedAt,
  type TaskTriage,
  type TriageVerdict,
} from "./improvementTriage.js";
import { parseBundleOutcomes, type BundleOutcome } from "./findingBundles.js";
import { findingScopeProblem } from "./findingScope.js";
import {
  PublisherRequestError,
  type PublisherClient,
} from "./publisherClient.js";
import type { PullActivity } from "./pullActivity.js";
import {
  MAX_AUTOMATIC_FOLLOW_UPS,
  followUpAccounts,
  followUpEvidence,
  followUpInstructions,
  followUpLabel,
  ownerDirected,
  pendingEvents,
  pullHead,
  retriesFollowUp,
  type AutomaticFollowUp,
  type FollowUpStop,
} from "./pullFollowUp.js";
import {
  pullReplies,
  type FollowUpResult,
  type PullReply,
} from "./pullReplies.js";
import type { SessionEventHub } from "./SessionEventHub.js";
import {
  AUTO_CONTINUE_PROMPT,
  TurnProgress,
  shouldAutoContinue,
  summarize,
  turnReply,
} from "./sessionProgress.js";
import {
  publishProblem,
  pullRequestBody,
  pullRequestTitle,
} from "./taskPublish.js";
import { isRunnerFailure } from "./runnerProtocol.js";
import type { RepositorySettingsStore } from "./taskRepositories.js";
import {
  REVIEW_RETRY_PROMPT,
  describeFinding,
  parseReview,
  parseSuggestionAnswers,
  reviewPrompt,
  suggestionLines,
  taskLayout,
  hasAnswers,
  withoutAnswers,
} from "./taskReview.js";
import {
  MAX_FOLLOW_UP_LENGTH,
  MAX_FOLLOW_UPS,
  MAX_SUGGESTION_ANSWERS,
  TASK_ID_PATTERN,
  TaskInputError,
  evidenceFor,
  isActiveTask,
  isOverTask,
  isResumableTask,
  newTaskId,
  taskBranchName,
  type ReviewFinding,
  type SuggestionAnswer,
  type TaskEffectIntent,
  type TaskEvidence,
  type TaskRequest,
  type TaskRun,
  type TaskState,
  type TaskStore,
} from "./taskStore.js";
import {
  TaskWorkspaceError,
  type TaskWorkspaces,
  type WorkspaceInspection,
} from "./taskWorkspace.js";
import type { AssistantSessionOperations } from "./workspaceRoutes.js";

/**
 * Runs coding tasks, one at a time. Each task gets a fresh clone on its own
 * branch, mounted as a hidden project, and an implementation chat there
 * that acts for the owner (the task is its device). When the chat finishes
 * the runner itself checks the work, in order:
 *
 * 1. The clone: committed on the task branch with nothing left over. If
 *    not, the chat is told what is wrong (a bounded number of times).
 * 2. Validation: the owner's commands for the repository, run by the server
 *    in the worker against that exact commit.
 * 3. Review: a separate read-only chat on another provider's model reads
 *    `baseCommit..commit` and returns structured findings.
 *
 * Failed validation or blocking findings go back to the implementation
 * chat, for at most `maxFixRounds` rounds. Evidence is bound to the commit
 * it was made for; a new commit needs new evidence.
 *
 * A ready task whose repository has a standing permission is then
 * published on its own when its review approved the exact commit, unless
 * it requires an explicit owner publish. The publisher pushes it to the
 * task branch and opens a draft pull request. Only the owner may publish
 * without a review. The push is recorded as an intent first.
 *
 * With the repository's follow-up permission, GitHub activity on a task's
 * pull request may also continue it (`followUpPull`): the same checks
 * apply, and the approved commit is pushed to that pull request only while
 * its branch is where this task left it. With `replies` it also comments
 * there with how each one ended: saved with the outcome, then posted.
 *
 * A restart never continues a task's work by itself: it is recorded
 * interrupted with its clone and chats kept, and the owner resumes it. A
 * task that was publishing is published again unless it requires an owner
 * publish. The publisher finds the branch and pull request that already
 * exist rather than making more.
 */

const DEFAULT_MAX_CONCURRENT_TASKS = 1;
/** Extra turns to fix a dirty tree or missing commit. */
const DEFAULT_MAX_FOLLOW_UPS = 2;
/** Rounds of fixing failed validation or blocking review findings. */
const DEFAULT_MAX_FIX_ROUNDS = 2;
const DEFAULT_APPROVAL_TIMEOUT_MS = 12 * 60 * 60 * 1_000;
/** Refusals of a reviewer's tool requests before it is stopped. */
const MAX_REVIEW_DENIALS = 10;
const MAX_FEEDBACK_OUTPUT = 3_000;
/**
 * The host's per-turn step limit: a checkpoint for a task, not a failure.
 * The service sets no limit, so this only applies to hosts that do.
 */
const TURN_LIMIT_ERROR = "turn_execution_limit_reached";
/**
 * Times one run goes on in a new runner after its runner failed. Not counted
 * as attempts at the work: nothing says that anything is wrong with it.
 */
export const MAX_RUNNER_RESTARTS = 3;
/** The first restart is at once; each later one waits this much longer. */
const DEFAULT_RUNNER_RESTART_DELAY_MS = 10_000;
/** Times a task's chat carries on after reaching the per-turn limit. */
const MAX_TURN_CONTINUATIONS = 10;
const CONTINUE_PROMPT =
  "You reached the limit for one turn; nothing is lost. Continue the task from where you stopped.";
/** GitHub event keys kept per task, as many as the Inbox keeps. */
const MAX_HANDLED_EVENTS = 5_000;
/** The publisher refused an update: someone else changed the PR. */
const BRANCH_MOVED_ERRORS = new Set(["branch_moved", "pull_request_changed"]);
/** How long a follow-up waits to hear whether its pull request is open. */
const PULL_CHECK_TIMEOUT_MS = 30_000;
/** A reply that could not be posted for this long is dropped. */
const MAX_REPLY_AGE_MS = 24 * 60 * 60 * 1_000;
/** There is nowhere left to post it. */
const REPLY_TARGET_GONE = new Set([
  "pull_request_changed",
  "pull_comment_thread_missing",
]);
export const TASK_PROJECT_PREFIX = "task-";

export interface TaskRunnerOptions {
  readonly store: TaskStore;
  readonly workspaces: TaskWorkspaces;
  readonly operations: AssistantSessionOperations;
  readonly events: SessionEventHub;
  /** Mount or unmount a task's hidden project (idempotent). */
  readonly projects: {
    open(task: TaskRun): Promise<void>;
    close(task: TaskRun): Promise<void>;
  };
  readonly ownerId: () => string | undefined;
  readonly resolveModel: (key: string) => AgentModelReference | undefined;
  /** The implementer when a task names no model. */
  readonly defaultModel: AgentModelReference;
  /** A reviewer on another provider than the implementer, if any. */
  readonly reviewModel: (
    implementer: AgentModelReference,
  ) => AgentModelReference | undefined;
  /** The owner's validation commands and publish permission, per repository. */
  readonly repositories?: Pick<RepositorySettingsStore, "get">;
  /** GitHub connections; with the publisher, ready tasks can be published. */
  readonly connections?: Pick<GitHubConnectionStore, "get">;
  /** Publishes ready tasks, and fetches connected repositories' bases. */
  readonly publisher?: Pick<
    PublisherClient,
    "commentOnPull" | "publish" | "pullActivity" | "snapshot"
  >;
  /**
   * The connection to clone a repository with when the owner set none for
   * it: the one connection that can reach it, if there is one.
   */
  readonly reachableConnection?: (
    repository: string,
  ) => Promise<string | undefined>;
  readonly onTaskChanged?: (task: TaskRun) => void;
  /** A task a previous process left working, now interrupted or ready to republish. */
  readonly onTaskRecovered?: (task: TaskRun) => void;
  readonly failureDetail?: (
    projectId: string,
    sessionId: string,
  ) => string | undefined;
  readonly maxConcurrentTasks?: number;
  readonly maxFollowUps?: number;
  readonly maxFixRounds?: number;
  readonly approvalTimeoutMs?: number;
  readonly runnerRestartDelayMs?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  /**
   * While true (the server is draining for an upgrade), queued tasks do not
   * start and new work (create, continue, resume, publish) is refused with
   * `503 maintenance`; working tasks carry on. Call `wake()` after.
   */
  readonly paused?: () => boolean;
}

export interface TaskRunner {
  /** Record tasks a previous process left working as interrupted. */
  start(): Promise<void>;
  create(
    request: TaskRequest,
    extras?: {
      readonly origin?: TaskRun["origin"];
      readonly here?: boolean;
      /** Server-only ID reserved by the improvement workflow using newTaskId. */
      readonly improvementTaskId?: string;
      /** Started without the owner, under this permission. */
      readonly triage?: Omit<TaskTriage, "outcomes" | "review" | "verdict">;
    },
  ): Promise<TaskRun>;
  /**
   * Send a follow-up instruction to a finished task's implementation chat,
   * on the same clone and branch; it is then checked, validated, reviewed
   * and (with permission) published to the same pull request again.
   */
  /**
   * The owner wrote in the task's chat. While it works, the message goes to
   * the chat when its current step ends (before it can be called ready);
   * otherwise it continues the task like `continueTask`.
   */
  steer(taskId: string, instructions: string): Promise<TaskRun>;
  continueTask(
    taskId: string,
    instructions: string,
    extras?: { readonly origin?: TaskRun["origin"]; readonly here?: boolean },
  ): Promise<TaskRun>;
  /**
   * Act on a task's pull request activity, within the repository's follow-up
   * permission: start the next automatic attempt, or stop and leave it to
   * the owner. `recorded` are the events kept while that was allowed. Does
   * nothing when there is nothing to act on.
   */
  followUpPull(
    taskId: string,
    activity: PullActivity,
    recorded: readonly string[],
  ): Promise<void>;
  /**
   * No automatic attempt will follow a failed one after all: its outcome
   * stands, and the owner is told.
   */
  settleFollowUp(taskId: string): Promise<void>;
  /**
   * Post the task's waiting pull request comments, within the repository's
   * permission. What cannot be posted now, or before `signal` aborts, waits
   * for the next call.
   */
  deliverPullReplies(taskId: string, signal?: AbortSignal): Promise<void>;
  /** Stop a queued or working task; it can be resumed. */
  stop(taskId: string): Promise<TaskRun>;
  /**
   * Queue a stopped, failed, blocked or interrupted task again.
   * `downloadRetry` counts it as an automatic one (`downloadRetryAt`).
   */
  resume(
    taskId: string,
    extras?: { readonly downloadRetry?: boolean },
  ): Promise<TaskRun>;
  /**
   * Keep a task that is over from ever working again, so its backlog item
   * can get another. False when it could still produce something.
   */
  retire(taskId: string): Promise<boolean>;
  /**
   * The owner takes the folder over in the editor: a working task is
   * stopped (like Stop), and the task is `editing` until handed back.
   */
  takeOver(taskId: string): Promise<TaskRun>;
  /**
   * Give an `editing` task back: its chat continues with a note listing
   * the files changed since the takeover. `idle` when the editor sat idle.
   */
  handBack(
    taskId: string,
    options?: { readonly idle?: boolean },
  ): Promise<TaskRun>;
  /**
   * Push a ready task and open (or update) its draft pull request, within
   * its repository's standing permission. `allowUnreviewed` publishes a task
   * whose review could not happen. `triage` is automatic feedback triage
   * asking, not the owner: only under its permission, for an approved commit.
   */
  publish(
    taskId: string,
    options?: { readonly allowUnreviewed?: boolean; readonly triage?: boolean },
  ): Promise<TaskRun>;
  /** Stop it if needed, then remove its clone, chat mount and record. */
  delete(taskId: string): Promise<void>;
  /** After a pause: start the queued tasks. */
  wake(): void;
  /** Tasks that have started and not finished (not those still queued). */
  workingTasks(): readonly TaskRun[];
  /**
   * Stop every working task, recorded `interrupted` with `reason` so it can
   * be resumed. A publish in flight is left to finish.
   */
  interruptWorking(reason: string): Promise<TaskRun[]>;
  /** The same for automatic tasks only, including those still queued. */
  interruptAutomatic(reason: string): Promise<TaskRun[]>;
  /** Record working tasks interrupted, keeping their clones. */
  close(): Promise<void>;
}

type TurnResult = Extract<
  EmbeddedAgentTurnEvent,
  { result: unknown }
>["result"];

interface Outcome {
  readonly state: TaskState;
  readonly summary?: string;
  /** What the chat wrote during the turn. */
  readonly text?: string;
  /**
   * The summary it closed the turn with (`set_task_status`), if it did. An
   * answer in a form the server reads may be in either, so it is looked for
   * in each on its own, here first.
   */
  readonly closing?: string;
  readonly error?: string;
  readonly errorDetail?: string;
  readonly openFindings?: number;
}

interface LiveTask {
  task: TaskRun;
  /** `work`: implement and check. `publish`: only publish it. */
  readonly mode: "work" | "publish";
  readonly allowUnreviewed: boolean;
  /** `publish` that automatic feedback triage asked for, not the owner. */
  readonly triagePublish: boolean;
  readonly controller: AbortController;
  readonly auth: AssistantServerAuth;
  stopping: { readonly reason: string; readonly state: TaskState } | undefined;
  /** The chat whose turn is running: implementation or review. */
  activeSessionId: string | undefined;
  /** The model that ran the latest implementation turn. */
  implementer: AgentModelReference | undefined;
  /** Ends the turn being waited for, if any. */
  endTurn: ((outcome: Outcome) => void) | undefined;
  /** Each chat's todo list as its turns last set it, for Auto Continue. */
  readonly todos: Map<string, TodoItem[]>;
  /** Its commits moved onto a newer base, and the chat was not told yet. */
  baseMoved: boolean;
  /** Whether this run's follow-up could be given the latest base. */
  latestBase?: "fetched" | "unavailable";
  /** Such a move changed the change itself, not only what it is based on. */
  patchChanged: boolean;
  /** An approved commit's suggestions get one turn a run, not one a review. */
  suggestionTurnUsed: boolean;
  /** Times this run went on in a new runner (`MAX_RUNNER_RESTARTS`). */
  runnerRestarts: number;
  /** Ends the wait before the next one: no turn or runner is there then. */
  endRestartWait: (() => void) | undefined;
  done: Promise<void> | undefined;
}

type ValidationEvidence = Extract<TaskEvidence, { kind: "validation" }>;
type ReviewEvidence = Extract<TaskEvidence, { kind: "review" }>;

export function taskProjectId(taskId: string): string {
  return `${TASK_PROJECT_PREFIX}${taskId}`;
}

export function createTaskRunner(options: TaskRunnerOptions): TaskRunner {
  const { store, workspaces, operations } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const maxConcurrent =
    options.maxConcurrentTasks ?? DEFAULT_MAX_CONCURRENT_TASKS;
  const maxFollowUps = options.maxFollowUps ?? DEFAULT_MAX_FOLLOW_UPS;
  const maxFixRounds = options.maxFixRounds ?? DEFAULT_MAX_FIX_ROUNDS;
  const approvalTimeoutMs =
    options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
  const live = new Map<string, LiveTask>();
  /**
   * Tasks between their busy check and the point they are live (or given
   * up). Reserved synchronously, so two requests for the same task cannot
   * both pass the check while one awaits.
   */
  const starting = new Set<string>();
  const reserve = (taskId: string): (() => void) => {
    if (live.has(taskId) || starting.has(taskId)) {
      throw new TaskInputError("task_busy", 409);
    }
    starting.add(taskId);
    return () => starting.delete(taskId);
  };
  const queue: LiveTask[] = [];
  let running = 0;
  let closed = false;
  const closing = new AbortController();

  const changed = (task: TaskRun) => {
    try {
      options.onTaskChanged?.(task);
    } catch {
      // A broken listener must not stop the task.
    }
  };

  const save = async (entry: LiveTask, patch: Partial<TaskRun>) => {
    entry.task = { ...entry.task, ...patch, updatedAt: now() };
    await store.save(entry.task).catch((error: unknown) => {
      log(`Could not record task ${entry.task.id}: ${describe(error)}`);
    });
    changed(entry.task);
  };

  /** Like `save`, but throws, changing nothing, unless it is on disk. */
  const saveFirst = async (entry: LiveTask, patch: Partial<TaskRun>) => {
    const before = entry.task;
    entry.task = { ...before, ...patch, updatedAt: now() };
    try {
      await store.save(entry.task);
    } catch (error) {
      const undone = Object.fromEntries(
        Object.keys(patch).map((key) => [key, before[key as keyof TaskRun]]),
      );
      entry.task = { ...entry.task, ...undone };
      throw error;
    }
    changed(entry.task);
  };

  const addEvidence = (entry: LiveTask, evidence: TaskEvidence) =>
    save(entry, { evidence: [...entry.task.evidence, evidence] });

  /** The owner acting through this task, valid while the task exists. */
  const taskAuth = (
    taskId: string,
    ownerId: string,
    controller: AbortController,
  ): AssistantServerAuth => {
    const auth: AssistantServerAuth = {
      principal: { tenantId: "agentlink-server", subjectId: ownerId },
      session: {
        ownerId,
        sessionId: `task-${taskId}-${now()}`,
        deviceId: `task-${taskId}`,
        deviceLabel: `Task ${taskId}`,
        createdAt: now(),
        expiresAt: Number.MAX_SAFE_INTEGER,
      },
      signal: controller.signal,
      async revalidate() {
        return {
          valid:
            !controller.signal.aborted &&
            store.get(taskId) !== undefined &&
            options.ownerId() === ownerId,
        };
      },
      detach: () => auth,
    };
    return auth;
  };

  const enqueue = async (
    task: TaskRun,
    mode: LiveTask["mode"] = "work",
    allowUnreviewed = false,
    triagePublish = false,
  ): Promise<TaskRun> => {
    const controller = new AbortController();
    const entry: LiveTask = {
      task,
      mode,
      allowUnreviewed,
      triagePublish,
      controller,
      auth: taskAuth(task.id, options.ownerId() ?? "", controller),
      todos: new Map(),
      baseMoved: false,
      patchChanged: false,
      suggestionTurnUsed: false,
      runnerRestarts: 0,
      endRestartWait: undefined,
      stopping: undefined,
      activeSessionId: undefined,
      implementer: undefined,
      endTurn: undefined,
      done: undefined,
    };
    live.set(task.id, entry);
    queue.push(entry);
    await save(entry, {
      state: "queued",
      error: undefined,
      errorDetail: undefined,
      // Publishing keeps what the work found; new work starts afresh.
      ...(mode === "work" ? { openFindings: undefined } : {}),
      finishedAt: undefined,
    });
    pump();
    return entry.task;
  };

  const paused = options.paused ?? (() => false);
  const assertAdmitting = () => {
    if (closed) throw new HttpError(503, "server_closing");
    if (paused()) throw new HttpError(503, "maintenance");
  };

  const pump = () => {
    while (
      !closed &&
      !paused() &&
      running < maxConcurrent &&
      queue.length > 0
    ) {
      const entry = queue.shift()!;
      running += 1;
      entry.done = execute(entry).finally(() => {
        running -= 1;
        if (live.get(entry.task.id) === entry) live.delete(entry.task.id);
        pump();
      });
    }
  };

  const assertNotStopping = (entry: LiveTask) => {
    if (entry.stopping) throw new HttpError(409, entry.stopping.reason);
  };

  /**
   * The runner of this task's chats failed: whether to go on in a new one,
   * which the next call starts. False once the limit is reached or the task
   * is being stopped.
   */
  const goesOnInNewRunner = async (entry: LiveTask, code: string) => {
    if (entry.stopping || entry.runnerRestarts >= MAX_RUNNER_RESTARTS) {
      return false;
    }
    entry.runnerRestarts += 1;
    log(
      `Task ${entry.task.id}: its runner failed (${code}); going on in a new one (${entry.runnerRestarts} of ${MAX_RUNNER_RESTARTS})`,
    );
    const delay =
      (entry.runnerRestarts - 1) *
      (options.runnerRestartDelayMs ?? DEFAULT_RUNNER_RESTART_DELAY_MS);
    if (delay > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        entry.endRestartWait = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      entry.endRestartWait = undefined;
    }
    return !entry.stopping;
  };

  /** A step that needs the runner but is no turn, such as making a chat. */
  const onRunner = async <T>(
    entry: LiveTask,
    step: () => Promise<T>,
  ): Promise<T> => {
    for (;;) {
      try {
        return await step();
      } catch (error) {
        const code = errorCode(error);
        if (!isRunnerFailure(code) || !(await goesOnInNewRunner(entry, code))) {
          throw error;
        }
      }
    }
  };

  /**
   * Send a message to a chat and wait for its work to end. The
   * implementation chat carries on by itself (Auto Continue, as in VS Code)
   * while its todo list has unfinished items and each turn makes progress;
   * Stop always wins. A turn that reaches a host's per-turn step limit is a
   * checkpoint, not a failure: the same chat is told to carry on, up to
   * `MAX_TURN_CONTINUATIONS` times, after which the task fails and can be
   * resumed. The commands' temporary files go before each message, but stay
   * while a chat carries on: it may still need them. A turn whose runner
   * fails is sent again to a new one: a chat keeps nothing of a turn that did
   * not end, not even the message.
   */
  const runTurn = async (
    entry: LiveTask,
    sessionId: string,
    text: string,
    role: "implement" | "review",
  ): Promise<Outcome> => {
    await workspaces.clearTemporaryFiles(entry.task);
    assertNotStopping(entry);
    let progress = new TurnProgress();
    const send = async (message: string): Promise<Outcome> => {
      for (let again = false; ; again = true) {
        progress = new TurnProgress();
        const ended = await runOneTurn(
          entry,
          sessionId,
          again ? afterRunnerFailure(message, role) : message,
          role,
          progress,
          again,
        ).catch((error: unknown): Outcome => {
          const code = errorCode(error);
          if (!isRunnerFailure(code)) throw error;
          return { state: "failed", error: code };
        });
        if (!ended.error || !isRunnerFailure(ended.error)) return ended;
        if (!(await goesOnInNewRunner(entry, ended.error))) {
          return { ...ended, errorDetail: RUNNER_FAILURE_DETAIL };
        }
      }
    };
    let outcome = await send(text);
    let limitContinuations = 0;
    while (!entry.stopping) {
      if (progress.todos) entry.todos.set(sessionId, progress.todos);
      if (
        outcome.state === "failed" &&
        outcome.error === TURN_LIMIT_ERROR &&
        limitContinuations < MAX_TURN_CONTINUATIONS
      ) {
        limitContinuations += 1;
        outcome = await send(CONTINUE_PROMPT);
        continue;
      }
      if (
        role === "implement" &&
        shouldAutoContinue({
          completed: outcome.state === "implementing",
          madeProgress: progress.madeProgress,
          finalStatus: progress.finalStatus !== undefined,
          todos: entry.todos.get(sessionId) ?? [],
        })
      ) {
        outcome = await send(AUTO_CONTINUE_PROMPT);
        continue;
      }
      break;
    }
    return outcome;
  };

  /**
   * Send one message to a chat and wait for its turn to end. In the
   * implementation chat an approval waits for the owner, unless the task
   * started by itself: nobody is watching, so it is refused and the task goes
   * on. In a review chat every tool request is refused, so the reviewer cannot
   * change anything.
   */
  const runOneTurn = async (
    entry: LiveTask,
    sessionId: string,
    text: string,
    role: "implement" | "review",
    progress: TurnProgress,
    /** The same turn as before, in a new runner. */
    again: boolean,
  ): Promise<Outcome> => {
    const { projectId } = entry.task;
    const workingState = entry.task.state;
    const sessionKey = operations.sessionKey(projectId, sessionId);
    let result: TurnResult | undefined;
    let pending:
      | { readonly interactionId: string; readonly interactionRevision: string }
      | undefined;
    let denials = 0;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const outcome = new Promise<Outcome>((resolve) => {
      entry.endTurn = resolve;
    });
    const refuse = async () => {
      const interaction = pending;
      pending = undefined;
      denials += 1;
      if (!interaction || denials > MAX_REVIEW_DENIALS) {
        await operations
          .cancel(entry.auth, projectId, sessionId)
          .catch(() => undefined);
        entry.endTurn?.({ state: "failed", error: "reviewer_tried_to_write" });
        return;
      }
      await operations
        .answerInteraction(entry.auth, projectId, sessionId, {
          ...interaction,
          decision: "deny",
        })
        .catch((error: unknown) => {
          entry.endTurn?.({ state: "failed", error: errorCode(error) });
        });
    };
    const subscription = options.events.subscribe(
      sessionKey,
      options.events.latestSequence(sessionKey),
      ({ event }) => {
        if (event.kind === "turn") {
          const turnEvent = event.event;
          progress.observe(turnEvent);
          if (turnEvent.type === "interaction.required") {
            pending = {
              interactionId: turnEvent.interaction.interactionId,
              interactionRevision: turnEvent.interactionRevision,
            };
          }
          if ("result" in turnEvent) result = turnEvent.result;
          return;
        }
        if (event.kind !== "task" || entry.stopping) return;
        if (event.state === "started") {
          // The owner answered the approval: the task continues.
          if (entry.task.state === "awaiting_approval") {
            if (expiry) clearTimeout(expiry);
            expiry = undefined;
            void save(entry, { state: workingState });
          }
          return;
        }
        if (event.state === "failed") {
          entry.endTurn?.({ state: "failed", error: event.error });
          return;
        }
        switch (event.status) {
          case "completed": {
            const closing = progress.finalStatus?.summary;
            const reply = turnReply(result?.text, closing);
            entry.endTurn?.({
              state: "implementing",
              ...(reply ? { summary: summarize(reply, closing) } : {}),
              ...(result?.text ? { text: result.text } : {}),
              ...(closing ? { closing } : {}),
            });
            return;
          }
          case "suspended":
            if (
              role === "review" ||
              // One that keeps asking needs the owner after all.
              (pending &&
                startedItself(entry.task) &&
                denials < MAX_REVIEW_DENIALS)
            ) {
              void refuse();
              return;
            }
            void save(entry, { state: "awaiting_approval" });
            if (expiry) clearTimeout(expiry);
            expiry = setTimeout(() => {
              void stop(entry, "approval_expired", "cancelled");
            }, approvalTimeoutMs);
            expiry.unref?.();
            return;
          case "cancelled":
            entry.endTurn?.({ state: "cancelled", error: "cancelled" });
            return;
          case "failed":
            entry.endTurn?.(classifyFailure(result));
            return;
        }
      },
    );
    try {
      entry.activeSessionId = sessionId;
      if (role === "implement") {
        entry.implementer = await chatModel(entry, sessionId);
        if (!again) await save(entry, { attempts: entry.task.attempts + 1 });
      }
      await operations.startTurn(entry.auth, projectId, sessionId, text);
      // Stopped while the turn was starting: its cancel came too early.
      if (entry.stopping && entry.stopping.reason !== "server_stopped") {
        await operations
          .cancel(entry.auth, projectId, sessionId)
          .catch(() => undefined);
      }
      return await outcome;
    } finally {
      subscription.unsubscribe();
      if (expiry) clearTimeout(expiry);
      entry.endTurn = undefined;
      entry.activeSessionId = undefined;
    }
  };

  const implementerModel = (task: TaskRun): AgentModelReference => {
    if (!task.model) return options.defaultModel;
    const model = options.resolveModel(task.model);
    if (!model) throw new HttpError(400, "model_not_available");
    return model;
  };

  /**
   * The model the chat really uses. The owner can change it there, and the
   * default may have changed since the chat was made.
   */
  const chatModel = async (entry: LiveTask, sessionId: string) =>
    (await operations.readSession(entry.auth, entry.task.projectId, sessionId))
      .model;

  /** Review the exact commit in a new, read-only chat on another provider. */
  const review = async (
    entry: LiveTask,
    commit: string,
    validationPending: boolean,
  ): Promise<ReviewEvidence | Outcome> => {
    const model = options.reviewModel(
      entry.implementer ??
        (await onRunner(entry, async () =>
          entry.task.sessionId
            ? await chatModel(entry, entry.task.sessionId)
            : implementerModel(entry.task),
        )),
    );
    if (!model) {
      return {
        state: "blocked_review",
        error: "no_reviewer",
        errorDetail:
          "No model from another provider is configured to review this task. Add one (for example Claude through Meridian, as the `review` model role).",
      };
    }
    const diff = await workspaces.diff(entry.task);
    const validation =
      options.repositories?.get(entry.task.repository)?.validation ?? [];
    const { projectId } = entry.task;
    const sessionId = await onRunner(entry, async () => {
      const created = await operations.createSession(
        entry.auth,
        projectId,
        model,
      );
      await operations.setApprovalMode(
        entry.auth,
        projectId,
        created.sessionId,
        "ask",
      );
      // Read-only commands run; anything else is refused, not asked.
      await operations.markReviewSession?.(
        entry.auth,
        projectId,
        created.sessionId,
      );
      return created.sessionId;
    });
    assertNotStopping(entry);
    const unavailable = (outcome: Outcome): Outcome => {
      // Read once: the host hands each failure's reason out a single time.
      const detail =
        outcome.errorDetail ?? options.failureDetail?.(projectId, sessionId);
      return {
        state: "blocked_review",
        error: outcome.error ?? "review_failed",
        ...(detail ? { errorDetail: detail } : {}),
      };
    };
    let outcome = await runTurn(
      entry,
      sessionId,
      reviewPrompt(entry.task, diff, validation, validationPending),
      "review",
    );
    if (outcome.state !== "implementing") return unavailable(outcome);
    let parsed = parseReview(outcome.closing) ?? parseReview(outcome.text);
    if (!parsed) {
      outcome = await runTurn(entry, sessionId, REVIEW_RETRY_PROMPT, "review");
      if (outcome.state !== "implementing") return unavailable(outcome);
      parsed = parseReview(outcome.closing) ?? parseReview(outcome.text);
    }
    if (!parsed) {
      return {
        state: "blocked_review",
        error: "review_unreadable",
        errorDetail: "The reviewer did not return findings in the asked form.",
      };
    }
    return {
      kind: "review",
      commit,
      at: now(),
      model: `${model.providerId}/${model.modelId}`,
      sessionId,
      verdict: parsed.verdict,
      findings: parsed.findings,
    };
  };

  /**
   * Implement, check, validate, review, fix: until ready or stuck.
   * `checkOnly` never writes to the chat: problems end it instead.
   */
  const work = async (
    entry: LiveTask,
    sessionId: string,
    firstPrompt: string | undefined,
    checkOnly = false,
  ): Promise<Outcome> => {
    let fixRoundLimit = checkOnly ? 0 : maxFixRounds;
    const followUpLimit = checkOnly ? 0 : maxFollowUps;
    let prompt = firstPrompt;
    let followUps = 0;
    let fixRounds = 0;
    let answer: Outcome | undefined;
    /** Suggestions the chat was asked about, and what it said. */
    let asked:
      | {
          readonly review: string;
          readonly head: string;
          readonly suggestions: readonly ReviewFinding[];
          answers?: SuggestionAnswer[];
        }
      | undefined;
    /** The turn is only about an approved commit's suggestions. */
    let suggestionsOnly = false;
    /** Keep the chat's answers, given where its turn left the branch. */
    const recordAnswers = async (head: string) => {
      if (!asked?.answers) return;
      // Nothing was committed: whatever it said, nothing is fixed.
      const changed = head !== asked.head;
      const answers = asked.answers.map((given) =>
        given.fixed && !changed ? { ...given, fixed: false } : given,
      );
      asked = undefined;
      await save(entry, {
        suggestionAnswers: [
          ...(entry.task.suggestionAnswers ?? []),
          ...answers,
        ].slice(-MAX_SUGGESTION_ANSWERS),
      });
    };
    /** The head whose base was last compared with the latest. */
    let baseCheckedFor: string | undefined;
    if (!checkOnly) await save(entry, { fixRounds: 0 });
    for (;;) {
      assertNotStopping(entry);
      if (prompt !== undefined) {
        await save(entry, {
          state: fixRounds > 0 || suggestionsOnly ? "fixing" : "implementing",
        });
        const text: string = entry.baseMoved
          ? `${baseMovedNote(entry.task)}\n\n${prompt}`
          : prompt;
        entry.baseMoved = false;
        const outcome = await runTurn(entry, sessionId, text, "implement");
        if (outcome.state !== "implementing") {
          if (!suggestionsOnly || entry.stopping) return outcome;
          // The commit was already approved. If this optional turn left it
          // alone, its failure (a usage limit, say) does not matter.
          const left = await workspaces.inspect(entry.task);
          if (left.head !== asked?.head || !left.clean) return outcome;
          log(
            `Task ${entry.task.id}: the reviewer's suggestions were not looked at: ${outcome.error ?? outcome.state}`,
          );
        }
        if (asked && !asked.answers) {
          asked.answers = parseSuggestionAnswers(
            [outcome.closing, outcome.text].find(hasAnswers),
            asked.review,
            asked.suggestions,
          );
        }
        // An answer about suggestions does not say what the task did.
        const closing = withoutAnswers(outcome.closing ?? "");
        const summary = asked
          ? summarize(
              turnReply(withoutAnswers(outcome.text ?? ""), closing) ?? "",
              closing,
            )
          : outcome.summary;
        if (summary && !suggestionsOnly) await save(entry, { summary });
        suggestionsOnly = false;
        answer = outcome;
        // The owner wrote in the chat while it worked: that goes first.
        const steering = await takeSteering(entry);
        if (steering !== undefined) {
          // Before its next turn commits something else.
          if (asked) {
            await recordAnswers((await workspaces.inspect(entry.task)).head);
          }
          prompt = steering;
          continue;
        }
      }
      await updateMergeBase(entry);
      const inspection = await workspaces.inspect(entry.task);
      await save(entry, {
        headCommit: inspection.head,
        commits: inspection.commits,
      });
      const { triage } = entry.task;
      const updateReview =
        triage?.update && !entry.task.pullRequest
          ? (parseUpdateReview(answer?.closing) ??
            parseUpdateReview(answer?.text))
          : undefined;
      if (updateReview) {
        await save(entry, { triage: { ...triage!, review: updateReview } });
        // Dependabot's pull request is enough: whatever was tried in the
        // clone is not for a second one.
        if (updateReview.recommendation !== "fix") {
          return { state: "cancelled", error: "triage_no_change" };
        }
      }
      const outcomes =
        triage?.bundle && !entry.task.pullRequest
          ? (parseBundleOutcomes(answer?.closing, triage.bundle) ??
            parseBundleOutcomes(answer?.text, triage.bundle))
          : undefined;
      // A later turn that only fixes something need not repeat them.
      if (outcomes) await save(entry, { triage: { ...triage!, outcomes } });
      const problem = workProblem(entry.task, inspection);
      if (problem) {
        const verdict =
          triage &&
          !triage.update &&
          (problem === "no_commits" || problem === "no_plan")
            ? triage.cleanup
              ? cleanupVerdict(outcomes)
              : (parseTriageVerdict(answer?.closing, mayHold(triage)) ??
                parseTriageVerdict(answer?.text, mayHold(triage)))
            : undefined;
        // A plan nobody is asked about would never be agreed to.
        const unasked =
          problem === "no_plan" &&
          verdict?.decision === "defer" &&
          !verdict.question;
        if (verdict && !unasked) {
          await save(entry, { triage: { ...entry.task.triage!, verdict } });
          return { state: "cancelled", error: "triage_no_change" };
        }
        if (followUps >= followUpLimit) {
          return {
            state: "failed",
            error: problem,
            ...(inspection.status ? { errorDetail: inspection.status } : {}),
          };
        }
        followUps += 1;
        prompt = followUpPrompt(entry.task, problem, inspection);
        continue;
      }
      // Worth asking for, but finished work does not fail without it: what
      // it did not name is held again.
      if (
        entry.task.triage?.bundle &&
        !entry.task.triage.outcomes &&
        !entry.task.pullRequest &&
        followUps < followUpLimit
      ) {
        followUps += 1;
        prompt =
          'Your last message did not say what became of the numbered findings. Change nothing more for this. End your next message with a short summary and exactly one fenced JSON block, with an entry for each of them: {"findings":[{"number":1,"decision":"done" | "covered" | "decline" | "hold","reason":"why, in a plain sentence"}]}. Only what you committed is `done`.';
        continue;
      }
      const head = inspection.head;
      await recordAnswers(head);
      if (!evidenceFor(entry.task, head).implementation) {
        await addEvidence(entry, {
          kind: "implementation",
          commit: head,
          at: now(),
        });
      }

      const settings = options.repositories?.get(entry.task.repository);
      const commands = settings?.validation ?? [];
      const quick =
        commands.length > 0 ? (settings?.quickValidation ?? []) : [];
      /** The full checks' result for this commit, if it still counts. */
      const recorded = () => {
        const validation = evidenceFor(entry.task, head).validation;
        return validation &&
          sameCommands(validation, commands) &&
          // About the setup, not the commit: it may be put right by now.
          !setupProblem(validation)
          ? validation
          : undefined;
      };
      /** What to do about failed checks; undefined when they passed. */
      const failedChecks = (
        validation: ValidationEvidence,
      ): Outcome | { readonly fix: string } | undefined => {
        if (validation.passed) return undefined;
        // The check itself cannot run here: no change to the code fixes
        // that, so it is not worth a fix round.
        const setup = setupProblem(validation);
        if (setup) return { state: "failed", ...setup };
        return fixRounds >= fixRoundLimit
          ? {
              state: "failed",
              error: "validation_failed",
              errorDetail: describeValidation(validation).slice(0, 2_000),
            }
          : { fix: validationFixPrompt(entry.task, validation) };
      };
      const check = async (checks: readonly string[]) => {
        await save(entry, { state: "validating" });
        const run = await workspaces.validate(entry.task, checks);
        assertNotStopping(entry);
        return {
          kind: "validation",
          commit: head,
          at: now(),
          ...run,
        } satisfies ValidationEvidence;
      };
      /** Send a problem back to the chat, using a fix round. */
      const sendBack = async (text: string) => {
        fixRounds += 1;
        await save(entry, { fixRounds });
        prompt = text;
      };
      /**
       * All of the validation commands, on the latest base. `restart` when
       * the task's commits were moved onto it: the head is another commit.
       */
      const fullChecks = async (): Promise<
        ReturnType<typeof failedChecks> | "restart"
      > => {
        let validation = recorded();
        if (!validation) {
          if (baseCheckedFor !== head) {
            baseCheckedFor = head;
            await save(entry, { state: "validating" });
            if (await updateBase(entry)) {
              baseCheckedFor = entry.task.headCommit;
              return "restart";
            }
          }
          validation = await check(commands);
          await addEvidence(entry, validation);
        }
        return failedChecks(validation);
      };

      let reviewed = evidenceFor(entry.task, head).review;
      if (commands.length > 0 && (quick.length === 0 || recorded())) {
        const result = await fullChecks();
        if (result === "restart") {
          prompt = undefined;
          continue;
        }
        if (result && "fix" in result) {
          await sendBack(result.fix);
          continue;
        }
        if (result) return result;
      } else if (quick.length > 0 && !reviewed) {
        // Not evidence: only the full checks let a commit be published.
        const result = failedChecks(await check(quick));
        if (result && "fix" in result) {
          await sendBack(result.fix);
          continue;
        }
        if (result) return result;
      }

      if (!reviewed) {
        await save(entry, { state: "reviewing" });
        const result = await review(
          entry,
          head,
          commands.length > 0 && !recorded(),
        );
        assertNotStopping(entry);
        if (!("kind" in result)) {
          // The owner may still publish it unreviewed, but not unchecked.
          if (commands.length === 0 || recorded()) return result;
          const checked = await fullChecks();
          if (checked === "restart") {
            prompt = undefined;
            continue;
          }
          if (checked && "fix" in checked) {
            await sendBack(checked.fix);
            continue;
          }
          return checked ?? result;
        }
        reviewed = result;
        await addEvidence(entry, reviewed);
      }
      const blocking = reviewed.findings.filter(
        (finding) => finding.severity === "blocking",
      );
      const { sessionId: reviewId } = reviewed;
      const suggestions = entry.task.suggestionAnswers?.some(
        (given) => given.review === reviewId,
      )
        ? []
        : reviewed.findings.filter(
            (finding) => finding.severity === "suggestion",
          );
      if (blocking.length > 0 && fixRounds < fixRoundLimit) {
        if (suggestions.length > 0) {
          asked = { review: reviewed.sessionId, head, suggestions };
        }
        await sendBack(
          reviewFixPrompt(entry.task, blocking, suggestions, commands),
        );
        continue;
      }
      // Written while it validated or was reviewed: not ready yet.
      const suggestionTurn =
        blocking.length === 0 &&
        suggestions.length > 0 &&
        !checkOnly &&
        !entry.suggestionTurnUsed;
      let steering = checkOnly ? undefined : await takeSteering(entry);
      if (steering === undefined && suggestionTurn) {
        entry.suggestionTurnUsed = true;
        suggestionsOnly = true;
        // It was approved: breaking something here must not fail the task
        // for having no round left to fix it.
        fixRoundLimit += 1;
        asked = { review: reviewId, head, suggestions };
        prompt = suggestionPrompt(entry.task, suggestions, commands);
        continue;
      }
      if (steering === undefined && commands.length > 0 && !recorded()) {
        const result = await fullChecks();
        if (result === "restart") {
          prompt = undefined;
          continue;
        }
        if (result && "fix" in result) {
          await sendBack(result.fix);
          continue;
        }
        if (result) return result;
        steering = checkOnly ? undefined : await takeSteering(entry);
      }
      if (steering !== undefined) {
        prompt = steering;
        continue;
      }
      return { state: "ready", openFindings: blocking.length };
    }
  };

  /**
   * Move an unpublished task's commits onto the latest base branch, so the
   * full checks and the pull request are about today's code. GitHub also
   * refuses a branch older than a change to the workflow files. The review
   * carries over when the change itself is the same. False when nothing
   * moved: up to date, or the commits do not apply (the pull request then
   * shows the conflict).
   */
  const updateBase = async (entry: LiveTask): Promise<boolean> => {
    const { task } = entry;
    const branch = task.resolvedBaseBranch;
    // This refusal says that the branch is not on GitHub, whatever happened
    // to earlier pushes. No other failure does.
    const lastPush = task.effects
      .filter((effect) => effect.kind === "push")
      .at(-1);
    if (
      !options.publisher ||
      !publishTarget(task).permission ||
      !task.baseCommit ||
      !branch ||
      branch === "HEAD" ||
      // Its branch is, or may be, on GitHub: that is never rewritten.
      task.publishedCommit ||
      task.pullRequest ||
      (lastPush &&
        !(
          lastPush.status === "failed" &&
          lastPush.error === WORKFLOW_PERMISSION_ERROR
        ))
    ) {
      return false;
    }
    let rebased;
    try {
      rebased = await workspaces.rebase(task, await baseSource(task, branch));
    } catch (error) {
      log(
        `Task ${task.id}: could not update from ${branch}: ${describe(error)}`,
      );
      return false;
    }
    assertNotStopping(entry);
    if (!rebased) return false;
    if ("conflict" in rebased) {
      log(
        `Task ${task.id}: its commits do not apply to the latest ${branch}: ${rebased.conflict}`,
      );
      return false;
    }
    const { baseCommit, headCommit, commits, samePatch } = rebased;
    try {
      // Without this on disk, a restart could not tell the base.
      await saveFirst(entry, { baseUpdate: { baseCommit, headCommit } });
    } catch (error) {
      log(
        `Task ${task.id}: not moved onto ${branch}, as that could not be recorded: ${describe(error)}`,
      );
      return false;
    }
    assertNotStopping(entry);
    await workspaces.moveBranch(task, headCommit);
    entry.baseMoved = true;
    entry.patchChanged ||= !samePatch;
    const { review: reviewed } = evidenceFor(task, task.headCommit);
    await save(entry, {
      baseCommit,
      headCommit,
      commits,
      baseUpdate: undefined,
      evidence: [
        ...entry.task.evidence,
        { kind: "implementation", commit: headCommit, at: now() },
        ...(reviewed && samePatch ? [{ ...reviewed, commit: headCommit }] : []),
      ],
    });
    log(`Task ${task.id}: moved onto ${branch} at ${baseCommit.slice(0, 12)}`);
    return true;
  };

  /** How to fetch a task's base: through the publisher, or its plain URL. */
  const baseSource = async (task: TaskRun, branch: string) => {
    const connection = await fetchConnection(task, task.repository);
    return connection && options.publisher
      ? { snapshot: publisherSnapshot(connection.id, task.repository, branch) }
      : {};
  };

  /**
   * Before a follow-up on a pull request, put the latest base in the clone:
   * the chat cannot fetch, and may be asked to resolve a conflict with it.
   */
  const fetchLatestBase = async (entry: LiveTask) => {
    const { task } = entry;
    const branch = task.resolvedBaseBranch;
    if (!task.pullRequest || !task.baseCommit || !branch || branch === "HEAD") {
      return;
    }
    try {
      const latestBase = await workspaces.fetchBase(
        task,
        await baseSource(task, branch),
      );
      await save(entry, { latestBase });
      await updateMergeBase(entry);
      entry.latestBase = "fetched";
    } catch (error) {
      entry.latestBase = "unavailable";
      log(
        `Task ${task.id}: could not fetch the latest ${branch}: ${describe(error)}`,
      );
    }
  };

  /**
   * Compare the task branch with where it last met the base, as GitHub does
   * for the pull request, so the review and the limits count neither what
   * others merged nor less than the pull request shows. Worked out from the
   * branch as it is each time: a turn may merge the base, or undo that. The
   * other side is a commit the server fetched, never one the chat names.
   */
  const updateMergeBase = async (entry: LiveTask) => {
    const { latestBase, baseCommit } = entry.task;
    if (!latestBase) return;
    const met = await workspaces.mergeBase(entry.task, latestBase);
    if (met !== baseCommit) await save(entry, { baseCommit: met });
  };

  /** The owner's message waiting for the chat, as its next prompt. */
  const takeSteering = async (entry: LiveTask) => {
    const pending = entry.task.pendingFollowUp;
    if (pending === undefined) return undefined;
    await save(entry, { pendingFollowUp: undefined });
    return followUpInstructionPrompt(entry.task, pending, entry.latestBase);
  };

  /** The repository's permission and connection, if it may publish. */
  const publishTarget = (task: TaskRun) => {
    const settings = options.repositories?.get(task.repository);
    const permission = settings?.publish;
    const connection = permission
      ? options.connections?.get(permission.connectionId)
      : undefined;
    return {
      validationCommands: settings?.validation ?? [],
      permission,
      connection,
    };
  };

  /**
   * The connection to fetch a repository with: the one it publishes with,
   * or else the one connection that can reach it; none for public ones.
   */
  const fetchConnection = async (task: TaskRun, repository: string) => {
    const permission = options.repositories?.get(repository)?.publish;
    const configured = permission
      ? options.connections?.get(permission.connectionId)
      : undefined;
    if (configured || !options.reachableConnection) return configured;
    const reachable = await options
      .reachableConnection(repository)
      .catch((error: unknown) => {
        log(
          `Task ${task.id}: could not look up a GitHub connection for ${repository}: ${describe(error)}`,
        );
        return undefined;
      });
    return reachable ? options.connections?.get(reachable) : undefined;
  };

  /** A base snapshot of `repository` fetched by the publisher. */
  const publisherSnapshot =
    (connectionId: string, repository: string, baseBranch?: string) =>
    (destination: string) => {
      const publisher = options.publisher!;
      return publisher
        .snapshot(
          {
            connectionId,
            repository,
            ...(baseBranch ? { baseBranch } : {}),
          },
          destination,
        )
        .catch((error: unknown) => {
          if (error instanceof PublisherRequestError) {
            throw new TaskWorkspaceError(error.code, error.detail);
          }
          throw error;
        });
    };

  /** Why this task cannot be published now, if it cannot. */
  const publishBlocker = (
    task: TaskRun,
    flags: { readonly automatic: boolean; readonly allowUnreviewed: boolean },
  ) =>
    publishProblem({
      task,
      ...publishTarget(task),
      publisherConfigured: options.publisher !== undefined,
      ...flags,
    });

  /** The permission this automatic attempt was started under still holds. */
  const mayFollowUp = (task: TaskRun) => {
    const settings = options.repositories?.get(task.repository);
    return (
      task.pullRequest !== undefined &&
      task.publishedCommit !== undefined &&
      followUpAccounts(settings) !== undefined &&
      settings?.followUp?.grantedAt === task.automaticFollowUp?.grantedAt
    );
  };

  /**
   * GitHub says the pull request was merged or closed while the follow-up
   * waited its turn. False when GitHub cannot be read: the publisher checks
   * again before it pushes.
   */
  const pullHasClosed = async (task: TaskRun): Promise<boolean> => {
    const { publisher } = options;
    if (!publisher || !task.connectionId || !task.pullRequest) return false;
    try {
      const { state } = await publisher.pullActivity(
        task.connectionId,
        task.repository,
        task.pullRequest.number,
        AbortSignal.any([
          closing.signal,
          AbortSignal.timeout(PULL_CHECK_TIMEOUT_MS),
        ]),
      );
      return state === "closed";
    } catch (error) {
      log(
        `Task ${task.id}: could not check its pull request before following up: ${describe(error)}`,
      );
      return false;
    }
  };

  /** Triage started it, and may still open its first pull request. */
  const mayOpenTriagePull = (task: TaskRun) =>
    task.triage !== undefined &&
    task.pullRequest === undefined &&
    !task.triage.plan &&
    (!task.triage.update || task.triage.review?.recommendation === "fix") &&
    triageGrantedAt(options.repositories?.get(task.repository), task.triage) ===
      task.triage.grantedAt;

  /** This run was not asked for by the owner, who reviews its pull request. */
  const startedItself = (task: TaskRun) =>
    task.automaticFollowUp?.running === true ||
    (task.triage !== undefined && task.pullRequest === undefined);

  /** The owner lets the Assistant comment on this task's pull request. */
  const mayReply = (task: TaskRun) => {
    const settings = options.repositories?.get(task.repository);
    return (
      followUpAccounts(settings) !== undefined &&
      settings?.followUp?.replies === true &&
      settings.publish?.connectionId === task.connectionId
    );
  };

  /** The task's waiting replies and, when allowed, those for `result`. */
  const withReplies = (
    task: TaskRun,
    result: FollowUpResult | undefined,
  ): Pick<TaskRun, "pullReplies"> =>
    result && mayReply(task)
      ? {
          pullReplies: [
            ...(task.pullReplies ?? []),
            ...pullReplies(task, result, now()),
          ],
        }
      : {};

  /** What a run's end leaves of its automatic follow-up, saved in one go. */
  const followUpEnd = (
    task: TaskRun,
    outcome: Outcome,
  ): Pick<TaskRun, "automaticFollowUp" | "pullReplies"> => {
    const after = followUpAfter(task, outcome);
    return {
      ...after,
      ...withReplies(
        task,
        followUpResult(task, outcome, after.automaticFollowUp?.stopped),
      ),
    };
  };

  const delivering = new Set<string>();
  const deliverPullReplies = async (
    taskId: string,
    stopped?: AbortSignal,
  ): Promise<void> => {
    const { publisher } = options;
    if (!publisher || delivering.has(taskId)) return;
    delivering.add(taskId);
    const signal = stopped
      ? AbortSignal.any([closing.signal, stopped])
      : closing.signal;
    const current = () => live.get(taskId)?.task ?? store.get(taskId);
    /** It is posted or given up. A run in progress keeps its own copy. */
    const settle = async (reply: PullReply, url?: string) => {
      const task = current();
      // Something is preparing its next record from the one before this.
      // Left waiting, the next call finds the comment already posted.
      if (!task || starting.has(taskId)) return;
      const waiting = task.pullReplies?.filter(({ key }) => key !== reply.key);
      const updated: TaskRun = {
        ...task,
        pullReplies: waiting?.length ? waiting : undefined,
        ...(url
          ? {
              effects: [
                ...task.effects,
                {
                  kind: "pull_comment",
                  commit: reply.commit,
                  status: "done",
                  at: now(),
                  url,
                },
              ],
            }
          : {}),
      };
      const entry = live.get(taskId);
      if (entry) entry.task = updated;
      // Not `changed`: the task's outcome is the same, and already told.
      await store.save(updated);
    };
    try {
      for (const reply of current()?.pullReplies ?? []) {
        const task = current();
        if (signal.aborted || !task) return;
        if (
          !mayReply(task) ||
          task.pullRequest?.number !== reply.pull ||
          task.connectionId !== reply.connectionId ||
          now() - reply.at > MAX_REPLY_AGE_MS
        ) {
          log(`Task ${taskId}: dropped a reply that may not be posted`);
          await settle(reply);
          continue;
        }
        try {
          const { key, body, thread } = reply;
          const { url } = await publisher.commentOnPull(
            reply.connectionId,
            {
              repository: task.repository,
              number: reply.pull,
              branch: task.branch,
              key,
              body,
              ...(thread === undefined ? {} : { thread }),
            },
            signal,
          );
          // Left waiting if this is lost: the publisher then finds it posted.
          if (signal.aborted) return;
          await settle(reply, url);
          log(`Task ${taskId}: commented on its pull request: ${url}`);
        } catch (error) {
          if (signal.aborted) return;
          log(
            `Task ${taskId}: could not comment on its pull request: ${describe(error)}`,
          );
          // In order: a later one may point at this one.
          if (
            !(error instanceof PublisherRequestError) ||
            !REPLY_TARGET_GONE.has(error.code)
          ) {
            return;
          }
          await settle(reply);
        }
      }
    } catch (error) {
      log(`Task ${taskId}: could not record a reply: ${describe(error)}`);
    } finally {
      delivering.delete(taskId);
    }
  };

  const updateEffect = (
    entry: LiveTask,
    intent: TaskEffectIntent,
    patch: Partial<TaskEffectIntent>,
  ): TaskEffectIntent[] =>
    entry.task.effects.map((effect) =>
      effect === intent ? { ...effect, ...patch } : effect,
    );

  /**
   * Push the head commit and open or update the draft pull request. The push
   * is recorded as intended first; the publisher looks before it acts, so
   * doing this again after a restart finds what is already there.
   */
  const publishTask = async (entry: LiveTask): Promise<Outcome> => {
    const task = entry.task;
    const stay = (error: string, errorDetail?: string): Outcome => ({
      state: "ready",
      error,
      ...(errorDetail ? { errorDetail } : {}),
      ...(task.openFindings !== undefined
        ? { openFindings: task.openFindings }
        : {}),
    });
    // Without the owner: only an approved commit, to the same pull request.
    const automatic = task.automaticFollowUp?.running === true;
    const triage =
      !automatic &&
      task.triage !== undefined &&
      (entry.mode === "work" || entry.triagePublish);
    const unattended = automatic || triage;
    const notAllowed = (current: TaskRun) =>
      automatic && !mayFollowUp(current)
        ? "follow_up_not_allowed"
        : triage && !mayOpenTriagePull(current)
          ? "triage_not_allowed"
          : undefined;
    const refused = notAllowed(task);
    if (refused) return stay(refused);
    const problem = publishBlocker(task, {
      automatic: unattended,
      allowUnreviewed: !unattended && entry.allowUnreviewed,
    });
    if (problem) return stay(problem.code, problem.detail);
    if (unattended && task.triage?.finding) {
      // Its type is only a model's claim: measure what the commit changes.
      let outside: string | undefined;
      try {
        outside = findingScopeProblem(
          [
            // In a clean-up, the bundle has them all.
            task.triage.finding,
            ...(task.triage.bundle ?? []).map(({ type }) => type),
          ],
          await workspaces.changes(task),
        );
      } catch (error) {
        return stay(errorCode(error), describe(error));
      }
      if (outside) return stay("finding_out_of_scope", outside);
    }
    const { permission, connection } = publishTarget(task);
    const commit = task.headCommit!;
    const intent: TaskEffectIntent = {
      kind: "push",
      commit,
      status: "intended",
      at: now(),
    };
    let sent = false;
    try {
      // On disk first: a branch that may be on GitHub is never rewritten.
      await saveFirst(entry, {
        state: "publishing",
        connectionId: permission!.connectionId,
        effects: [...task.effects, intent],
      });
      const messages = await workspaces.commitMessages(entry.task);
      // Stopped or withdrawn meanwhile: nothing has left yet. Await nothing
      // after this.
      assertNotStopping(entry);
      const withdrawn =
        notAllowed(entry.task) ??
        publishBlocker(entry.task, {
          automatic: unattended,
          allowUnreviewed: !unattended && entry.allowUnreviewed,
        })?.code;
      if (withdrawn) throw new HttpError(409, withdrawn);
      sent = true;
      const result = await options.publisher!.publish({
        connectionId: connection!.id,
        repository: task.repository,
        workspace: task.workspace,
        branch: task.branch,
        commit,
        baseBranch: task.resolvedBaseBranch ?? task.baseBranch ?? "main",
        title: pullRequestTitle(entry.task, messages),
        body: pullRequestBody(entry.task, messages),
        ...(automatic
          ? {
              update: {
                number: task.pullRequest!.number,
                head: task.publishedCommit!,
              },
            }
          : {}),
      });
      await save(entry, {
        effects: [
          ...updateEffect(entry, intent, { status: "done" }),
          {
            kind: "pull_request",
            commit,
            status: "done",
            at: now(),
            url: result.pullRequest.url,
          },
        ],
        pullRequest: {
          number: result.pullRequest.number,
          url: result.pullRequest.url,
        },
        publishedCommit: commit,
      });
      log(
        `Task ${task.id} published ${commit.slice(0, 12)} to ${task.branch}: ${result.pullRequest.url}`,
      );
      return { state: "published" };
    } catch (error) {
      const code =
        error instanceof PublisherRequestError ? error.code : errorCode(error);
      await save(entry, {
        effects: sent
          ? updateEffect(entry, intent, { status: "failed", error: code })
          : entry.task.effects.filter((effect) => effect !== intent),
      });
      return stay(
        code,
        error instanceof PublisherRequestError ? error.detail : undefined,
      );
    }
  };

  /** A finished task may be published without waiting for the owner. */
  const publishesItself = (task: TaskRun) =>
    (!task.manualPublishOnly ||
      task.automaticFollowUp?.running === true ||
      mayOpenTriagePull(task)) &&
    options.publisher !== undefined &&
    publishTarget(task).permission !== undefined &&
    !publishBlocker(task, { automatic: true, allowUnreviewed: false });

  /**
   * Publish; when GitHub refuses the branch because the base's workflow files
   * changed since it was made, move it onto the latest base, check it again
   * and publish once more. Asked only to publish, it changes no code: what
   * the checks or a new review find is for the owner.
   */
  const publishUpdated = async (entry: LiveTask): Promise<Outcome> => {
    const refused = await publishTask(entry);
    const { sessionId } = entry.task;
    if (
      refused.error !== WORKFLOW_PERMISSION_ERROR ||
      !sessionId ||
      entry.stopping
    ) {
      return refused;
    }
    const reviewOf = (task: TaskRun) =>
      evidenceFor(task, task.headCommit).review?.sessionId;
    const accepted = reviewOf(entry.task);
    entry.patchChanged = false;
    await save(entry, { state: "validating" });
    if (!(await updateBase(entry))) return refused;
    await options.projects.open(entry.task);
    const publishOnly = entry.mode === "publish";
    const checked = await work(entry, sessionId, undefined, publishOnly);
    if (entry.stopping) return checked;
    if (!publishOnly) {
      return checked.state === "ready" && publishesItself(entry.task)
        ? publishTask(entry)
        : checked;
    }
    // The owner's go-ahead covers the change and the findings they saw;
    // triage's permission covers whatever a review approves.
    const covered = entry.triagePublish
      ? checked.state === "ready" && !checked.openFindings
      : !entry.patchChanged &&
        (checked.state === "ready"
          ? !checked.openFindings ||
            (accepted !== undefined && reviewOf(entry.task) === accepted)
          : checked.state === "blocked_review" && entry.allowUnreviewed);
    return covered ? publishTask(entry) : checked;
  };

  const execute = async (entry: LiveTask): Promise<void> => {
    let final: Outcome;
    try {
      // Publishing acts through the publisher, not through a chat.
      if (entry.mode === "publish") {
        final = await publishUpdated(entry);
        return await finish(entry, final);
      }
      if (!options.ownerId()) throw new HttpError(409, "owner_missing");
      if (entry.task.automaticFollowUp?.running) {
        const closed =
          mayFollowUp(entry.task) && (await pullHasClosed(entry.task));
        assertNotStopping(entry);
        // Read again: the owner may have written meanwhile, making it theirs.
        const followUp = entry.task.automaticFollowUp;
        const dropped = !followUp?.running
          ? undefined
          : !mayFollowUp(entry.task)
            ? "follow_up_not_allowed"
            : closed
              ? "follow_up_pull_closed"
              : undefined;
        if (dropped) {
          // Withdrawn, or its pull request closed, while it waited its turn:
          // start nothing. A failure it was to retry has not been reported
          // yet.
          const failure = followUp?.failure;
          await save(entry, { pendingFollowUp: undefined });
          return await finish(entry, {
            state: failure === undefined ? "published" : "failed",
            error: dropped,
            ...(failure === undefined ? {} : { errorDetail: failure }),
          });
        }
      }
      if (entry.task.startedAt === undefined) {
        await save(entry, { startedAt: now() });
      }
      // No base commit yet: the clone was never made, or never finished.
      if (!entry.task.baseCommit || !(await workspaces.exists(entry.task))) {
        // Commits credit the connection the repository publishes with, or
        // else the one connection that can reach it.
        const connection = await fetchConnection(
          entry.task,
          entry.task.repository,
        );
        // Each reference is fetched with its own connection, if it has one.
        const referenceConnections = new Map<string, string>();
        for (const reference of entry.task.references ?? []) {
          const referenceConnection = await fetchConnection(
            entry.task,
            reference,
          );
          if (referenceConnection) {
            referenceConnections.set(reference, referenceConnection.id);
          }
        }
        await save(entry, {
          state: "preparing",
          sessionId: undefined,
          commits: [],
          connectionId: connection?.id,
        });
        const publisher = options.publisher;
        const task = entry.task;
        const prepared = await workspaces.prepare(task, {
          ...(connection
            ? {
                coAuthor: {
                  name: connection.commitName,
                  email: connection.commitEmail,
                },
              }
            : {}),
          // With a connection, the publisher fetches the base with its
          // token, so private repositories work and the token stays there.
          ...(connection && publisher
            ? {
                snapshot: publisherSnapshot(
                  connection.id,
                  task.repository,
                  task.baseBranch,
                ),
              }
            : {}),
          ...(publisher && referenceConnections.size > 0
            ? {
                referenceSnapshot: (reference: string) => {
                  const connectionId = referenceConnections.get(reference);
                  return connectionId
                    ? publisherSnapshot(connectionId, reference)
                    : undefined;
                },
              }
            : {}),
        });
        const update = task.triage?.update;
        if (update) {
          const head = await workspaces.fetchBranch(
            task,
            update.branch,
            connection && publisher
              ? {
                  snapshot: publisherSnapshot(
                    connection.id,
                    task.repository,
                    update.branch,
                  ),
                }
              : {},
          );
          await save(entry, {
            triage: { ...task.triage!, update: { ...update, head } },
          });
        }
        await save(entry, { ...prepared, headCommit: prepared.baseCommit });
      }
      assertNotStopping(entry);
      const { baseUpdate } = entry.task;
      if (baseUpdate) {
        // Cut short while its branch was being moved: did it happen? By the
        // base, as the commits on it may have been edited since.
        const moved = await workspaces.contains(
          entry.task,
          baseUpdate.baseCommit,
        );
        entry.baseMoved ||= moved;
        await save(entry, {
          ...(moved ? { baseCommit: baseUpdate.baseCommit } : {}),
          baseUpdate: undefined,
        });
      }
      await options.projects.open(entry.task);
      await save(entry, { state: "implementing" });

      let sessionId = entry.task.sessionId;
      let prompt: string | undefined;
      if (sessionId && entry.task.pendingFollowUp !== undefined) {
        // The owner's follow-up: sent once, then part of the task's history.
        await fetchLatestBase(entry);
        assertNotStopping(entry);
        // Read only now: the owner may have added to it meanwhile.
        prompt = await takeSteering(entry);
      } else if (sessionId) {
        // Resumed: work already accepted at HEAD goes straight to the checks.
        const inspection = await workspaces.inspect(entry.task);
        const accepted =
          !workProblem(entry.task, inspection) &&
          evidenceFor(entry.task, inspection.head).implementation !== undefined;
        prompt = accepted ? undefined : resumePrompt(entry.task);
      } else {
        const model = entry.task.model
          ? implementerModel(entry.task)
          : undefined;
        // A new chat starts autonomous: protected files still ask.
        ({ sessionId } = await onRunner(entry, () =>
          operations.createSession(entry.auth, entry.task.projectId, model),
        ));
        await save(entry, { sessionId });
        prompt = taskPrompt(entry.task);
      }
      final = await work(entry, sessionId, prompt);
      // Read now: an owner's message while it worked makes it theirs.
      const automatic = entry.task.automaticFollowUp?.running === true;
      if (
        automatic &&
        final.state === "ready" &&
        entry.task.headCommit === entry.task.publishedCommit
      ) {
        // Nothing to push: the owner reads why in the summary.
        final = { state: "published", error: "follow_up_no_change" };
      }
      // Ready, approved and permitted: publish without waiting for the owner.
      if (
        final.state === "ready" &&
        !entry.stopping &&
        publishesItself(entry.task)
      ) {
        final = await publishUpdated(entry);
      }
    } catch (error) {
      final = entry.stopping
        ? { state: entry.stopping.state, error: entry.stopping.reason }
        : {
            state: "failed",
            error: errorCode(error),
            ...(error instanceof TaskWorkspaceError && error.detail
              ? { errorDetail: error.detail }
              : isRunnerFailure(errorCode(error))
                ? { errorDetail: RUNNER_FAILURE_DETAIL }
                : {}),
          };
    }
    await finish(entry, final);
  };

  /** Record how a run ended. */
  const finish = async (entry: LiveTask, outcome: Outcome): Promise<void> => {
    let final = outcome;
    // Stopping wins over whatever the chat reported meanwhile, except a
    // publish that went through: that effect happened.
    if (entry.stopping && final.state !== "published") {
      final = { state: entry.stopping.state, error: entry.stopping.reason };
    }
    const sessionId = entry.task.sessionId;
    const errorDetail =
      final.errorDetail ??
      (sessionId &&
      (final.state === "failed" ||
        final.state === "blocked_auth" ||
        final.state === "blocked_quota")
        ? options.failureDetail?.(entry.task.projectId, sessionId)
        : undefined);
    if (live.get(entry.task.id) === entry) live.delete(entry.task.id);
    await save(entry, {
      state: final.state,
      ...followUpEnd(entry.task, final),
      finishedAt: now(),
      error: final.error,
      errorDetail,
      ...(final.openFindings !== undefined
        ? { openFindings: final.openFindings }
        : {}),
    });
    entry.controller.abort(new Error("task_finished"));
    log(
      `Task ${entry.task.id} ${final.state}${final.error ? ` (${final.error})` : ""}${errorDetail ? `: ${errorDetail}` : ""}`,
    );
    void deliverPullReplies(entry.task.id);
  };

  const stop = async (
    entry: LiveTask,
    reason: string,
    state: TaskState,
  ): Promise<void> => {
    if (!entry.stopping) {
      entry.stopping = { reason, state };
      const index = queue.indexOf(entry);
      if (index >= 0) {
        // Never started: nothing to cancel.
        queue.splice(index, 1);
        if (live.get(entry.task.id) === entry) live.delete(entry.task.id);
        await save(entry, {
          state,
          ...followUpEnd(entry.task, { state, error: reason }),
          error: reason,
          finishedAt: now(),
        });
        entry.controller.abort(new Error(reason));
        return;
      }
      const sessionId = entry.activeSessionId ?? entry.task.sessionId;
      const waiting = entry.endRestartWait;
      waiting?.();
      // Closing: the routes stop every turn themselves. Waiting to restart:
      // nothing runs, and asking would start a runner only to say so.
      if (sessionId && !waiting && reason !== "server_stopped") {
        await operations
          .cancel(entry.auth, entry.task.projectId, sessionId)
          .catch(() => undefined);
      }
      entry.endTurn?.({ state, error: reason });
    }
    await entry.done;
  };

  /**
   * Automatic follow-ups stop here; the change tells the owner. `answers`:
   * someone on the pull request is waiting for one.
   */
  const stopFollowUps = async (
    task: TaskRun,
    reason: FollowUpStop,
    answers: boolean,
  ) => {
    const followUp = task.automaticFollowUp;
    if (followUp?.stopped) return;
    const updated: TaskRun = {
      ...task,
      automaticFollowUp: {
        ...(followUp ?? { attempts: 0, handled: [] }),
        running: undefined,
        stopped: reason,
      },
      ...withReplies(task, answers ? reason : undefined),
      updatedAt: now(),
    };
    await store.save(updated);
    changed(updated);
    log(`Task ${task.id}: automatic follow-ups stopped (${reason})`);
  };

  const settleFollowUps = async (task: TaskRun) => {
    if (!retriesFollowUp(task)) return;
    const settled: TaskRun = {
      ...task,
      automaticFollowUp: { ...task.automaticFollowUp!, running: undefined },
      ...withReplies(task, "blocked"),
      updatedAt: now(),
    };
    await store.save(settled);
    changed(settled);
  };

  const requireTask = (taskId: string) => {
    const task = store.get(taskId);
    if (!task) throw new TaskInputError("task_not_found", 404);
    return task;
  };

  const runner: TaskRunner = {
    async start() {
      const at = now();
      for (const task of store.list()) {
        if (!isActiveTask(task)) continue;
        // Its push may or may not have happened. The next publish finds the
        // branch and pull request already there instead of repeating. For
        // manual-only tasks, wait for the owner to request that retry,
        // unless this was an automatic follow-up.
        if (
          task.state === "publishing" &&
          (!task.manualPublishOnly || task.automaticFollowUp?.running)
        ) {
          await enqueue(task, "publish");
          continue;
        }
        const state = task.state === "publishing" ? "ready" : "interrupted";
        const recovered: TaskRun = {
          ...task,
          state,
          ...followUpEnd(task, { state, error: "server_restarted" }),
          error: "server_restarted",
          finishedAt: at,
          updatedAt: at,
        };
        await store.save(recovered);
        // The last automatic attempt was cut short: the owner hears of it.
        if (recovered.automaticFollowUp?.stopped) changed(recovered);
        try {
          options.onTaskRecovered?.(recovered);
        } catch {
          // A broken listener must not stop the start.
        }
      }
    },
    async steer(taskId, instructions) {
      if (closed) throw new HttpError(503, "server_closing");
      const task = requireTask(taskId);
      const entry = live.get(taskId);
      const text = instructions.trim();
      if (!text) throw new TaskInputError("instructions_required");
      if (text.length > MAX_FOLLOW_UP_LENGTH) {
        throw new TaskInputError("instructions_too_long");
      }
      // Not working: the message continues it instead.
      // Nor while it is being pushed: that refuses it as busy.
      if (
        !entry ||
        entry.stopping ||
        entry.mode === "publish" ||
        entry.task.state === "publishing"
      ) {
        return runner.continueTask(taskId, text);
      }
      const at = now();
      const pending = entry.task.pendingFollowUp;
      await save(entry, {
        ...ownerDirected(entry.task),
        followUps: [
          ...(entry.task.followUps ?? []),
          { instructions: text, at },
        ].slice(-MAX_FOLLOW_UPS),
        // Several messages before the chat's turn ends arrive together.
        pendingFollowUp: pending ? `${pending}\n\n${text}` : text,
      });
      return requireTask(task.id);
    },
    async continueTask(taskId, instructions, extras = {}) {
      assertAdmitting();
      requireTask(taskId);
      const release = reserve(taskId);
      try {
        const task = requireTask(taskId);
        if (task.retired) throw new TaskInputError("task_retired", 409);
        if (task.state === "editing") {
          throw new TaskInputError("task_editing", 409);
        }
        if (!CONTINUABLE_STATES.has(task.state)) {
          throw new TaskInputError("task_not_continuable", 409);
        }
        // Without its chat and clone there is nothing to continue.
        if (!task.sessionId || !(await workspaces.exists(task))) {
          throw new TaskInputError("task_not_started", 409);
        }
        const text = instructions.trim();
        if (!text) throw new TaskInputError("instructions_required");
        if (text.length > MAX_FOLLOW_UP_LENGTH) {
          throw new TaskInputError("instructions_too_long");
        }
        const at = now();
        const updated: TaskRun = {
          ...task,
          ...ownerDirected(task),
          ...(extras.origin
            ? // The latest asker decides where it is shown.
              { origin: extras.origin, here: extras.here === true }
            : {}),
          followUps: [
            ...(task.followUps ?? []),
            { instructions: text, at },
          ].slice(-MAX_FOLLOW_UPS),
          pendingFollowUp: text,
          updatedAt: at,
        };
        await store.save(updated);
        return await enqueue(updated);
      } finally {
        release();
      }
    },
    async followUpPull(taskId, activity, recorded) {
      if (closed || paused() || live.has(taskId) || starting.has(taskId)) {
        return;
      }
      const release = reserve(taskId);
      try {
        const task = store.get(taskId);
        if (!task?.pullRequest || task.retired) return;
        const retry = retriesFollowUp(task);
        if (task.state !== "published" && !retry) return;
        const previous = task.automaticFollowUp;
        if (previous?.stopped) return;
        const settings = options.repositories?.get(task.repository);
        const accounts = followUpAccounts(settings);
        if (
          !accounts ||
          activity.state === "closed" ||
          (retry && !mayFollowUp(task))
        ) {
          return await settleFollowUps(task);
        }
        const head = pullHead(task, activity, now());
        const pending = pendingEvents(task, activity, recorded, accounts);
        const answers = retry || pending.length > 0;
        if (head === "moved") {
          return await stopFollowUps(task, "branch_moved", answers);
        }
        // Only the push was missing, or its answer was lost.
        const publishOnly =
          retry &&
          task.state === "ready" &&
          (pending.length === 0 || head === "unrecorded") &&
          task.headCommit !== task.publishedCommit &&
          !publishBlocker(task, { automatic: true, allowUnreviewed: false });
        if (head === "stale") return;
        if (head === "unrecorded" && !publishOnly) {
          return await stopFollowUps(task, "branch_moved", answers);
        }
        if (!retry && pending.length === 0) return;
        const attempts = (previous?.attempts ?? 0) + 1;
        if (attempts > MAX_AUTOMATIC_FOLLOW_UPS) {
          return await stopFollowUps(task, "attempt_limit", answers);
        }
        if (!task.sessionId || !(await workspaces.exists(task))) {
          return await stopFollowUps(task, "clone_changed", answers);
        }
        if (!retry) {
          const inspection = await workspaces.inspect(task);
          if (
            !inspection.clean ||
            inspection.branch !== task.branch ||
            inspection.head !== task.publishedCommit
          ) {
            return await stopFollowUps(task, "clone_changed", answers);
          }
        }
        const { events, evidence: quoted } = followUpEvidence(
          publishOnly ? [] : pending,
        );
        const evidence = [retry ? previous?.evidence : undefined, quoted]
          .filter(Boolean)
          .join("\n");
        const threads = new Set(retry ? previous?.threads : undefined);
        for (const { thread } of events) {
          if (thread !== undefined) threads.add(thread);
        }
        const label = followUpLabel(task.pullRequest.number, attempts, events);
        const at = now();
        const updated: TaskRun = {
          ...task,
          // Saved before the attempt starts, and as active, so a crash here
          // is an interrupted attempt: counted, and tried again.
          state: "queued",
          error: undefined,
          errorDetail: undefined,
          automaticFollowUp: {
            attempts,
            handled: [
              ...(previous?.handled ?? []),
              ...events.map((event) => event.key),
            ].slice(-MAX_HANDLED_EVENTS),
            running: true,
            threads: [...threads],
            elsewhere:
              (retry && previous?.elsewhere === true) ||
              events.some((event) => event.thread === undefined),
            evidence,
            grantedAt: settings?.followUp?.grantedAt,
            ...(retry
              ? { failure: task.errorDetail ?? task.error ?? task.state }
              : {}),
          },
          followUps: [
            ...(task.followUps ?? []),
            { instructions: label, at, automatic: true },
          ].slice(-MAX_FOLLOW_UPS),
          pendingFollowUp: publishOnly
            ? undefined
            : followUpInstructions(label, evidence),
          updatedAt: at,
        };
        await store.save(updated);
        log(`Task ${taskId}: ${label}`);
        await enqueue(updated, publishOnly ? "publish" : "work");
      } finally {
        release();
        void deliverPullReplies(taskId);
      }
    },
    async settleFollowUp(taskId) {
      if (closed || live.has(taskId) || starting.has(taskId)) return;
      const release = reserve(taskId);
      try {
        const task = store.get(taskId);
        if (task) await settleFollowUps(task);
      } finally {
        release();
        void deliverPullReplies(taskId);
      }
    },
    deliverPullReplies,
    async create(request, extras = {}) {
      assertAdmitting();
      const { improvementTaskId } = extras;
      if (
        improvementTaskId !== undefined &&
        (typeof improvementTaskId !== "string" ||
          !TASK_ID_PATTERN.test(improvementTaskId))
      ) {
        throw new TaskInputError("task_id_invalid");
      }
      const id = improvementTaskId ?? newTaskId();
      const at = now();
      const task: TaskRun = {
        ...request,
        ...(extras.origin ? { origin: extras.origin } : {}),
        ...(extras.origin && extras.here ? { here: true } : {}),
        id,
        manualPublishOnly: improvementTaskId === undefined ? undefined : true,
        ...(extras.triage ? { triage: { ...extras.triage } } : {}),
        projectId: taskProjectId(id),
        branch: taskBranchName(request.objective, id),
        workspace: workspaces.workspaceFor(id, request.repository),
        state: "queued",
        attempts: 0,
        evidence: [],
        effects: [],
        createdAt: at,
        updatedAt: at,
      };
      await store.create(task);
      return enqueue(task);
    },
    async stop(taskId) {
      requireTask(taskId);
      const entry = live.get(taskId);
      if (entry) await stop(entry, "stopped", "cancelled");
      return requireTask(taskId);
    },
    async resume(taskId, extras = {}) {
      assertAdmitting();
      const task = requireTask(taskId);
      if (live.has(taskId) || starting.has(taskId)) {
        throw new TaskInputError("task_busy", 409);
      }
      if (task.retired) throw new TaskInputError("task_retired", 409);
      if (task.state === "editing") {
        throw new TaskInputError("task_editing", 409);
      }
      if (!isResumableTask(task)) {
        throw new TaskInputError("task_not_resumable", 409);
      }
      // No await before this: enqueue marks the task live synchronously.
      return enqueue({
        ...task,
        ...ownerDirected(task),
        ...(extras.downloadRetry
          ? { downloadRetries: (task.downloadRetries ?? 0) + 1 }
          : {}),
      });
    },
    async retire(taskId) {
      // First: a deleted task's last turn may still be running.
      if (live.has(taskId) || starting.has(taskId)) return false;
      const task = store.get(taskId);
      if (!task) return true;
      if (!isOverTask(task)) return false;
      const release = reserve(taskId);
      try {
        // Again if it already is: an earlier write may have failed.
        await store.save({ ...task, retired: true, updatedAt: now() });
        return true;
      } finally {
        release();
      }
    },
    async takeOver(taskId) {
      const task = requireTask(taskId);
      if (task.retired) throw new TaskInputError("task_retired", 409);
      if (task.state === "editing") return task;
      // A continuation or hand back on its way in is not stopped mid-start.
      if (starting.has(taskId)) throw new TaskInputError("task_busy", 409);
      starting.add(taskId);
      try {
        // Without its chat and clone there is nothing to hand back to.
        if (!task.sessionId || !(await workspaces.exists(task))) {
          throw new TaskInputError("task_not_started", 409);
        }
        const entry = live.get(taskId);
        if (entry?.mode === "publish") {
          throw new TaskInputError("task_busy", 409);
        }
        if (entry) await stop(entry, "taken_over", "editing");
        const current = requireTask(taskId);
        const inspection = await workspaces.inspect(current);
        const at = now();
        const updated: TaskRun = {
          ...current,
          ...ownerDirected(current),
          state: "editing",
          error: "taken_over",
          takeover: { at, head: inspection.head },
          finishedAt: current.finishedAt ?? at,
          updatedAt: at,
        };
        await store.save(updated);
        changed(updated);
        log(`Task ${taskId} taken over in the editor`);
        return updated;
      } finally {
        starting.delete(taskId);
      }
    },
    async handBack(taskId, handBackOptions = {}) {
      assertAdmitting();
      const first = requireTask(taskId);
      if (first.state !== "editing") {
        throw new TaskInputError("task_not_editing", 409);
      }
      const release = reserve(taskId);
      try {
        const task = requireTask(taskId);
        const files = task.takeover
          ? await workspaces.changedSince(task, task.takeover.head)
          : [];
        const note = handBackPrompt(task, files, handBackOptions.idle === true);
        const at = now();
        const { takeover: _takeover, ...rest } = task;
        const updated: TaskRun = {
          ...rest,
          followUps: [
            ...(task.followUps ?? []),
            { instructions: note, at },
          ].slice(-MAX_FOLLOW_UPS),
          pendingFollowUp: note,
          updatedAt: at,
        };
        await store.save(updated);
        log(
          `Task ${taskId} handed back${handBackOptions.idle ? " (editor idle)" : ""}: ${files.length} file(s) changed`,
        );
        return await enqueue(updated);
      } finally {
        release();
      }
    },
    async publish(taskId, publishOptions = {}) {
      assertAdmitting();
      const task = requireTask(taskId);
      if (live.has(taskId) || starting.has(taskId)) {
        throw new TaskInputError("task_busy", 409);
      }
      const triage = publishOptions.triage === true;
      const allowUnreviewed =
        !triage && publishOptions.allowUnreviewed === true;
      if (triage && !mayOpenTriagePull(task)) {
        throw new TaskInputError("triage_not_allowed", 409);
      }
      const publishable =
        task.state === "ready" ||
        task.state === "published" ||
        (task.state === "blocked_review" && allowUnreviewed);
      if (!publishable) throw new TaskInputError("task_not_ready", 409);
      const problem = publishBlocker(task, {
        automatic: triage,
        allowUnreviewed,
      });
      if (problem) throw new TaskInputError(problem.code, 409);
      return enqueue(
        { ...task, ...ownerDirected(task) },
        "publish",
        allowUnreviewed,
        triage,
      );
    },
    async delete(taskId) {
      const task = requireTask(taskId);
      const entry = live.get(taskId);
      if (entry) await stop(entry, "task_deleted", "cancelled");
      const current = store.get(taskId) ?? task;
      await options.projects.close(current).catch((error: unknown) => {
        log(`Could not close task ${taskId}'s chat: ${describe(error)}`);
      });
      await workspaces.remove(current);
      await store.delete(taskId);
    },
    wake() {
      pump();
    },
    workingTasks() {
      return [...live.values()]
        .filter((entry) => !queue.includes(entry) && !entry.stopping)
        .map((entry) => entry.task);
    },
    async interruptWorking(reason) {
      const working = [...live.values()].filter(
        (entry) => !queue.includes(entry) && entry.mode !== "publish",
      );
      await Promise.all(
        working.map((entry) => stop(entry, reason, "interrupted")),
      );
      return working.map((entry) => entry.task);
    },
    async interruptAutomatic(reason) {
      const automatic = [...live.values()].filter(
        (entry) => entry.mode !== "publish" && isAutomaticTask(entry.task),
      );
      await Promise.all(
        automatic.map((entry) => stop(entry, reason, "interrupted")),
      );
      return automatic.map((entry) => entry.task);
    },
    async close() {
      closed = true;
      closing.abort();
      await Promise.all(
        [...live.values()].map((entry) =>
          // A publish in flight stays publishing, for the next start.
          stop(
            entry,
            "server_stopped",
            entry.task.state === "publishing" ? "publishing" : "interrupted",
          ),
        ),
      );
      await store.flush();
    },
  };
  return runner;
}

/** Working without the owner having asked: improvement work or a follow-up. */
export function isAutomaticTask(
  task: Pick<TaskRun, "automaticFollowUp" | "pullRequest" | "triage">,
): boolean {
  return (
    task.automaticFollowUp?.running === true ||
    // Once it has a pull request, only follow-ups are automatic.
    (task.triage !== undefined && !task.pullRequest)
  );
}

/** What an automatic attempt's end leaves: done, another try, or the owner. */
function followUpAfter(
  task: TaskRun,
  outcome: Outcome,
): Pick<TaskRun, "automaticFollowUp"> {
  const followUp = task.automaticFollowUp;
  if (!followUp) return {};
  if (outcome.state === "published") {
    const { attempts, handled } = followUp;
    return { automaticFollowUp: { attempts, handled } };
  }
  if (!followUp.running) return {};
  const stop = (
    stopped: FollowUpStop,
  ): { automaticFollowUp: AutomaticFollowUp } => ({
    automaticFollowUp: { ...followUp, running: undefined, stopped },
  });
  if (BRANCH_MOVED_ERRORS.has(outcome.error ?? "")) return stop("branch_moved");
  // It had its own restarts: another attempt would meet the same.
  if (isRunnerFailure(outcome.error)) return stop("runner_failed");
  // A stop by the owner, a sign-in or a limit is reported as what it is.
  const couldRetry = retriesFollowUp({
    ...task,
    state: outcome.state,
    error: outcome.error,
    automaticFollowUp: { ...followUp, attempts: 0 },
  });
  return couldRetry && followUp.attempts >= MAX_AUTOMATIC_FOLLOW_UPS
    ? stop("attempt_limit")
    : {};
}

/**
 * How an automatic follow-up ended, for its pull request. Undefined when
 * another attempt follows, the owner stopped or withdrew it, or the pull
 * request has closed.
 */
function followUpResult(
  task: TaskRun,
  outcome: Outcome,
  stopped: FollowUpStop | undefined,
): FollowUpResult | undefined {
  if (
    !task.automaticFollowUp?.running ||
    outcome.error === "follow_up_not_allowed" ||
    outcome.error === "follow_up_pull_closed"
  ) {
    return undefined;
  }
  if (stopped) return stopped;
  switch (outcome.state) {
    case "published":
      return outcome.error === "follow_up_no_change" ? "no_change" : "fixed";
    case "ready":
    case "failed":
    case "blocked_review":
    case "blocked_auth":
    case "blocked_quota":
      return retriesFollowUp({
        ...task,
        state: outcome.state,
        error: outcome.error,
      })
        ? undefined
        : "blocked";
    default:
      return undefined;
  }
}

/** Why the finished chat's work is not acceptable yet, if it is not. */
function workProblem(
  task: TaskRun,
  inspection: WorkspaceInspection,
):
  | "wrong_branch"
  | "uncommitted_changes"
  | "no_commits"
  | "no_plan"
  | "no_review"
  | undefined {
  // Whatever it tried in the clone is not for a pull request.
  if (task.triage?.plan && !task.triage.verdict && !task.pullRequest) {
    return "no_plan";
  }
  if (inspection.branch !== task.branch) return "wrong_branch";
  if (!inspection.clean) return "uncommitted_changes";
  if (inspection.commits.length === 0) return "no_commits";
  // Commits left from trying an update do not say that it needs a fix.
  if (task.triage?.update && !task.triage.review && !task.pullRequest) {
    return "no_review";
  }
  return undefined;
}

function sameCommands(
  validation: ValidationEvidence,
  commands: readonly string[],
): boolean {
  // A run that stopped early still ran the first failing command.
  const ran = validation.commands.map((result) => result.command);
  return validation.passed
    ? ran.length === commands.length &&
        ran.every((command, index) => command === commands[index])
    : ran.every((command, index) => command === commands[index]);
}

/** The publisher's code for a branch GitHub refuses over workflow files. */
const WORKFLOW_PERMISSION_ERROR = "workflow_permission";

/** Shell exit status for a command that is not installed. */
const COMMAND_NOT_FOUND_EXIT = 127;

/**
 * Why the failing check says nothing about the change: its program is not
 * installed where checks run, or it ran out of memory there.
 */
function setupProblem(
  validation: Pick<ValidationEvidence, "commands">,
): { readonly error: string; readonly errorDetail: string } | undefined {
  const failed = validation.commands.find((result) => result.exitCode !== 0);
  if (!failed) return undefined;
  const { command } = failed;
  const problem = (error: string, what: string, remedy: string) => ({
    error,
    errorDetail: [
      what,
      "This is a problem with the setup, not with the change, so it did not use a fix round.",
      remedy,
    ]
      .join(" ")
      .slice(0, 2_000),
  });
  if (failed.outOfMemory) {
    return problem(
      "validation_out_of_memory",
      `The check "${command}" failed after running out of memory where the server runs checks.`,
      "Give the command worker more memory (AGENTLINK_WORKER_MEMORY), or change this repository's checks to use less, then resume the task to run them again.",
    );
  }
  if (!failed.timedOut && failed.exitCode === COMMAND_NOT_FOUND_EXIT) {
    const program = command.trim().split(/\s+/)[0] ?? command;
    return problem(
      "validation_command_missing",
      `The check "${command}" can't run here: ${program} isn't installed where the server runs checks.`,
      `Install ${program} in the command worker, or change this repository's checks to a command that is available, then resume the task.`,
    );
  }
  return undefined;
}

export function describeValidation(validation: ValidationEvidence): string {
  const lines: string[] = [];
  for (const result of validation.commands) {
    const status = result.timedOut
      ? "timed out"
      : result.exitCode === 0
        ? "passed"
        : `failed (exit ${result.exitCode ?? "signal"})`;
    lines.push(`$ ${result.command} — ${status}`);
    if (result.exitCode !== 0 && result.outputTail.trim()) {
      lines.push(result.outputTail.trim().slice(-MAX_FEEDBACK_OUTPUT));
    }
  }
  if (validation.changedFiles) {
    lines.push(
      `The commands changed tracked files (now put back):\n${validation.changedFiles}`,
    );
  }
  return lines.join("\n");
}

export function taskPrompt(task: TaskRun): string {
  return [
    `You are working on a coding task in a fresh clone of ${task.repository}.`,
    "",
    "Objective:",
    task.objective,
    "",
    "Rules:",
    ...taskLayout(task),
    `- Change files only in the clone. It is on branch ${task.branch}, made from ${task.resolvedBaseBranch ?? task.baseBranch ?? "the default branch"} at ${task.baseCommit ?? "its latest commit"}.`,
    "- Make the change, then run the project's relevant tests or checks if you can.",
    `- Commit all of your work on ${task.branch} with clear commit messages. Do not create or switch branches, rebase, or push: the owner publishes the result.`,
    "- Your first commit's message becomes the pull request: its subject is the title and its body the description. Follow the repository's commit style, and in the body say what was wrong or missing and what changed, for a reader who has not seen this task. Leave out check results: the server adds them.",
    "- Finish with no uncommitted or untracked files: commit what belongs to the change and delete scratch files.",
    "- Wait for or stop every background command before you finish: the server checks the clone next.",
    "- After you finish, the server runs the repository's validation commands and another model reviews your commit; you may be asked to fix what they find.",
    "- End with a short summary of what changed and how you checked it.",
    ...triageRule(task),
  ].join("\n");
}

/** Triage may rightly change nothing, which the other rules do not expect. */
function triageRule(task: TaskRun): string[] {
  if (task.triage?.update) {
    return [
      "- End your final message with the JSON block the objective describes, whether or not you commit a fix. With no fix to commit, leave no commits: that is a finished task.",
    ];
  }
  if (task.triage?.plan) {
    return [
      "- This task only makes a plan: commit nothing, and end your final message with the JSON block the objective describes. That is a finished task.",
    ];
  }
  return task.triage
    ? [
        "- If you decide on no change, commit nothing and end with the JSON block the objective describes, instead of a commit and summary.",
        ...(task.triage.bundle
          ? [
              "- If you commit, end your summary with the JSON block that says what became of each numbered finding.",
            ]
          : []),
      ]
    : [];
}

/** A clean-up that changed nothing, in the words of its findings. */
function cleanupVerdict(
  outcomes: readonly BundleOutcome[] | undefined,
): TriageVerdict | undefined {
  // Without a commit, nothing can be done.
  if (!outcomes || outcomes.some(({ decision }) => decision === "done"))
    return undefined;
  return {
    decision: "decline",
    reason: outcomes
      .map(({ number, reason }) => `${number}. ${reason}`)
      .join(" ")
      .slice(0, 1_000),
  };
}

/** What the task's chat is told when the owner hands the folder back. */
export function handBackPrompt(
  task: Pick<TaskRun, "branch">,
  files: readonly string[],
  idle: boolean,
): string {
  return [
    idle
      ? "The owner took over your folder in the editor, and it was handed back after sitting idle."
      : "The owner took over your folder in the editor and has handed it back.",
    files.length === 0
      ? "They changed no files."
      : [
          "Files changed since they took over (committed or not):",
          ...files.map((file) => `- ${file}`),
          "",
          "Read these again before relying on what you remember of them.",
        ].join("\n"),
    `Keep the owner's changes, finish the task, and commit everything on ${task.branch} (their changes may be uncommitted).`,
  ].join("\n\n");
}

/** States a follow-up may start from: the task finished, one way or another. */
const CONTINUABLE_STATES: ReadonlySet<TaskState> = new Set<TaskState>([
  "ready",
  "published",
  "failed",
  "blocked_review",
  "blocked_auth",
  "blocked_quota",
  "cancelled",
  "interrupted",
]);

export function followUpInstructionPrompt(
  task: TaskRun,
  instructions: string,
  /** Whether the server could fetch the latest base for this run. */
  latestBase?: LiveTask["latestBase"],
): string {
  const branch = task.resolvedBaseBranch;
  return [
    task.automaticFollowUp?.running
      ? "GitHub reported problems with this task's pull request. The owner allows automatic fixes on the same clone and branch:"
      : "The owner has a follow-up for this task, on the same clone and branch:",
    "",
    instructions,
    "",
    "Rules:",
    ...taskLayout(task),
    `- Check the current state first (git status, git log ${task.baseCommit ? `${task.baseCommit.slice(0, 12)}..HEAD` : ""}), then make the change.`,
    `- Commit it on ${task.branch} with clear commit messages. Do not create or switch branches, rebase, amend or push: new commits update the same pull request.`,
    ...(latestBase === "fetched" && task.latestBase !== task.baseCommit
      ? [
          `- ${branch} has moved on since this branch was made. The server fetched its latest commit, ${task.latestBase}, into this clone (you cannot fetch). If the follow-up asks to update the branch or resolve a conflict with ${branch}, or the change needs it, run \`git merge ${task.latestBase}\` on ${task.branch}, resolve every conflict so that both sides' changes survive, and commit the merge. Otherwise do not merge it.`,
        ]
      : []),
    ...(latestBase === "unavailable"
      ? [
          `- The server could not fetch the latest ${branch}, so this clone may be behind it. Do not conclude from the clone that the pull request has no conflict: say that it could not be checked.`,
        ]
      : []),
    "- Finish with no uncommitted or untracked files, and end with a short summary of what changed and how you checked it.",
  ].join("\n");
}

function resumePrompt(task: TaskRun): string {
  return [
    "This task was stopped before it finished and has now been resumed.",
    ...taskLayout(task),
    `Check the current state of the clone (git status, git log ${task.baseCommit ? `${task.baseCommit.slice(0, 12)}..HEAD` : ""}), then continue the objective:`,
    task.objective,
    "",
    `As before: commit everything on ${task.branch}, leave no uncommitted or untracked files, and end with a short summary.`,
    ...triageRule(task),
  ].join("\n");
}

function validationFixPrompt(
  task: TaskRun,
  validation: ValidationEvidence,
): string {
  return [
    `The server ran the repository's validation commands on commit ${validation.commit.slice(0, 12)} and they did not pass:`,
    "",
    describeValidation(validation),
    "",
    `Fix the cause, run the failing command yourself to check, and commit the fix on ${task.branch}. Leave no uncommitted or untracked files, and end with a short summary.`,
  ].join("\n");
}

function baseMovedNote(task: TaskRun): string {
  return `Since your last message the server moved your commits onto the latest ${task.resolvedBaseBranch ?? "base branch"} (${task.baseCommit?.slice(0, 12) ?? "unknown"}), so their IDs and the files around them have changed. Look at the code again before you edit it.`;
}

function reviewFixPrompt(
  task: TaskRun,
  findings: readonly ReviewFinding[],
  suggestions: readonly ReviewFinding[],
  validation: readonly string[],
): string {
  return [
    "A reviewer on another model read your commit and found problems that block it:",
    "",
    ...findings.map(describeFinding),
    "",
    ...requiredChecks(validation),
    `Fix each one, or if you are sure a finding is wrong, explain why in your summary. Commit the fixes on ${task.branch}, leave no uncommitted or untracked files, and end with a short summary.`,
    ...(suggestions.length > 0
      ? [
          "",
          "The reviewer also made suggestions, which do not block it:",
          "",
          ...suggestionLines(suggestions),
        ]
      : []),
  ].join("\n");
}

/** An approved commit's suggestions, for the chat to act on or decline. */
function suggestionPrompt(
  task: TaskRun,
  suggestions: readonly ReviewFinding[],
  validation: readonly string[],
): string {
  return [
    "A reviewer on another model approved your commit and made suggestions.",
    `Commit any change on ${task.branch} and leave no uncommitted or untracked files. A new commit is checked and reviewed again, so change nothing if none is worth it.`,
    "",
    ...requiredChecks(validation),
    ...suggestionLines(suggestions),
  ].join("\n");
}

function requiredChecks(validation: readonly string[]): string[] {
  return validation.length > 0
    ? [
        "The repository owner's validation commands must keep passing, and they take precedence over a finding that conflicts with them:",
        ...validation.map((command) => `$ ${command}`),
        "",
      ]
    : [];
}

function followUpPrompt(
  task: TaskRun,
  problem: NonNullable<ReturnType<typeof workProblem>>,
  inspection: WorkspaceInspection,
): string {
  switch (problem) {
    case "wrong_branch":
      return `The task is not finished: the clone is on ${inspection.branch ?? "a detached HEAD"}, not ${task.branch}. Switch back to ${task.branch}, make sure your commits are on it, and leave a clean working tree.`;
    case "uncommitted_changes":
      return [
        "The task is not finished: the working tree has changes that are not committed.",
        "git status:",
        inspection.status,
        "",
        `Commit what belongs to the change on ${task.branch} and delete anything that does not, so git status is clean.`,
      ].join("\n");
    case "no_review":
      return "The task is not finished: your last message did not end with a valid review. End your next message with the JSON block the objective describes. Recommend `fix` only if the update needs the fix you committed.";
    case "no_plan":
      return `The task is not finished: it only makes a plan, and your last message did not end with a valid one. Commit nothing, and end your next message with exactly one fenced JSON block, as the objective describes: {"decision":"defer","reason":"the plan","question":"...","options":["...","..."]}, or {"decision":"covered" | "decline" | "hold","reason":"why"} if it is not worth it.`;
    case "no_commits":
      if (task.triage?.cleanup) {
        return `The task is not finished: ${task.branch} has no commits beyond the base, and your last message did not end with a valid decision about each finding. Either do at least one and commit it on ${task.branch}, or end your next message with exactly one fenced JSON block: {"findings":[{"number":1,"decision":"covered" | "decline" | "hold","reason":"why, in a plain sentence"}]}, with an entry for each.`;
      }
      if (task.triage?.update) {
        return `The task is not finished: ${task.branch} has no commits beyond the base, and your last message did not end with a valid review that says no fix is needed. Either commit the update with its fix on ${task.branch}, or recommend \`merge\`, \`check\` or \`hold\`. End your next message with the JSON block the objective describes.`;
      }
      if (task.triage) {
        return `The task is not finished: ${task.branch} has no commits beyond the base, and your last message did not end with a valid decision. Either make the change and commit it on ${task.branch}, or end your next message with exactly one fenced JSON block: {"decision":"covered" | "decline" | ${mayHold(task.triage) ? '"hold" | ' : ""}"investigate" | "defer","reason":"why, in one or two plain sentences"}. With "investigate" or "defer", add "question" and "options" as the objective describes.`;
      }
      return `The task is not finished: ${task.branch} has no commits beyond the base. Make the change and commit it on ${task.branch}. If you are sure no change is needed, explain why in one paragraph.`;
  }
}

/** Provider sign-in and limits are reported as blocked, not failed. */
function classifyFailure(result: TurnResult | undefined): Outcome {
  const error = result?.error;
  if (error?.category === "authentication") {
    return { state: "blocked_auth", error: error.code };
  }
  // The host's own step limit is not the provider refusing: the runner
  // continues it, and once that runs out the task fails (resumable).
  if (error?.code === TURN_LIMIT_ERROR) {
    return { state: "failed", error: TURN_LIMIT_ERROR };
  }
  if (error?.category === "rate_limit" || error?.category === "capacity") {
    return { state: "blocked_quota", error: error.code };
  }
  return { state: "failed", error: error?.code ?? "turn_failed" };
}

function errorCode(error: unknown): string {
  if (error instanceof HttpError) return error.code;
  if (error instanceof TaskWorkspaceError) return error.code;
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" && isRunnerFailure(code)
    ? code
    : "task_failed";
}

const RUNNER_FAILURE_DETAIL = `The container this task's chats run in failed, and starting it again ${MAX_RUNNER_RESTARTS} times did not help. Nothing is known to be wrong with the change itself.`;

/** The same message again, for a chat whose turn was lost with its runner. */
function afterRunnerFailure(
  message: string,
  role: "implement" | "review",
): string {
  return [
    role === "implement"
      ? "The environment you work in failed during your last turn and was started again. This chat may have nothing from that turn, but files it changed and commits it made are still in the clone: look at git status and git log first, and carry on from there. A command that was running then has ended; if one kind of search or command seems to have caused it, do it another way."
      : "The environment you work in failed during your last turn and was started again, so this chat may have nothing from that turn. If one kind of search or command seems to have caused it, do it another way.",
    "",
    message,
  ].join("\n");
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
