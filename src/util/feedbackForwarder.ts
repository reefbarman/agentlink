import {
  feedbackStates,
  isFeedbackPullRequest,
  type FeedbackDecision,
  type FeedbackStatus,
} from "@agentlink/protocol/sidebar-transport";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { isIPv4 } from "node:net";
import * as path from "node:path";
import {
  submitWithNode,
  statusLimit,
  type FeedbackNode,
} from "./feedbackNode.js";
import { feedbackPayload, type FeedbackPayload } from "./feedbackPayload.js";
import {
  deleteFeedback,
  readFeedback,
  FeedbackLookupError,
  onFeedbackSaved,
  readAllFeedbackContent,
  readFeedbackContent,
  type FeedbackFullContent,
} from "./feedbackStore.js";

export interface FeedbackDestination {
  origin: string;
  token: string;
  ca?: string;
  queueId: string;
  node?: FeedbackNode;
  lanHttp?: true;
  /** Also send reports recorded in other projects, and look up their status. */
  allProjects?: true;
}

export function feedbackOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          isIPv4(url.hostname) &&
          /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(
            url.hostname,
          ) &&
          (value === url.origin || value === `${url.origin}/`))) &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    )
      return url.origin;
  } catch {
    /* Invalid input. */
  }
  return undefined;
}

// Never pass through a raw error, including arbitrary provider error codes.
function connectionFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (typeof code === "string") {
    if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY|ISSUER/.test(code))
      return "TLS certificate or handshake";
    switch (code) {
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return "DNS lookup";
      case "ABORT_ERR":
      case "ETIMEDOUT":
        return "timeout or cancellation";
      case "ECONNREFUSED":
        return "connection refused";
      case "ECONNRESET":
        return "connection reset";
      case "EHOSTUNREACH":
      case "ENETUNREACH":
        return "network unreachable";
    }
  }
  return "network request";
}

class DeliveryFailure extends Error {}

// No redirects, browser cookies, shared auth, or response body in errors/logs.
export function postFeedback(
  destination: FeedbackDestination,
  payload: FeedbackPayload,
  signal: AbortSignal,
): Promise<boolean | "rejected"> {
  return post(destination, payload, signal).then((result) =>
    result === "rejected" ? result : result === true,
  );
}

type Query = { ids: string[] };
const INTAKE_PATH = "/api/feedback";
const STATUS_PATH = "/api/feedback/status";
const DECISIONS_PATH = "/api/feedback/decisions";
const ANSWER_PATH = "/api/feedback/answer";

/** Send to a decision route. An older Assistant or relay has none. */
export type AskAssistant = (
  destination: FeedbackDestination,
  path: typeof DECISIONS_PATH | typeof ANSWER_PATH,
  body: object,
  signal: AbortSignal,
) => Promise<boolean | string>;
const ask: AskAssistant = (destination, path, body, signal) =>
  post(destination, body, signal, path);

function post(
  destination: FeedbackDestination,
  payload: FeedbackPayload | Query | object,
  signal: AbortSignal,
  path = "ids" in payload ? STATUS_PATH : INTAKE_PATH,
): Promise<boolean | string> {
  // Everything but a report gets its answer back as text.
  const status = path !== INTAKE_PATH;
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const lan = destination.origin.startsWith("http:");
    if (
      feedbackOrigin(destination.origin) !== destination.origin ||
      (lan && (!destination.lanHttp || destination.ca || destination.node))
    ) {
      reject(new DeliveryFailure("invalid destination"));
      return;
    }
    const request = (lan ? http : https).request(
      new URL(path, destination.origin),
      {
        method: "POST",
        signal,
        agent: false,
        rejectUnauthorized: true,
        ...(destination.ca ? { ca: destination.ca } : {}),
        headers: {
          authorization: `Bearer ${destination.token}`,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (response) => {
        response.on("error", () => resolve(false));
        if (response.statusCode !== 200) {
          const invalid = [400, 413, 422].includes(response.statusCode ?? 0);
          // Older Assistants reject missing Origin before routing unknown paths.
          if (
            status &&
            (response.statusCode === 403 || response.statusCode === 404)
          )
            resolve("unsupported");
          else if (!status && invalid) resolve("rejected");
          else reject(new DeliveryFailure(`HTTP ${response.statusCode ?? 0}`));
          response.destroy();
          return;
        }
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > (status ? statusLimit : 1024)) {
            response.destroy();
            resolve(false);
          }
        });
        response.on("end", () => {
          try {
            resolve(
              response.complete &&
                (status
                  ? text
                  : "id" in payload && JSON.parse(text)?.id === payload.id),
            );
          } catch {
            resolve(false);
          }
        });
        response.on("close", () => resolve(false));
      },
    );
    request.on("error", reject);
    request.end(body);
  });
}

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

/** Marker content for a report the user picked, whatever project it is from. */
const CHOSEN = "chosen";
/** The same, for one queued only because all projects are forwarded. */
const OTHER_PROJECT = "other-project";

/** What would be sent for a report: the verified original, filtered. */
function outboundReport(full: FeedbackFullContent, projectId?: string) {
  const { record, content, content_status } = full;
  if (
    content_status !== "complete" ||
    content.id !== record.id ||
    (projectId !== undefined && content.workspace !== projectId)
  )
    return undefined;
  // The verified overflow body supersedes the local list preview.
  return feedbackPayload({
    ...record,
    ...content,
    content_capture: undefined,
    content_status,
  });
}

export interface SendableFeedback {
  payload: FeedbackPayload;
  timestamp: string;
  /** Recorded in the folder that forwards. */
  local: boolean;
}

/** Reports that can be sent, newest first, exactly as they would be sent. */
export function sendableFeedback(projectId: string): SendableFeedback[] {
  return readAllFeedbackContent()
    .flatMap((full) => {
      const { id, timestamp, workspace } = full.record;
      const payload = uuid.test(id) ? outboundReport(full) : undefined;
      return payload
        ? [{ payload, timestamp, local: workspace === projectId }]
        : [];
    })
    .reverse();
}

const statuses = new Map<string, FeedbackStatus>();
/** Reports in scope that cannot be sent: incomplete, damaged or empty. */
const unsendable = new Set<string>();
const listeners = new Set<() => void>();
export function getFeedbackStatus(id: string): FeedbackStatus | undefined {
  // Assistant may have a report that an earlier version could send.
  return (
    statuses.get(id) ??
    (unsendable.has(id)
      ? {
          id,
          state: "not_sent",
          reason:
            "This report is incomplete or damaged, so it is only on this computer.",
        }
      : undefined)
  );
}
export function onFeedbackStatusChanged(listener: () => void) {
  listeners.add(listener);
  return {
    dispose() {
      listeners.delete(listener);
    },
  };
}
function notify() {
  for (const listener of listeners) listener();
}

let decisions: readonly FeedbackDecision[] = [];
let sendAnswer:
  | ((id: string, askedAt: number, answer: string) => Promise<void>)
  | undefined;
/** What Assistant is waiting for the owner to decide, newest first. */
export function getFeedbackDecisions() {
  return decisions;
}
/** Rejects with a message for the user. */
export async function answerFeedbackDecision(
  id: string,
  askedAt: number,
  answer: string,
) {
  if (!sendAnswer)
    throw new Error("Feedback forwarding is off. Nothing was sent.");
  await sendAnswer(id, askedAt, answer);
}

function isText(value: unknown, limit: number): value is string {
  return typeof value === "string" && !!value && value.length <= limit;
}

function parseDecisions(text: unknown): FeedbackDecision[] {
  const invalid = new DeliveryFailure("invalid decisions response");
  if (typeof text !== "string") throw invalid;
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if (!Array.isArray(answer?.decisions) || answer.decisions.length > 100)
    throw invalid;
  return answer.decisions.map((item: Partial<FeedbackDecision> | null) => {
    if (
      !item ||
      !isText(item.id, 36) ||
      !uuid.test(item.id) ||
      !Number.isSafeInteger(item.askedAt) ||
      !["feedback", "finding", "idea"].includes(item.kind!) ||
      !isText(item.title, 1_000) ||
      !isText(item.reason, 1_000) ||
      (item.question !== undefined && !isText(item.question, 1_000)) ||
      (item.options !== undefined &&
        (!Array.isArray(item.options) ||
          item.options.length > 10 ||
          !item.options.every((option) => isText(option, 500)))) ||
      !Array.isArray(item.feedbackIds) ||
      !item.feedbackIds.every((id) => isText(id, 36))
    )
      throw invalid;
    // Only what is known, so a newer Assistant can add fields.
    const { id, askedAt, kind, title, reason, question, options } = item;
    return {
      id,
      askedAt,
      kind,
      title,
      reason,
      ...(question && { question }),
      ...(options && { options }),
      feedbackIds: item.feedbackIds,
    } as FeedbackDecision;
  });
}

// Validate the entire batch before acting on any terminal state. Unknown IDs
// are omitted by Assistant; absence is never evidence of completion.
function parseStatuses(text: unknown, ids: string[]): FeedbackStatus[] {
  const invalid = new DeliveryFailure("invalid status response");
  if (typeof text !== "string") throw invalid;
  let answer;
  try {
    answer = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if (
    !Array.isArray(answer?.statuses) ||
    answer.statuses.length > ids.length ||
    Object.keys(answer).length !== 1
  )
    throw invalid;
  const remaining = new Set(ids);
  for (const item of answer.statuses) {
    if (
      !remaining.delete(item?.id) ||
      !feedbackStates.includes(item.state) ||
      Object.keys(item).some(
        (key) => !["id", "state", "reason", "pullRequestUrl"].includes(key),
      ) ||
      (item.reason !== undefined &&
        (typeof item.reason !== "string" || item.reason.length > 300)) ||
      (item.pullRequestUrl !== undefined &&
        !isFeedbackPullRequest(item.pullRequestUrl))
    )
      throw invalid;
  }
  return answer.statuses;
}

/** Only a pending ID is durable here. Re-read and redact the verified local
 * original for each attempt. Deleting the local report cancels pending delivery. */
export function startFeedbackForwarder(options: {
  root: string;
  projectId: string;
  destination: FeedbackDestination;
  active: () => boolean;
  warn: (message: string) => void;
  send?: typeof postFeedback;
  status?: (
    destination: FeedbackDestination,
    payload: Query,
    signal: AbortSignal,
  ) => Promise<string>;
  ask?: AskAssistant;
  /** Called with the decisions that wait, each time they are checked. */
  onDecisions?: (decisions: readonly FeedbackDecision[]) => void;
}) {
  const { destination, projectId } = options;
  const allProjects = destination.allProjects === true;
  if (
    !uuid.test(destination.queueId) ||
    !destination.origin ||
    feedbackOrigin(destination.origin) !== destination.origin ||
    !/^[\x21-\x7e]{32,512}$/.test(destination.token)
  )
    throw new Error("Invalid feedback destination");
  const directory = path.join(options.root, destination.queueId);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Historical automatic deliveries have no receipts on disk. Look up this
  // project's IDs, plus only forwarded IDs from other projects (or every ID
  // once the user forwards all projects).
  const chosenDirectory = `${directory}.sent`;
  /** Other projects' reports with nothing to send, until the next start. */
  const skipped = new Set<string>();
  const stop = new AbortController();
  const active = () => !stop.signal.aborted && options.active();
  let pending: Promise<void> | undefined;
  let warned = false;
  const request = async (payload: FeedbackPayload | Query) => {
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]);
    const response =
      "ids" in payload
        ? (options.status ?? post)(destination, payload, signal)
        : (options.send ?? postFeedback)(destination, payload, signal);
    const result = await response.catch(async (error: unknown) => {
      if (error instanceof DeliveryFailure) throw error;
      if (
        destination.ca &&
        error instanceof Error &&
        (error as NodeJS.ErrnoException).code === "UNSPECIFIED" &&
        error.message === "unsupported name constraint type"
      ) {
        if (!destination.node)
          throw new DeliveryFailure(
            "unsupported CA name constraint; configure Node fallback",
          );
        const receipt = await submitWithNode(
          destination,
          payload,
          signal,
        ).catch(() => {
          throw new DeliveryFailure("Node fallback failed; check Node and TLS");
        });
        if (receipt === "changed")
          throw new DeliveryFailure("Node changed; select it again");
        if ("ids" in payload) {
          if (receipt === "403" || receipt === "404") return "unsupported";
          if (receipt.startsWith("json:")) return receipt.slice(5);
        } else if (["400", "413", "422"].includes(receipt))
          return "rejected" as const;
        if (/^[1-5]\d\d$/.test(receipt))
          throw new DeliveryFailure(`HTTP ${receipt}`);
        return receipt === "ok";
      }
      throw new DeliveryFailure(connectionFailure(error));
    });
    return result;
  };
  /**
   * Queue other projects' reports. Their windows save them to the shared
   * store without telling this one, so they are looked for on each delivery.
   */
  const queueOtherProjects = () => {
    const known = new Set([
      ...skipped,
      ...fs.readdirSync(directory),
      ...(fs.existsSync(chosenDirectory)
        ? fs.readdirSync(chosenDirectory)
        : []),
    ]);
    for (const { id, workspace } of readFeedback()) {
      if (workspace === projectId || !uuid.test(id) || known.has(id)) continue;
      fs.writeFileSync(path.join(directory, id), OTHER_PROJECT, {
        mode: 0o600,
      });
    }
  };
  const deliver = async () => {
    if (!active()) return;
    if (allProjects) queueOtherProjects();
    const names = await fs.promises.readdir(directory);
    for (const id of names) {
      if (!active()) return;
      if (!uuid.test(id)) continue;
      const marker = path.join(directory, id);
      let payload: FeedbackPayload | undefined;
      let foreign = false;
      let withheld = false;
      try {
        const why = (await fs.promises.readFile(marker, "utf8")).trim();
        // Turned off since it was queued: the project check below drops it.
        const chosen = why === CHOSEN || (allProjects && why === OTHER_PROJECT);
        const full = readFeedbackContent(id);
        foreign = chosen && full.record.workspace !== projectId;
        payload = outboundReport(full, chosen ? undefined : projectId);
        withheld = !payload && !outboundReport(full);
      } catch (error) {
        if (!(error instanceof FeedbackLookupError)) throw error;
        if (error.code !== "not_found") continue; // Do not block healthy reports on one unreadable record.
      }
      if (payload) {
        const result = await request(payload);
        if (result === false)
          throw new DeliveryFailure("missing or invalid receipt");
        if (result === "rejected")
          options.warn(
            "Assistant rejected a feedback report. The original remains local. If Assistant is older than this AgentLink build, update it, then send the report again.",
          );
        if (result === true && foreign) {
          fs.mkdirSync(chosenDirectory, { recursive: true, mode: 0o700 });
          fs.writeFileSync(path.join(chosenDirectory, id), "", { mode: 0o600 });
        }
        if (result === "rejected") skipped.add(id);
        warned = false;
      } else {
        skipped.add(id);
        if (withheld && !unsendable.has(id)) {
          unsendable.add(id);
          notify();
        }
      }
      await fs.promises.rm(marker, { force: true });
    }
  };
  let addedDuringFlush = false;
  const flush = (): Promise<void> => {
    pending ??= deliver()
      .catch((error: unknown) => {
        if (active() && !warned) {
          const reason =
            error instanceof DeliveryFailure ? error.message : "local queue";
          options.warn(
            `Feedback delivery pending (${reason}). AgentLink will retry automatically.`,
          );
        }
        warned = true;
      })
      .finally(() => {
        pending = undefined;
        if (addedDuringFlush && active()) {
          addedDuringFlush = false;
          return flush();
        }
      });
    return pending;
  };
  const subscription = onFeedbackSaved((id, source) => {
    if (source !== projectId || !active() || !uuid.test(id)) return;
    try {
      fs.writeFileSync(path.join(directory, id), "", {
        flag: "wx",
        mode: 0o600,
      });
    } catch {
      options.warn(
        "Saved feedback locally, but couldn't queue it for Assistant.",
      );
      return;
    }
    if (pending) addedDuringFlush = true;
    else void flush();
  });
  let polling: Promise<void> | undefined;
  let statusWarned = false;
  const sync = async () => {
    if (!active()) return;
    const records = readFeedback();
    const chosen = new Set(
      fs.existsSync(chosenDirectory) ? fs.readdirSync(chosenDirectory) : [],
    );
    const ids = records
      .filter(
        (r) =>
          uuid.test(r.id) &&
          (allProjects || r.workspace === projectId || chosen.has(r.id)),
      )
      .map((r) => r.id);
    const live = new Set(ids);
    for (const id of chosen)
      if (uuid.test(id) && !live.has(id))
        fs.rmSync(path.join(chosenDirectory, id), { force: true });
    for (const id of statuses.keys()) if (!live.has(id)) statuses.delete(id);
    // Queue entries are gone once read, so after a restart look again.
    for (const id of unsendable) if (!live.has(id)) unsendable.delete(id);
    const before = unsendable.size;
    if (ids.some((id) => !statuses.has(id) && !unsendable.has(id))) {
      try {
        for (const full of readAllFeedbackContent())
          if (live.has(full.record.id) && !outboundReport(full))
            unsendable.add(full.record.id);
      } catch {
        // Unreadable storage must not stop the status check.
      }
    }
    if (unsendable.size !== before) notify();
    for (let i = 0; i < ids.length && active(); i += 100) {
      const batch = ids.slice(i, i + 100);
      const result = await request({ ids: batch });
      if (!active() || result === "unsupported") return;
      const updates = parseStatuses(result, batch);
      const finished = updates
        .filter((s) => s.state === "merged" || s.state === "closed")
        .map((s) => s.id);
      if (finished.length) deleteFeedback({ ids: finished });
      for (const status of updates) statuses.set(status.id, status);
      for (const id of finished) statuses.delete(id);
      if (updates.length) notify();
    }
    statusWarned = false;
  };
  const askAssistant = (path: Parameters<AskAssistant>[1], body: object) =>
    (options.ask ?? ask)(
      destination,
      path,
      body,
      AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]),
    );
  const setDecisions = (next: readonly FeedbackDecision[]) => {
    const changed = JSON.stringify(next) !== JSON.stringify(decisions);
    decisions = next;
    if (changed) notify();
  };
  const syncDecisions = async () => {
    if (!active()) return;
    const result = await askAssistant(DECISIONS_PATH, {});
    if (!active()) return;
    const next = result === "unsupported" ? [] : parseDecisions(result);
    setDecisions(next);
    options.onDecisions?.(next);
  };
  const answerDecision = async (
    id: string,
    askedAt: number,
    answer: string,
  ) => {
    let result: boolean | string;
    try {
      result = await askAssistant(ANSWER_PATH, { id, askedAt, answer });
    } catch (error) {
      if (error instanceof DeliveryFailure && error.message === "HTTP 409") {
        void syncDecisions().catch(() => undefined);
        throw new Error(
          "This decision changed or was already answered. Nothing was sent.",
          { cause: error },
        );
      }
      throw new Error(
        `Could not send your answer (${error instanceof DeliveryFailure ? error.message : connectionFailure(error)}). Try again.`,
        { cause: error },
      );
    }
    if (typeof result !== "string" || !result.includes(id))
      throw new Error(
        "Assistant did not accept the answer. It may need an update, or the decision is gone.",
      );
    setDecisions(decisions.filter((decision) => decision.id !== id));
  };
  sendAnswer = answerDecision;
  let nextPoll = 0;
  const poll = () => {
    if (polling) return polling;
    if (Date.now() < nextPoll) return Promise.resolve();
    nextPoll = Date.now() + 300000;
    polling = sync()
      .catch((error: unknown) => {
        if (active() && !statusWarned)
          options.warn(
            `Feedback status unavailable (${error instanceof DeliveryFailure ? error.message : "local storage"}). AgentLink will retry automatically.`,
          );
        statusWarned = true;
      })
      // The status check above already reports a connection that fails.
      .then(() => syncDecisions().catch(() => undefined))
      .finally(() => {
        polling = undefined;
      });
    return polling;
  };
  const timer = setInterval(() => {
    void flush();
    void poll();
  }, 60000);
  timer.unref();
  void flush();
  void poll();
  return {
    flush,
    poll,
    /** Queue reports the user picked. Assistant keeps one copy per ID. */
    send(ids: readonly string[]) {
      if (!active()) return;
      for (const id of ids) {
        if (uuid.test(id))
          fs.writeFileSync(path.join(directory, id), CHOSEN, { mode: 0o600 });
      }
      if (pending) addedDuringFlush = true;
      else void flush();
    },
    dispose() {
      subscription.dispose();
      clearInterval(timer);
      stop.abort();
      if (sendAnswer === answerDecision) sendAnswer = undefined;
      if (statuses.size || unsendable.size || decisions.length) {
        statuses.clear();
        unsendable.clear();
        decisions = [];
        notify();
      }
    },
  };
}
