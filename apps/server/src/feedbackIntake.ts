import type { IncomingMessage, ServerResponse } from "node:http";

import { tokensMatch } from "./commandWorkerProtocol.js";
import type { PendingDecision } from "./feedbackDecisions.js";
import { HttpError, sendJson } from "./httpJson.js";
import { parseReason } from "./improvementRoutes.js";
import { singleHeader } from "./requestGuard.js";

export const FEEDBACK_PATH = "/api/feedback";
const FEEDBACK_STATUS_PATH = `${FEEDBACK_PATH}/status`;
const FEEDBACK_DECISIONS_PATH = `${FEEDBACK_PATH}/decisions`;
const FEEDBACK_ANSWER_PATH = `${FEEDBACK_PATH}/answer`;
/** Every route the feedback token opens. */
export const FEEDBACK_PATHS: readonly (string | undefined)[] = [
  FEEDBACK_PATH,
  FEEDBACK_STATUS_PATH,
  FEEDBACK_DECISIONS_PATH,
  FEEDBACK_ANSWER_PATH,
];
// Fits even if every code unit in the allowed strings is escaped as \uXXXX.
const MAX_BODY_BYTES = 48 * 1024;
/** Optional text fields and their limits, in UTF-16 units. */
const OPTIONAL_TEXT = { detail: 4_000, suggestion: 2_000 } as const;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][\w.+-]{1,60})?$/u;

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** The Assistant's own chat, job or task that sent a report. */
export interface FeedbackSource {
  readonly projectId: string;
  readonly sessionId: string;
  readonly taskId?: string;
}

export interface FeedbackReport {
  readonly id: string;
  readonly tool: string;
  readonly category:
    | "bug"
    | "improvement"
    | "feature_request"
    | "uncategorized";
  readonly summary: string;
  /** What happened, with private-looking parts removed by the sender. */
  readonly detail?: string;
  /** The reporter's suggested change, filtered the same way. */
  readonly suggestion?: string;
  /** AgentLink version the report was made with. */
  readonly version?: string;
  /** Never accepted from a client: only the Assistant's own reports have it. */
  readonly source?: FeedbackSource;
}

export interface FeedbackIntake {
  readonly token: string;
  statuses(
    ids: string[],
  ): ReturnType<typeof import("./feedbackStatus.js").feedbackStatuses>;
  /** What automatic work left for the owner to decide. */
  decisions(): readonly PendingDecision[];
  /** The owner's answer to one of those, asked at `askedAt`. */
  answer(id: string, askedAt: number, answer: string): Promise<void>;
  /** Resolves only after the report has been durably recorded, or was a duplicate. */
  submit(report: FeedbackReport, now: number): Promise<void>;
}

export function validateFeedbackToken(value: string): string {
  if (value.length < 32 || value.length > 512 || /[^!-~]/u.test(value)) {
    throw new Error(
      "feedbackToken must be 32–512 printable ASCII characters without whitespace",
    );
  }
  return value;
}

export async function handleFeedbackRequest(
  request: IncomingMessage,
  response: ServerResponse,
  intake: FeedbackIntake | undefined,
  now: () => number,
): Promise<void> {
  if (!intake) throw new HttpError(404, "not_found");
  if (
    Object.keys(request.headers).some(
      (name) =>
        name === "cookie" ||
        name === "origin" ||
        name === "referer" ||
        name.startsWith("sec-"),
    )
  ) {
    throw new HttpError(403, "feedback_browser_request_rejected");
  }
  const authorization = request.headersDistinct.authorization;
  const match =
    authorization?.length === 1
      ? /^Bearer +([^ ]+)$/iu.exec(authorization[0]!)
      : undefined;
  if (!tokensMatch(intake.token, match?.[1])) {
    throw new HttpError(401, "authentication_required");
  }

  const body = await readFeedbackBody(request, response);
  if (request.url === FEEDBACK_STATUS_PATH) {
    const { ids } = body;
    if (
      Object.keys(body).length !== 1 ||
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 100 ||
      !ids.every(isFeedbackId)
    ) {
      throw new HttpError(400, "invalid_feedback_ids");
    }
    sendJson(response, 200, {
      statuses: intake.statuses(ids.map((id) => id.toLowerCase())),
    });
    return;
  }
  if (request.url === FEEDBACK_DECISIONS_PATH) {
    if (Object.keys(body).length !== 0)
      throw new HttpError(400, "invalid_feedback_decisions");
    sendJson(response, 200, { decisions: intake.decisions() });
    return;
  }
  if (request.url === FEEDBACK_ANSWER_PATH) {
    const { id, askedAt } = body;
    const answer = parseReason(body.answer);
    if (
      Object.keys(body).length !== 3 ||
      !isFeedbackId(id) ||
      typeof askedAt !== "number" ||
      !Number.isSafeInteger(askedAt) ||
      !answer
    ) {
      throw new HttpError(400, "invalid_feedback_answer");
    }
    await intake.answer(id, askedAt, answer);
    sendJson(response, 200, { id });
    return;
  }
  const report = parseFeedbackReport(body);
  await intake.submit(report, now());
  sendJson(response, 200, { id: report.id });
}

function isFeedbackId(id: unknown): id is string {
  return typeof id === "string" && id.length === 36 && UUID_V4.test(id);
}

async function readFeedbackBody(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<Record<string, unknown>> {
  const contentType = singleHeader(request.headers["content-type"]) ?? "";
  if (!/^application\/json(\s*;|$)/iu.test(contentType)) {
    throw new HttpError(415, "json_required");
  }
  const tooLarge = () => {
    response.setHeader("connection", "close");
    throw new HttpError(413, "body_too_large");
  };
  if (Number(request.headers["content-length"]) > MAX_BODY_BYTES) tooLarge();
  let size = 0;
  const chunks: Buffer[] = [];
  // Keep the socket open long enough to return 413 if a chunk crosses the cap.
  for await (const chunk of request.iterator({
    destroyOnReturn: false,
  }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) tooLarge();
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new HttpError(400, "invalid_json");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "invalid_feedback");
  }
  return value as Record<string, unknown>;
}

function parseFeedbackReport(value: Record<string, unknown>): FeedbackReport {
  const { id, tool, category, summary, detail, suggestion, version, ...rest } =
    value;
  const optionalText = (text: unknown, limit: number): text is string =>
    typeof text === "string" && text.length <= limit && !!text.trim();
  if (
    Object.keys(rest).length > 0 ||
    (detail !== undefined && !optionalText(detail, OPTIONAL_TEXT.detail)) ||
    (suggestion !== undefined &&
      !optionalText(suggestion, OPTIONAL_TEXT.suggestion)) ||
    (version !== undefined &&
      (typeof version !== "string" || !VERSION.test(version))) ||
    !isFeedbackId(id) ||
    typeof tool !== "string" ||
    tool.length < 1 ||
    tool.length > 64 ||
    /[^a-zA-Z0-9_.-]/u.test(tool) ||
    (category !== "bug" &&
      category !== "improvement" &&
      category !== "feature_request" &&
      category !== "uncategorized") ||
    typeof summary !== "string" ||
    summary.length > 500 ||
    !summary.trim()
  ) {
    throw new HttpError(400, "invalid_feedback");
  }
  return {
    id,
    tool,
    category,
    summary,
    ...(detail === undefined ? {} : { detail }),
    ...(suggestion === undefined ? {} : { suggestion }),
    ...(version === undefined ? {} : { version }),
  };
}
