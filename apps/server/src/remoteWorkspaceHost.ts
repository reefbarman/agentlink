import type {
  AgentTurnEvent,
  AgentTurnInterjection,
  AgentTurnResult,
} from "@agentlink/core";
import type {
  WorkspaceBackgroundChange,
  WorkspaceHost,
} from "@agentlink/workspace-host";

import {
  RunnerUnreachableError,
  RunnerUnresponsiveError,
  isRunnerFailure,
  type RunnerHttpClient,
} from "./runnerProtocol.js";
import type { SessionApprovalMode } from "./SessionApprovalModes.js";
import type { RunnerEvent } from "./sessionRunner.js";
import type { AssistantWorkspaceHost } from "./workspaceRoutes.js";

/**
 * A workspace host in a session runner, behind the same interface as an
 * in-process one, so the routes, chat bridge, steering, approvals and Stop
 * work unchanged. The runner is started on first use and stopped once it
 * has been idle (no call, no running turn, no running background agent)
 * for `idleMs`; its sessions live on the control plane's disk, so starting
 * it again picks them up.
 *
 * A runner can also freeze: its process is there and its connections stay
 * open, but nothing answers. Its streams carry a keepalive every 15 seconds,
 * so one that has been silent for `silenceMs` and does not answer a health
 * check is given up on: what waits for it fails with `runner_unresponsive`,
 * its container is stopped, and the next use starts another.
 *
 * Interjections: the routes hand them to a running turn through a pull
 * callback; the adapter pulls them every `interjectionPollMs` and passes
 * them to the runner, whose turn takes them at its next break. What a turn
 * ends without taking is dropped there, exactly as in process: the chat
 * still has it queued and sends it next.
 */

export interface RemoteWorkspaceHost extends AssistantWorkspaceHost {
  /** Stop the runner (if running) and stop using it. */
  close(): Promise<void>;
}

export interface RemoteWorkspaceHostOptions {
  readonly client: RunnerHttpClient;
  /**
   * Start the runner (replacing any earlier one) and wait until it answers,
   * or give up waiting when `signal` aborts.
   */
  readonly start: (signal: AbortSignal) => Promise<void>;
  /** `failure`: the runner failed with this code, so its output matters. */
  readonly stop: (failure?: string) => Promise<void>;
  /** The session's mode, sent with every turn. */
  readonly approvalMode: (sessionId: string) => SessionApprovalMode;
  /**
   * Whether the session is a read-only reviewer, sent with every turn: its
   * commands run only when VS Code's read-only check clears them.
   */
  readonly reviewer?: (sessionId: string) => boolean;
  readonly onAgentApproval?: (request: {
    readonly parentSessionId: string;
    readonly childSessionId: string;
  }) => void;
  readonly onAgentChanged?: (change: WorkspaceBackgroundChange) => void;
  /** Why a turn failed, beyond its public error. */
  readonly onTurnFailure?: (sessionId: string, detail: string) => void;
  readonly idleMs?: number;
  /** How long a runner may stay silent before it counts as frozen. */
  readonly silenceMs?: number;
  /** How long a health check may take. */
  readonly probeMs?: number;
  readonly interjectionPollMs?: number;
  readonly log?: (line: string) => void;
  /**
   * The last session list and transcripts read from the runner, kept by
   * the control plane, so showing a finished task's chat does not start
   * its runner. Anything that changes a session still starts it.
   */
  readonly cache?: RemoteSessionCache;
}

export interface RemoteSessionCache {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
}

const SESSIONS_KEY = "sessions";
const sessionKey = (sessionId: string) => `session-${sessionId}`;
const MISSING = { missing: true } as const;
const isMissing = (copy: unknown) =>
  !!copy &&
  typeof copy === "object" &&
  (copy as { missing?: unknown }).missing === true &&
  Object.keys(copy).length === 1;
const sessionNotFound = () =>
  Object.assign(new Error("Session not found"), { code: "session_not_found" });
/** A session read mid-turn: only its runner can say how that ended. */
const isMidTurn = (hydration: unknown) => {
  const phase = (
    hydration as { record?: { runState?: { phase?: unknown } } } | undefined
  )?.record?.runState?.phase;
  return phase === "running" || phase === "resuming";
};

const DEFAULT_IDLE_MS = 10 * 60 * 1_000;
const DEFAULT_INTERJECTION_POLL_MS = 250;
const EVENTS_RETRY_MS = 1_000;
/** Four missed keepalives; longer than any work that blocks a healthy runner. */
const DEFAULT_SILENCE_MS = 60_000;
const DEFAULT_PROBE_MS = 10_000;
/** A runner heard from this recently is used without asking it first. */
const FRESH_MS = 2_000;

/** One started runner, from its start until it is stopped or given up on. */
interface Connection {
  /** Settles once it answers, or could not be started. */
  up: Promise<void>;
  started: boolean;
  /** When it last showed that it is working. */
  seen: number;
  /** Aborted when it is given up on; ends everything that waits for it. */
  readonly gone: AbortController;
  /** The health check under way, shared by everyone who wants one. */
  probe: Promise<Record<string, unknown> | undefined> | undefined;
}

/** The request failed because of the connection, not the runner's answer. */
const contactLost = (error: unknown) =>
  error instanceof RunnerUnreachableError ||
  error instanceof RunnerUnresponsiveError ||
  // How `fetch` reports a connection that breaks while a reply arrives.
  error instanceof TypeError;

/** Calls safe to send again after the runner could not be reached. */
const RETRYABLE = new Set([
  "listSessions",
  "readSession",
  "setSessionModel",
  "setSessionReasoningEffort",
  "cancel",
  "listBackgroundAgents",
  "readBackgroundAgentSession",
]);

export function createRemoteWorkspaceHost(
  options: RemoteWorkspaceHostOptions,
): RemoteWorkspaceHost {
  const { client } = options;
  const log = options.log ?? (() => undefined);
  const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
  const silenceMs = options.silenceMs ?? DEFAULT_SILENCE_MS;
  const probeMs = options.probeMs ?? DEFAULT_PROBE_MS;
  const background = new Set<string>();
  let current: Connection | undefined;
  /** Stops under way: a new runner must not start before they are done. */
  let halting: Promise<void> = Promise.resolve();
  let active = 0;
  let lastUse = Date.now();
  let closed = false;
  let idleTimer: ReturnType<typeof setInterval> | undefined;

  const follow = (connection: Connection) => {
    const { signal } = connection.gone;
    void (async () => {
      while (!signal.aborted) {
        try {
          for await (const line of client.stream("/events", {}, signal)) {
            connection.seen = Date.now();
            const event = line as unknown as RunnerEvent | { type: string };
            if (event.type === "agent_approval") {
              const approval = event as Extract<
                RunnerEvent,
                { type: "agent_approval" }
              >;
              background.add(approval.childSessionId);
              options.onAgentApproval?.({
                parentSessionId: approval.parentSessionId,
                childSessionId: approval.childSessionId,
              });
            } else if (event.type === "agent_changed") {
              const { change } = event as Extract<
                RunnerEvent,
                { type: "agent_changed" }
              >;
              background.add(change.childSessionId);
              options.onAgentChanged?.(change);
            }
          }
        } catch (error) {
          if (signal.aborted) return;
          log(`Runner events dropped: ${describe(error)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, EVENTS_RETRY_MS));
      }
    })();
  };

  /**
   * Stop using this runner; the next use starts another. Only this one: when
   * several calls fail together, a late one must not end the runner that an
   * earlier one has already started in its place.
   */
  const drop = (connection: Connection, error: unknown) => {
    connection.gone.abort(error);
    if (current === connection) current = undefined;
  };

  const halt = (failure?: string) => {
    halting = halting
      .then(() => options.stop(failure))
      .catch((error: unknown) => {
        log(`Could not stop a runner: ${describe(error)}`);
      });
    return halting;
  };

  /** It failed: stop its container too, which may still be busy. */
  const giveUp = (connection: Connection, error: unknown) => {
    if (connection.gone.signal.aborted) return;
    drop(connection, error);
    const code = (error as { code?: unknown } | undefined)?.code;
    void halt(
      typeof code === "string" && isRunnerFailure(code) ? code : undefined,
    );
  };

  /**
   * Its health, or undefined once it is given up on. One that is merely slow
   * to answer gets until `silenceMs`: long work can block it for a while, and
   * replacing it would end every turn it is running.
   */
  const health = (connection: Connection) => {
    connection.probe ??= (async () => {
      const { signal } = connection.gone;
      while (!signal.aborted) {
        const asked = Date.now();
        const timeout = AbortSignal.timeout(probeMs);
        try {
          const answer = await client.health(
            AbortSignal.any([timeout, signal]),
          );
          connection.seen = Date.now();
          return answer;
        } catch (error) {
          if (signal.aborted) break;
          if (!timeout.aborted) {
            // Nothing there, or something that is not our runner.
            log(`The runner is gone: ${describe(error)}`);
            giveUp(
              connection,
              error instanceof RunnerUnreachableError
                ? error
                : new RunnerUnreachableError(error),
            );
            break;
          }
          // It spoke on a stream meanwhile, so it is working.
          if (connection.seen > asked) return { busy: true };
          const silent = Date.now() - connection.seen;
          if (silent < silenceMs) continue;
          log(
            `The runner has not responded for ${Math.round(silent / 1_000)} seconds; stopping it`,
          );
          giveUp(connection, new RunnerUnresponsiveError());
        }
      }
      return undefined;
    })().finally(() => {
      connection.probe = undefined;
    });
    return connection.probe;
  };

  const connect = (reason: string): Connection => {
    const connection: Connection = {
      up: Promise.resolve(),
      started: false,
      seen: Date.now(),
      gone: new AbortController(),
      probe: undefined,
    };
    const { signal } = connection.gone;
    connection.up = (async () => {
      log(`Starting the runner for ${reason}`);
      await halting;
      signal.throwIfAborted();
      try {
        await options.start(signal);
      } catch (error) {
        throw Object.assign(new Error(describe(error), { cause: error }), {
          code: "runner_start_failed",
        });
      }
      // Closed while it was starting: `close` stops it.
      signal.throwIfAborted();
      connection.seen = Date.now();
      connection.started = true;
      follow(connection);
      // Learn which sessions are background children before anyone asks.
      const sessions = await client.call<
        Array<{ sessionId: string; background?: boolean }>
      >("/call", { method: "listSessions", args: [] }, signal);
      for (const session of sessions) {
        if (session.background) background.add(session.sessionId);
      }
    })().catch((error: unknown) => {
      giveUp(connection, error);
      throw error;
    });
    return connection;
  };

  /**
   * A runner that answers. `reason`: the call that needs it, for the log.
   */
  const ready = async (reason: string): Promise<Connection> => {
    for (;;) {
      if (closed) throw runnerClosed();
      const connection = (current ??= connect(reason));
      await connection.up;
      if (connection.gone.signal.aborted) continue;
      if (
        Date.now() - connection.seen < FRESH_MS ||
        (await health(connection))
      ) {
        return connection;
      }
    }
  };

  const watchTimer = setInterval(
    () => {
      const connection = current;
      if (connection?.started && Date.now() - connection.seen >= silenceMs) {
        void health(connection);
      }
    },
    Math.max(100, silenceMs / 4),
  );
  watchTimer.unref();

  const stopIfIdle = async () => {
    const connection = current;
    const idle = () => active === 0 && Date.now() - lastUse >= idleMs;
    if (!connection || !idle()) return;
    const answer = await health(connection);
    // Undefined: it did not answer, so it is being stopped already.
    if (!answer) return;
    if (answer.busy === true) {
      lastUse = Date.now();
      return;
    }
    if (idle()) giveUp(connection, runnerClosed());
  };
  idleTimer = setInterval(
    () => void stopIfIdle(),
    Math.max(1_000, Math.min(idleMs, 60_000)),
  );
  idleTimer.unref();

  const use = async <T>(run: () => Promise<T>): Promise<T> => {
    active += 1;
    lastUse = Date.now();
    try {
      return await run();
    } finally {
      active -= 1;
      lastUse = Date.now();
    }
  };

  const remember = (key: string, value: unknown) => {
    void options.cache?.write(key, value).catch((error: unknown) => {
      log(`Could not keep a copy of ${key}: ${describe(error)}`);
    });
  };
  /** From the copy while the runner is stopped, otherwise from the runner. */
  const cached = async <T>(
    key: string,
    load: () => Promise<T>,
    usable: (value: unknown) => boolean = () => true,
  ): Promise<T> => {
    if (!current && options.cache) {
      const copy = await options.cache.read(key).catch(() => undefined);
      if (isMissing(copy)) throw sessionNotFound();
      if (copy !== undefined && usable(copy)) return copy as T;
    }
    let value: T;
    try {
      value = await load();
    } catch (error) {
      // A session the runner does not have never appears later.
      if ((error as { code?: unknown }).code === "session_not_found") {
        remember(key, MISSING);
      }
      throw error;
    }
    remember(key, value);
    return value;
  };
  /** After a turn: keep the session's new state for later reads. */
  const refreshCopy = (sessionId: string, signal: AbortSignal) => {
    if (!options.cache || signal.aborted) return;
    void client
      .call("/call", { method: "readSession", args: [sessionId] }, signal)
      .then((value) => remember(sessionKey(sessionId), value))
      .catch(() => undefined);
  };

  const call = <T>(method: string, args: readonly unknown[]): Promise<T> =>
    use(async () => {
      const send = async () => {
        const connection = await ready(method);
        try {
          const value = await client.call<T>(
            "/call",
            { method, args },
            connection.gone.signal,
          );
          connection.seen = Date.now();
          return value;
        } catch (error) {
          if (!contactLost(error)) throw error;
          // Gives up on it unless only this request was lost.
          await health(connection);
          throw error instanceof TypeError
            ? new RunnerUnreachableError(error)
            : error;
        }
      };
      try {
        return await send();
      } catch (error) {
        if (!contactLost(error) || !RETRYABLE.has(method)) throw error;
        return await send();
      }
    });

  const turn = (
    path: "/turns/run" | "/turns/resume",
    sessionId: string,
    body: Record<string, unknown>,
    options_: {
      readonly signal?: AbortSignal;
      readonly onEvent?: (event: AgentTurnEvent) => void;
      readonly takeInterjections?: () => readonly AgentTurnInterjection[];
    },
  ): Promise<AgentTurnResult> =>
    use(async () => {
      const connection = await ready(
        path === "/turns/run" ? "a turn" : "an approval",
      );
      const { signal: gone } = connection.gone;
      const { signal, onEvent, takeInterjections } = options_;
      // Stopped while the runner was starting: it has no turn to cancel yet,
      // and must not get one.
      signal?.throwIfAborted();
      // Stop asks the runner to cancel, so the turn still reports its
      // cancelled result; dropping the request is the last resort.
      const request = new AbortController();
      const onAbort = () => {
        void client
          .call(
            "/turns/abort",
            {
              sessionId,
              ...(typeof signal?.reason === "string"
                ? { reason: signal.reason }
                : {}),
            },
            AbortSignal.any([AbortSignal.timeout(probeMs), gone]),
          )
          .catch(() => request.abort(signal?.reason));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      // The runner refuses messages until it has registered the turn, and a
      // poll can overtake the request that starts it: keep what it refused
      // and offer it again at the next poll. One request at a time, so
      // messages stay in order.
      let undelivered: readonly AgentTurnInterjection[] = [];
      let delivering = false;
      const poll = takeInterjections
        ? setInterval(() => {
            if (delivering) return;
            const batch = [...undelivered, ...takeInterjections()];
            undelivered = [];
            if (batch.length === 0) return;
            delivering = true;
            void client
              .call<{ readonly queued?: boolean }>(
                "/turns/interject",
                { sessionId, interjections: batch },
                gone,
              )
              .then((reply) => {
                if (reply.queued === false) undelivered = batch;
              })
              .catch((error: unknown) => {
                log(
                  `Could not pass a message to the runner: ${describe(error)}`,
                );
              })
              .finally(() => {
                delivering = false;
              });
          }, options.interjectionPollMs ?? DEFAULT_INTERJECTION_POLL_MS)
        : undefined;
      let result: AgentTurnResult | undefined;
      try {
        for await (const line of client.stream(
          path,
          {
            sessionId,
            approvalMode: options.approvalMode(sessionId),
            ...(options.reviewer?.(sessionId) ? { reviewer: true } : {}),
            ...body,
          },
          AbortSignal.any([request.signal, gone]),
        )) {
          connection.seen = Date.now();
          if (line.type === "event") {
            onEvent?.(line.event as AgentTurnEvent);
          } else if (line.type === "result") {
            if (typeof line.failureDetail === "string") {
              options.onTurnFailure?.(sessionId, line.failureDetail);
            }
            result = line.result as AgentTurnResult;
            // The turn is over: a connection that breaks now changes nothing.
            break;
          }
        }
        // The runner stopped mid-turn; its next start records the session
        // interrupted.
        if (!result) throw runnerLost();
        return result;
      } catch (error) {
        const lost = isRunnerLost(error) || error instanceof TypeError;
        // Gives up on it unless only this request was lost.
        if (lost || contactLost(error)) await health(connection);
        throw lost ? runnerLost(error) : error;
      } finally {
        if (poll) clearInterval(poll);
        signal?.removeEventListener("abort", onAbort);
        refreshCopy(sessionId, gone);
      }
    });

  return {
    isBackgroundSession: (sessionId) => background.has(sessionId),
    createSession: async (createOptions) => {
      const created = await call<{ sessionId: string }>("createSession", [
        createOptions ?? {},
      ]);
      // The list kept for a stopped runner must include it.
      if (options.cache) {
        void client
          .call("/call", { method: "listSessions", args: [] })
          .then((value) => remember(SESSIONS_KEY, value))
          .catch(() => undefined);
      }
      return created;
    },
    listSessions: async () => {
      const sessions = await cached(SESSIONS_KEY, () =>
        call<
          Array<
            Awaited<ReturnType<WorkspaceHost["listSessions"]>>[number] & {
              background?: boolean;
            }
          >
        >("listSessions", []),
      );
      return sessions.map(({ background: isBackground, ...session }) => {
        if (isBackground) background.add(session.sessionId);
        return session;
      });
    },
    readSession: async (sessionId) =>
      await cached(
        sessionKey(sessionId),
        () => call("readSession", [sessionId]),
        (copy) => !isMidTurn(copy),
      ),
    setSessionModel: async (sessionId, model) =>
      await call("setSessionModel", [sessionId, model]),
    setSessionReasoningEffort: async (sessionId, effort) =>
      await call("setSessionReasoningEffort", [sessionId, effort]),
    cancel: async (sessionId, reason) =>
      await call("cancel", [sessionId, reason]),
    listBackgroundAgents: async (sessionId) => {
      const agents = await call<
        ReturnType<WorkspaceHost["listBackgroundAgents"]>
      >("listBackgroundAgents", [sessionId]);
      for (const agent of agents) background.add(agent.childSessionId);
      return agents;
    },
    readBackgroundAgentSession: async (sessionId, childSessionId) =>
      await call("readBackgroundAgentSession", [sessionId, childSessionId]),
    steerBackgroundAgent: async (request) =>
      await call("steerBackgroundAgent", [request]),
    stopBackgroundAgent: async (request) =>
      await call("stopBackgroundAgent", [request]),
    respondToBackgroundApproval: async (request) =>
      await call("respondToBackgroundApproval", [request]),
    runTurn: async (sessionId, text, runOptions = {}) =>
      await turn("/turns/run", sessionId, { text }, runOptions),
    resumeInteraction: async (sessionId, decision, resumeOptions = {}) =>
      await turn(
        "/turns/resume",
        sessionId,
        {
          decision,
          ...(resumeOptions.expected
            ? { expected: resumeOptions.expected }
            : {}),
        },
        resumeOptions,
      ),
    async close() {
      if (closed) return;
      closed = true;
      if (idleTimer) clearInterval(idleTimer);
      idleTimer = undefined;
      clearInterval(watchTimer);
      const connection = current;
      if (connection) {
        drop(connection, runnerClosed());
        // One that is still starting must be there before it can be stopped.
        await connection.up.catch(() => undefined);
      }
      await halting;
      if (connection) await options.stop();
    },
  };
}

function runnerClosed(): Error {
  return Object.assign(new Error("runner_closed"), { code: "runner_closed" });
}

function runnerLost(cause?: unknown): Error {
  return isRunnerLost(cause)
    ? cause
    : Object.assign(new Error("runner_lost", { cause }), {
        code: "runner_lost",
      });
}

function isRunnerLost(error: unknown): error is Error {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === "runner_lost"
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
