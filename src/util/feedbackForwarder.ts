import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import { isIPv4 } from "node:net";
import * as path from "node:path";
import { submitWithNode, type FeedbackNode } from "./feedbackNode.js";
import { feedbackPayload, type FeedbackPayload } from "./feedbackPayload.js";
import {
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
      new URL("/api/feedback", destination.origin),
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
          if (invalid) resolve("rejected");
          else reject(new DeliveryFailure(`HTTP ${response.statusCode ?? 0}`));
          response.destroy();
          return;
        }
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > 1024) {
            response.destroy();
            resolve(false);
          }
        });
        response.on("end", () => {
          try {
            resolve(response.complete && JSON.parse(text)?.id === payload.id);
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

/** Only a pending ID is durable here. Re-read and redact the verified local
 * original for each attempt. Deleting the local report cancels pending delivery. */
export function startFeedbackForwarder(options: {
  root: string;
  projectId: string;
  destination: FeedbackDestination;
  active: () => boolean;
  warn: (message: string) => void;
  send?: typeof postFeedback;
}) {
  const { destination, projectId } = options;
  if (
    !uuid.test(destination.queueId) ||
    !destination.origin ||
    feedbackOrigin(destination.origin) !== destination.origin ||
    !/^[\x21-\x7e]{32,512}$/.test(destination.token)
  )
    throw new Error("Invalid feedback destination");
  const directory = path.join(options.root, destination.queueId);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stop = new AbortController();
  const active = () => !stop.signal.aborted && options.active();
  let pending: Promise<void> | undefined;
  let warned = false;
  const deliver = async () => {
    if (!active()) return;
    const names = await fs.promises.readdir(directory);
    for (const id of names) {
      if (!active()) return;
      if (!uuid.test(id)) continue;
      const marker = path.join(directory, id);
      let payload: FeedbackPayload | undefined;
      try {
        const chosen =
          (await fs.promises.readFile(marker, "utf8")).trim() === CHOSEN;
        payload = outboundReport(
          readFeedbackContent(id),
          chosen ? undefined : projectId,
        );
      } catch (error) {
        if (!(error instanceof FeedbackLookupError)) throw error;
        if (error.code !== "not_found") continue; // Do not block healthy reports on one unreadable record.
      }
      if (payload) {
        const signal = AbortSignal.any([
          stop.signal,
          AbortSignal.timeout(15000),
        ]);
        const result = await (options.send ?? postFeedback)(
          destination,
          payload,
          signal,
        ).catch(async (error: unknown) => {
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
              throw new DeliveryFailure(
                "Node fallback failed; check Node and TLS",
              );
            });
            if (receipt === "changed")
              throw new DeliveryFailure("Node changed; select it again");
            if (["400", "413", "422"].includes(receipt))
              return "rejected" as const;
            if (/^[1-5]\d\d$/.test(receipt))
              throw new DeliveryFailure(`HTTP ${receipt}`);
            return receipt === "ok";
          }
          throw new DeliveryFailure(connectionFailure(error));
        });
        if (result === false)
          throw new DeliveryFailure("missing or invalid receipt");
        if (result === "rejected")
          options.warn(
            "Assistant rejected a feedback report. The original remains local. If Assistant is older than this AgentLink build, update it, then send the report again.",
          );
        warned = false;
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
  const timer = setInterval(() => void flush(), 60000);
  timer.unref();
  void flush();
  return {
    flush,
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
    },
  };
}
