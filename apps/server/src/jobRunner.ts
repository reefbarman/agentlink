import {
  sessionCapacityErrorCode,
  type AgentModelReference,
} from "@agentlink/core";
import type {
  CoreReasoningEffort,
  EmbeddedAgentTurnEvent,
} from "@agentlink/protocol";
import { randomUUID } from "node:crypto";

import type { AssistantServerAuth } from "./assistantServer.js";
import { HttpError } from "./httpJson.js";
import { latestOccurrence, nextOccurrence } from "./jobSchedule.js";
import {
  JobInputError,
  effectiveJobSessionMode,
  isActiveRun,
  type JobDefinition,
  type JobRun,
  type JobRunStatus,
  type JobRunUsage,
  type JobStore,
} from "./jobStore.js";
import type { SessionEventHub } from "./SessionEventHub.js";
import { TurnProgress, summarize, turnReply } from "./sessionProgress.js";
import type { AssistantSessionOperations } from "./workspaceRoutes.js";

/**
 * Runs scheduled jobs. Each job normally continues its own chat. The
 * runner starts each turn through the same session
 * operations as the HTTP API, acting as a job principal (the owner, with
 * the job as its device), then follows the session's events to record the
 * outcome. Runs need no browser and never widen authority: a pending
 * approval waits for the owner and expires; nothing is auto-approved.
 *
 * A run waiting for an approval is not working: its turn is suspended
 * durably by the engine. A restart or an upgrade leaves it waiting, and the
 * next start follows it again, so the owner can still answer it.
 */

const DEFAULT_MAX_CONCURRENT_RUNS = 2;
/** Missed occurrences older than this when the server returns are skipped. */
const DEFAULT_CATCH_UP_MS = 6 * 60 * 60 * 1_000;
/** How long a run waits for the owner to answer an approval. */
const DEFAULT_APPROVAL_TIMEOUT_MS = 12 * 60 * 60 * 1_000;
/** Timers re-check at least this often (clock changes, long sleeps). */
const MAX_TIMER_MS = 60 * 60 * 1_000;
/** A scheduled run starting later than this after its time is a catch-up. */
const LATE_RUN_MS = 60_000;

export interface JobRunnerOptions {
  readonly store: JobStore;
  readonly operations: AssistantSessionOperations;
  readonly events: SessionEventHub;
  /** The server's owner, whom every run acts for. */
  readonly ownerId: () => string | undefined;
  /** A configured model by `providerId/modelId`, if it is still available. */
  readonly resolveModel: (key: string) => AgentModelReference | undefined;
  /** The project's chat defaults, used when the job names no model. */
  readonly projectDefaults?: (projectId: string) => {
    readonly model?: AgentModelReference;
    readonly reasoningEffort?: CoreReasoningEffort;
  };
  /**
   * Every change of a run's record. `auth` is the run's principal, for
   * reading its chat.
   */
  readonly onRunChanged?: (change: {
    readonly run: JobRun;
    readonly job: JobDefinition;
    readonly auth: AssistantServerAuth;
    /** The message the run's chat starts with, once it has one. */
    readonly prompt?: string;
  }) => void;
  /**
   * Before a run's chat: decide whether it needs one. `finish` ends the run
   * here with no model call (a watch with nothing new); `prompt` replaces
   * the job's prompt. Either may add fields to the run's record.
   */
  readonly prepareRun?: (
    job: JobDefinition,
    run: JobRun,
    signal: AbortSignal,
  ) => Promise<RunPreparation | undefined>;
  /**
   * After a run's turn completed: fields to add to its final record, from
   * its final text (a watch's judgement).
   */
  readonly finishRun?: (
    job: JobDefinition,
    run: JobRun,
    text: string | undefined,
  ) => Promise<Partial<Pick<JobRun, "summary" | "watch" | "briefing">>>;
  /**
   * After a run's chat failed (not blocked, stopped or interrupted): fields
   * to add to its final record.
   */
  readonly failRun?: (
    job: JobDefinition,
    run: JobRun,
  ) => Promise<Partial<Pick<JobRun, "summary" | "watch">>>;
  /** A job was deleted: drop what else is kept for it. */
  readonly onJobDeleted?: (jobId: string) => void;
  /** A run a previous process left open, now recorded as interrupted. */
  readonly onRunRecovered?: (change: {
    readonly run: JobRun;
    readonly job: JobDefinition;
  }) => void;
  /** Evaluated at dequeue, never for manual starts or resumed approvals. */
  readonly sessionCapacityBlocked?: (projectId: string) => Promise<boolean>;
  readonly maxConcurrentRuns?: number;
  readonly catchUpMs?: number;
  readonly approvalTimeoutMs?: number;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
  /**
   * Why a run's chat failed, in words, when the host knows more than the
   * turn's public error code. Read once, when the run ends.
   */
  readonly failureDetail?: (
    projectId: string,
    sessionId: string,
  ) => string | undefined;
  /**
   * While true (the server is draining for an upgrade), schedules wait and
   * queued runs do not start; `runNow` is refused. Call `wake()` after.
   */
  readonly paused?: () => boolean;
  /**
   * While true for a job, its scheduled runs are passed over, leaving no
   * record; the next one after that runs as usual. `runNow` still works.
   */
  readonly held?: (jobId: string) => boolean;
}

export interface JobRunner {
  /** Close runs a previous process left open, catch up, start the timer. */
  start(): Promise<void>;
  /**
   * Apply a job's new definition: schedule it, or stop its run and clear
   * its next run when it was paused or deleted.
   */
  jobChanged(jobId: string): Promise<void>;
  /** Stop the job's queued or live run, if any. Call before deleting it. */
  stopJob(jobId: string, reason: string): Promise<void>;
  /** Run a job now; `job_busy` while one of its runs is still going. */
  runNow(jobId: string): Promise<JobRun>;
  /** After a pause: start queued runs and catch up on schedules. */
  wake(): void;
  /** Runs that are working (started, not finished, not waiting for you). */
  activeRuns(): ReadonlyArray<{
    readonly run: JobRun;
    readonly job: JobDefinition;
  }>;
  /**
   * Stop every working run, recorded `interrupted` with `reason`. Runs
   * waiting for an approval are left waiting.
   */
  interruptRuns(reason: string): Promise<JobRun[]>;
  close(): Promise<void>;
}

export type RunPreparation =
  | {
      readonly finish: {
        readonly status: "completed" | "failed";
        readonly summary?: string;
        readonly error?: string;
        readonly errorDetail?: string;
      };
      readonly record?: Partial<Pick<JobRun, "watch" | "briefing">>;
    }
  | {
      readonly prompt: string;
      readonly record?: Partial<Pick<JobRun, "watch" | "briefing">>;
    };

type TurnResult = Extract<
  EmbeddedAgentTurnEvent,
  { result: unknown }
>["result"];

interface Outcome {
  readonly status: JobRunStatus;
  readonly summary?: string;
  readonly error?: string;
  readonly errorDetail?: string;
  /** The turn's whole final text, for `finishRun`. */
  readonly text?: string;
}

interface LiveRun {
  run: JobRun;
  readonly job: JobDefinition;
  readonly controller: AbortController;
  /** Stop preparation without revoking the auth needed to cancel a turn. */
  preparation?: AbortController;
  readonly auth: AssistantServerAuth;
  /** Why the runner is stopping this run, once it is. */
  stopping:
    | { readonly reason: string; readonly status: JobRunStatus }
    | undefined;
  readonly finish: (outcome: Outcome) => void;
  readonly outcome: Promise<Outcome>;
  /** Settles once the run's record is final. */
  done: Promise<void> | undefined;
  /** Only cancel a turn this run actually started or recovered. */
  ownsTurn?: boolean;
  /** The message this run sent. */
  prompt?: string;
  /** Model use so far. */
  usage?: JobRunUsage;
}

export function createJobRunner(options: JobRunnerOptions): JobRunner {
  const { store, operations } = options;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const maxConcurrent =
    options.maxConcurrentRuns ?? DEFAULT_MAX_CONCURRENT_RUNS;
  const catchUpMs = options.catchUpMs ?? DEFAULT_CATCH_UP_MS;
  const approvalTimeoutMs =
    options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
  /** Queued or running, by job: at most one per job. */
  const live = new Map<string, LiveRun>();
  const queue: LiveRun[] = [];
  let running = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ticking: Promise<void> | undefined;
  let closed = false;

  const notifyRunChanged = (entry: LiveRun) => {
    try {
      options.onRunChanged?.({
        run: entry.run,
        job: store.get(entry.job.id) ?? entry.job,
        auth: entry.auth,
        ...(entry.prompt !== undefined ? { prompt: entry.prompt } : {}),
      });
    } catch {
      // A broken listener must not stop the run.
    }
  };

  const save = async (entry: LiveRun, patch: Partial<JobRun>) => {
    entry.run = { ...entry.run, ...patch, updatedAt: now() };
    await store.saveRun(entry.run).catch((error: unknown) => {
      log(`Could not record job run ${entry.run.runId}: ${describe(error)}`);
    });
    notifyRunChanged(entry);
  };

  /** The owner acting through this job, valid while the job exists. */
  const jobAuth = (
    job: JobDefinition,
    runId: string,
    ownerId: string,
    controller: AbortController,
  ): AssistantServerAuth => {
    const auth: AssistantServerAuth = {
      principal: { tenantId: "agentlink-server", subjectId: ownerId },
      session: {
        ownerId,
        sessionId: `job-run-${runId}`,
        deviceId: `job-${job.id}`,
        deviceLabel: `Job: ${job.name}`,
        createdAt: now(),
        expiresAt: Number.MAX_SAFE_INTEGER,
      },
      signal: controller.signal,
      async revalidate() {
        return {
          valid:
            !controller.signal.aborted &&
            store.get(job.id) !== undefined &&
            options.ownerId() === ownerId,
        };
      },
      detach: () => auth,
    };
    return auth;
  };

  const enqueue = async (
    job: JobDefinition,
    trigger: JobRun["trigger"],
    scheduledFor: number | undefined,
  ): Promise<JobRun> => {
    const runId = randomUUID();
    const created = now();
    const base: JobRun = {
      runId,
      jobId: job.id,
      projectId: job.projectId,
      trigger,
      ...(scheduledFor === undefined ? {} : { scheduledFor }),
      status: "queued",
      createdAt: created,
      updatedAt: created,
    };
    const controller = new AbortController();
    let finish!: (outcome: Outcome) => void;
    const outcome = new Promise<Outcome>((resolve) => {
      finish = resolve;
    });
    const entry: LiveRun = {
      run: base,
      job,
      controller,
      auth: jobAuth(job, runId, options.ownerId() ?? "", controller),
      stopping: undefined,
      finish,
      outcome,
      done: undefined,
    };
    live.set(job.id, entry);
    queue.push(entry);
    await save(entry, {});
    pump();
    return entry.run;
  };

  const skip = async (
    job: JobDefinition,
    reason: "overlap" | "missed",
    scheduledFor: number,
  ) => {
    const at = now();
    await store
      .saveRun({
        runId: randomUUID(),
        jobId: job.id,
        projectId: job.projectId,
        trigger: "schedule",
        scheduledFor,
        status: "skipped",
        error: reason,
        createdAt: at,
        updatedAt: at,
        finishedAt: at,
      })
      .catch(() => undefined);
    log(
      `Skipped job "${job.name}" (${reason === "overlap" ? "its previous run is still going" : "missed while the server was down"})`,
    );
  };

  const paused = options.paused ?? (() => false);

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
        if (live.get(entry.job.id) === entry) live.delete(entry.job.id);
        pump();
      });
    }
  };

  // Only the last chat belonging to this job is eligible. Never search older
  // chats after a deletion, project move or deliberate fresh run.
  const previousChat = async (
    entry: LiveRun,
    model: AgentModelReference | undefined,
    effort: CoreReasoningEffort | undefined,
  ) => {
    const { job, auth } = entry;
    if (effectiveJobSessionMode(job) === "fresh") return;
    const last = store.runs(job.id).find((run) => run.sessionId);
    if (
      !last?.sessionId ||
      last.projectId !== job.projectId ||
      // Pre-upgrade chats were private to one run, including any follow-ups.
      last.sessionMode !== "reuse" ||
      last.watch ||
      last.briefing
    )
      return;
    const chat = await operations
      .readSession(auth, job.projectId, last.sessionId)
      .catch((error: unknown) => {
        if (errorCode(error) === "session_not_found") return undefined;
        throw error;
      });
    if (!chat) return;
    if (chat.busy || chat.pendingApproval)
      throw new HttpError(409, "session_busy");
    // Don't change the owner's chat settings or carry context across an
    // approval boundary. A different configuration starts a new thread.
    if (
      chat.approvalMode !== job.approvalMode ||
      chat.reasoningEffort !== effort ||
      (model &&
        (chat.model.providerId !== model.providerId ||
          chat.model.modelId !== model.modelId))
    )
      return;
    return {
      sessionId: last.sessionId,
      historyLength: chat.messages.length,
      after: options.events.latestSequence(
        operations.sessionKey(job.projectId, last.sessionId),
      ),
    };
  };

  /**
   * Run a queued entry, or follow `resumed`: a run a previous process left
   * waiting for an approval, whose turn is still suspended.
   */
  const execute = async (
    entry: LiveRun,
    resumed?: { readonly sessionId: string; readonly waitedMs: number },
  ): Promise<void> => {
    const { job, auth } = entry;
    let final: Outcome | undefined;
    try {
      if (!options.ownerId()) throw new HttpError(409, "owner_missing");
      let sessionId: string | undefined;
      let prompt = job.prompt;
      if (resumed) {
        sessionId = resumed.sessionId;
      } else if (
        entry.run.trigger !== "manual" &&
        options.sessionCapacityBlocked &&
        (await options.sessionCapacityBlocked(job.projectId))
      ) {
        final = {
          status: "skipped",
          error: "session_capacity",
          errorDetail:
            "Not enough free disk space for scheduled runs. Check the session storage warning in the Inbox.",
        };
      } else {
        assertNotStopping(entry);
        await save(entry, {
          status: "running",
          startedAt: now(),
          title: runTitle(job, now()),
        });
        assertNotStopping(entry);
        entry.preparation = new AbortController();
        const prepared = await options.prepareRun?.(
          job,
          entry.run,
          entry.preparation.signal,
        );
        delete entry.preparation;
        assertNotStopping(entry);
        if (prepared?.record) await save(entry, prepared.record);
        if (prepared && "finish" in prepared) {
          final = prepared.finish;
        } else if (prepared) {
          prompt = prepared.prompt;
        }
      }
      if (!final && !sessionId) {
        entry.prompt = prompt;
        const model = job.model
          ? options.resolveModel(job.model)
          : options.projectDefaults?.(job.projectId).model;
        if (job.model && !model) {
          throw new HttpError(400, "model_not_available");
        }
        const reasoningEffort =
          job.reasoningEffort ??
          (job.model
            ? undefined
            : options.projectDefaults?.(job.projectId).reasoningEffort);
        assertNotStopping(entry);
        const previous = await previousChat(entry, model, reasoningEffort);
        sessionId = previous?.sessionId;
        assertNotStopping(entry);
        if (!sessionId) {
          ({ sessionId } = await operations.createSession(
            auth,
            job.projectId,
            model,
            reasoningEffort,
          ));
          if (job.approvalMode === "ask") {
            await operations.setApprovalMode(
              auth,
              job.projectId,
              sessionId,
              "ask",
            );
          }
        }
        await save(entry, {
          sessionId,
          sessionMode: effectiveJobSessionMode(job),
          ...(previous
            ? {
                continuation: {
                  after: previous.after,
                  historyLength: previous.historyLength,
                },
              }
            : {}),
        });
      }
      if (!final && sessionId) {
        final = await followTurn(entry, sessionId, prompt, resumed);
      }
    } catch (error) {
      const code = errorCode(error);
      final = entry.stopping
        ? { status: entry.stopping.status, error: entry.stopping.reason }
        : code === "session_busy" || code === "interaction_pending"
          ? {
              status: "skipped",
              error: "session_busy",
              errorDetail: "The job's chat is busy or waiting for approval.",
            }
          : { status: "failed", error: code };
    }
    await settle(entry, final ?? { status: "failed", error: "run_failed" });
  };

  /** Start (or keep following) the run's turn until it ends. */
  const followTurn = async (
    entry: LiveRun,
    sessionId: string,
    prompt: string,
    resumed:
      | { readonly sessionId: string; readonly waitedMs: number }
      | undefined,
  ): Promise<Outcome> => {
    const { job, auth } = entry;
    let unsubscribe: () => void = () => undefined;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const armExpiry = (ms: number) => {
      if (expiry) clearTimeout(expiry);
      expiry = setTimeout(
        () => {
          void stop(entry, "approval_expired", "cancelled");
        },
        Math.max(0, ms),
      );
      expiry.unref?.();
    };
    try {
      assertNotStopping(entry);

      const sessionKey = operations.sessionKey(job.projectId, sessionId);
      entry.ownsTurn = !!resumed;
      let result: TurnResult | undefined;
      const progress = new TurnProgress();
      const subscription = options.events.subscribe(
        sessionKey,
        options.events.latestSequence(sessionKey),
        ({ event }) => {
          if (!entry.ownsTurn) {
            if (
              event.kind !== "task" ||
              event.state !== "started" ||
              event.actor.deviceId !== auth.session.deviceId
            )
              return;
            entry.ownsTurn = true;
          }
          if (event.kind === "turn") {
            progress.observe(event.event);
            if ("result" in event.event) result = event.event.result;
            if (event.event.type === "usage.updated" && event.event.usage) {
              const usage = event.event.usage;
              entry.usage = {
                requests: (entry.usage?.requests ?? 0) + 1,
                inputTokens:
                  (entry.usage?.inputTokens ?? 0) +
                  usage.inputTokens +
                  (usage.cacheReadTokens ?? 0) +
                  (usage.cacheCreationTokens ?? 0),
                outputTokens:
                  (entry.usage?.outputTokens ?? 0) + usage.outputTokens,
              };
            }
            return;
          }
          if (event.kind !== "task" || entry.stopping) return;
          if (event.state === "started") {
            // The owner answered the approval: the run continues.
            if (entry.run.status === "awaiting_approval") {
              if (expiry) clearTimeout(expiry);
              expiry = undefined;
              void save(entry, { status: "running" });
            }
            return;
          }
          if (event.state === "failed" || event.status !== "suspended")
            entry.ownsTurn = false;
          if (event.state === "failed") {
            entry.finish({ status: "failed", error: event.error });
            return;
          }
          switch (event.status) {
            case "completed": {
              const closing = progress.finalStatus?.summary;
              const text = turnReply(result?.text, closing);
              entry.finish({
                status: "completed",
                ...(text ? { summary: summarize(text, closing), text } : {}),
              });
              return;
            }
            case "suspended":
              void save(entry, { status: "awaiting_approval" });
              armExpiry(approvalTimeoutMs);
              return;
            case "cancelled":
              entry.finish({ status: "cancelled", error: "cancelled" });
              return;
            case "failed":
              entry.finish(classifyFailure(result));
              return;
          }
        },
      );
      unsubscribe = () => subscription.unsubscribe();
      if (resumed) {
        armExpiry(approvalTimeoutMs - resumed.waitedMs);
        // Redisplay the approval without resetting the wait's start in updatedAt.
        notifyRunChanged(entry);
      } else {
        await operations.startTurn(auth, job.projectId, sessionId, prompt);
        // Stopped while the turn was starting: its cancel came too early.
        if (
          entry.ownsTurn &&
          entry.stopping &&
          entry.stopping.reason !== "server_stopped"
        ) {
          await operations
            .cancel(auth, job.projectId, sessionId)
            .catch(() => undefined);
        }
      }
      return await entry.outcome;
    } finally {
      unsubscribe();
      if (expiry) clearTimeout(expiry);
    }
  };

  /** Record a run's end (or leave a waiting run waiting). */
  const settle = async (entry: LiveRun, outcome: Outcome): Promise<void> => {
    const { job } = entry;
    let final = outcome;
    // Left waiting for its approval (the server is stopping): its record
    // stays `awaiting_approval` for the next start to follow.
    if (entry.stopping?.status === "awaiting_approval") {
      if (live.get(job.id) === entry) live.delete(job.id);
      entry.controller.abort(new Error("job_run_parked"));
      log(`Job "${job.name}" run still waits for your approval`);
      return;
    }
    // Stopping wins over whatever the session reported meanwhile.
    if (entry.stopping) {
      final = { status: entry.stopping.status, error: entry.stopping.reason };
    }
    const runSessionId = entry.run.sessionId;
    const errorDetail =
      final.errorDetail ??
      (runSessionId &&
      (final.status === "failed" ||
        final.status === "blocked_auth" ||
        final.status === "blocked_quota")
        ? options.failureDetail?.(job.projectId, runSessionId)
        : undefined);
    let finished: Partial<Pick<JobRun, "summary" | "watch" | "briefing">> = {};
    const finishing = !runSessionId
      ? undefined
      : final.status === "completed"
        ? options.finishRun?.(job, entry.run, final.text)
        : final.status === "failed"
          ? options.failRun?.(job, entry.run)
          : undefined;
    if (finishing) {
      finished = await finishing.catch((error: unknown) => {
        log(`Could not finish job run ${entry.run.runId}: ${describe(error)}`);
        return {};
      });
    }
    // Free the job before its final record: whoever sees that may run it.
    if (live.get(job.id) === entry) live.delete(job.id);
    await save(entry, {
      status: final.status,
      finishedAt: now(),
      ...(final.summary ? { summary: final.summary } : {}),
      ...(final.error ? { error: final.error } : {}),
      ...(errorDetail ? { errorDetail } : {}),
      ...(entry.usage ? { usage: entry.usage } : {}),
      ...(finished.summary ? { summary: summarize(finished.summary) } : {}),
      ...(finished.watch ? { watch: finished.watch } : {}),
      ...(finished.briefing ? { briefing: finished.briefing } : {}),
    });
    entry.controller.abort(new Error("job_run_finished"));
    log(
      `Job "${job.name}" run ${final.status}${final.error ? ` (${final.error})` : ""}${errorDetail ? `: ${errorDetail}` : ""}`,
    );
  };

  const stop = async (
    entry: LiveRun,
    reason: string,
    status: JobRunStatus,
  ): Promise<void> => {
    if (!entry.stopping) {
      entry.stopping = { reason, status };
      entry.preparation?.abort(new Error(reason));
      const index = queue.indexOf(entry);
      if (index >= 0) {
        // Never started: nothing to cancel.
        queue.splice(index, 1);
        if (live.get(entry.job.id) === entry) live.delete(entry.job.id);
        await save(entry, { status, error: reason, finishedAt: now() });
        entry.controller.abort(new Error(reason));
        return;
      }
      const sessionId = entry.run.sessionId;
      // Closing: the routes stop every turn themselves.
      if (sessionId && entry.ownsTurn && reason !== "server_stopped") {
        await operations
          .cancel(entry.auth, entry.job.projectId, sessionId)
          .catch(() => undefined);
      }
      entry.finish({ status, error: reason });
    }
    await entry.done;
  };

  /** Started and suspended on an approval: nothing of it is running. */
  const isWaiting = (entry: LiveRun) =>
    !queue.includes(entry) && entry.run.status === "awaiting_approval";

  /** Stop following a waiting run without ending it. */
  const park = (entry: LiveRun) =>
    stop(entry, "server_stopped", "awaiting_approval");

  /**
   * Follow a run a previous process left waiting for an approval, if its
   * turn is still suspended on one; otherwise it was interrupted.
   */
  const resumeWaiting = async (
    run: JobRun,
    job: JobDefinition,
  ): Promise<boolean> => {
    const ownerId = options.ownerId();
    if (!ownerId || !run.sessionId || live.has(job.id)) return false;
    const controller = new AbortController();
    const auth = jobAuth(job, run.runId, ownerId, controller);
    const read = await operations
      .readSession(auth, job.projectId, run.sessionId)
      .catch(() => undefined);
    if (!read?.pendingApproval) return false;
    let finish!: (outcome: Outcome) => void;
    const outcome = new Promise<Outcome>((resolve) => {
      finish = resolve;
    });
    const entry: LiveRun = {
      run,
      job,
      controller,
      auth,
      stopping: undefined,
      finish,
      outcome,
      done: undefined,
    };
    live.set(job.id, entry);
    running += 1;
    entry.done = execute(entry, {
      sessionId: run.sessionId,
      waitedMs: Math.max(0, now() - run.updatedAt),
    }).finally(() => {
      running -= 1;
      if (live.get(entry.job.id) === entry) live.delete(entry.job.id);
      pump();
    });
    log(`Job "${job.name}" run waits for your approval again`);
    return true;
  };

  const assertNotStopping = (entry: LiveRun) => {
    if (entry.stopping) throw new HttpError(409, entry.stopping.reason);
  };

  /** Start every job that is due; coalesce missed occurrences into one. */
  const tick = (): Promise<void> => {
    // Cleared in `finally`, which runs after this assignment even when
    // nothing is due and the check finishes without waiting.
    ticking ??= checkDueJobs().finally(() => {
      ticking = undefined;
      arm();
    });
    return ticking;
  };

  const checkDueJobs = async (): Promise<void> => {
    // Due runs wait for `wake()`; one missed for longer than the catch-up
    // window is then recorded missed, as after a restart.
    if (paused()) return;
    try {
      const at = now();
      for (const { id } of store.list()) {
        if (closed) return;
        // Earlier saves may have yielded to a pause, deletion or edit.
        const due = store.get(id);
        if (!due?.enabled || due.nextRunAt === undefined || due.nextRunAt > at)
          continue;
        const latest =
          latestOccurrence(due.schedule, at, due.scheduledFrom) ??
          due.nextRunAt;
        const next = nextOccurrence(due.schedule, at, due.scheduledFrom);
        await store.setNextRunAt(id, next);
        // Keep unrelated edits, but only run the occurrence we advanced.
        const job = store.get(id);
        if (
          !job?.enabled ||
          job.nextRunAt !== next ||
          job.scheduledFrom !== due.scheduledFrom ||
          JSON.stringify(job.schedule) !== JSON.stringify(due.schedule)
        )
          continue;
        if (options.held?.(job.id)) {
          log(`Passed over job "${job.name}" (automatic work is paused)`);
        } else if (at - latest > catchUpMs) {
          await skip(job, "missed", latest);
        } else if (live.has(job.id)) {
          await skip(job, "overlap", latest);
        } else {
          await enqueue(
            job,
            at - due.nextRunAt > LATE_RUN_MS ? "catch_up" : "schedule",
            latest,
          );
        }
      }
    } catch (error) {
      log(`Scheduled jobs check failed: ${describe(error)}`);
    }
  };

  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (closed || paused()) return;
    let due: number | undefined;
    for (const job of store.list()) {
      if (!job.enabled || job.nextRunAt === undefined) continue;
      if (due === undefined || job.nextRunAt < due) due = job.nextRunAt;
    }
    if (due === undefined) return;
    const delay = Math.min(Math.max(0, due - now()), MAX_TIMER_MS);
    timer = setTimeout(() => void tick(), delay);
    timer.unref?.();
  };

  const schedule = async (job: JobDefinition) => {
    if (job.enabled && job.nextRunAt === undefined) {
      await store.setNextRunAt(
        job.id,
        nextOccurrence(job.schedule, now(), job.scheduledFrom),
      );
    } else if (!job.enabled && job.nextRunAt !== undefined) {
      await store.setNextRunAt(job.id, undefined);
    }
  };

  return {
    async start() {
      const at = now();
      for (const job of store.list()) {
        for (const run of store.runs(job.id)) {
          if (!isActiveRun(run)) continue;
          if (
            run.status === "awaiting_approval" &&
            job.enabled &&
            (await resumeWaiting(run, job))
          ) {
            continue;
          }
          // Its chat is kept; it is never re-run automatically.
          const interrupted: JobRun = {
            ...run,
            status: "interrupted",
            error: "server_restarted",
            finishedAt: at,
            updatedAt: at,
          };
          await store.saveRun(interrupted);
          try {
            options.onRunRecovered?.({ run: interrupted, job });
          } catch {
            // A broken listener must not stop the start.
          }
        }
        await schedule(job);
      }
      await tick();
    },
    async jobChanged(jobId) {
      const job = store.get(jobId);
      if (!job || !job.enabled) {
        const entry = live.get(jobId);
        if (entry) {
          await stop(entry, job ? "job_paused" : "job_deleted", "cancelled");
        }
      }
      if (!job) {
        try {
          options.onJobDeleted?.(jobId);
        } catch {
          // A broken listener must not stop the change.
        }
      }
      if (job) await schedule(job);
      arm();
    },
    async stopJob(jobId, reason) {
      const entry = live.get(jobId);
      if (entry) await stop(entry, reason, "cancelled");
    },
    async runNow(jobId) {
      if (closed) throw new HttpError(503, "server_closing");
      if (paused()) throw new HttpError(503, "maintenance");
      const job = store.get(jobId);
      if (!job) throw new JobInputError("job_not_found");
      if (live.has(jobId)) throw new JobInputError("job_busy");
      return enqueue(job, "manual", undefined);
    },
    wake() {
      if (closed || paused()) return;
      pump();
      void tick();
    },
    activeRuns() {
      return [...live.values()]
        .filter(
          (entry) =>
            !queue.includes(entry) && !entry.stopping && !isWaiting(entry),
        )
        .map((entry) => ({ run: entry.run, job: entry.job }));
    },
    async interruptRuns(reason) {
      const started = [...live.values()].filter(
        (entry) => !queue.includes(entry) && !isWaiting(entry),
      );
      await Promise.all(
        started.map((entry) => stop(entry, reason, "interrupted")),
      );
      return started.map((entry) => entry.run);
    },
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      await ticking;
      await Promise.all(
        [...live.values()].map((entry) =>
          isWaiting(entry)
            ? park(entry)
            : stop(entry, "server_stopped", "interrupted"),
        ),
      );
      await store.flush();
    },
  };
}

/** Provider sign-in and limits are reported as blocked, not failed. */
function classifyFailure(result: TurnResult | undefined): Outcome {
  const error = result?.error;
  if (error?.category === "authentication") {
    return { status: "blocked_auth", error: error.code };
  }
  if (error?.category === "rate_limit" || error?.category === "capacity") {
    return { status: "blocked_quota", error: error.code };
  }
  return { status: "failed", error: error?.code ?? "turn_failed" };
}

function runTitle(job: JobDefinition, at: number): string {
  const timeZone =
    job.schedule.kind === "interval" ? undefined : job.schedule.timeZone;
  const when = new Intl.DateTimeFormat("en-GB", {
    ...(timeZone ? { timeZone } : {}),
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
  return `${job.name} · ${when}`;
}

function errorCode(error: unknown): string {
  if (error instanceof HttpError || error instanceof JobInputError) {
    return error.code;
  }
  return sessionCapacityErrorCode(error) ?? "run_failed";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
