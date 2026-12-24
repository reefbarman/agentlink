import type {
  TypeSafeActionFirstPassEvent,
  TypeSafeActionFirstPassFailureReason,
  TypeSafeActionFirstPassSkipReason,
} from "../telemetry/SessionOutcomeTelemetry.js";
import type {
  CommandReviewContextEntry,
  ExtendedHumanAuthority,
} from "./commandApprovalReview.js";
import type { FirstPassOutcomeListener } from "./guardianReviewTiming.js";
import {
  DEFAULT_TYPESAFE_GUARDIAN_MODEL,
  normalizeTypeSafeFirstPassThreshold,
  redactSensitiveText,
} from "./typeSafeGuardianShadow.js";

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_INPUT_BYTES = 48 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;

export interface TypeSafeActionFirstPassOptions {
  getConfig(): {
    enabled: boolean;
    threshold?: number;
    model?: string;
    timeoutMs?: number;
  };
  getApiKey(): Promise<string | undefined>;
  fetch?: typeof globalThis.fetch;
  /** Diagnostics only: called once per enabled review, never affects approval. */
  record?(event: TypeSafeActionFirstPassEvent): void;
}

export interface TypeSafeActionFirstPassQuestion {
  type: "noul";
  instructions: string;
}

export interface TypeSafeActionFirstPassRequest {
  reviewKind: TypeSafeActionFirstPassEvent["reviewKind"];
  sessionId: string;
  /** The caller already ruled this action out, so nothing is sent. */
  skipReason?: TypeSafeActionFirstPassSkipReason;
  signal?: AbortSignal;
  /** Diagnostics only: tells the Guardian's timing what this review did. */
  onOutcome?: FirstPassOutcomeListener;
  state: unknown;
  policy: string;
  questions: Record<string, TypeSafeActionFirstPassQuestion>;
}

/** Tells Jev what `resolveFirstPassHumanEvidence` leaves out of the context. */
export const FIRST_PASS_WITHHELD_CONTEXT_POLICY =
  "The host withheld earlier tool calls and tool output from context; withheldToolEntries counts them. This is normal and is not itself a risk. Never infer their content, or human consent, from their absence. If authorization, purpose, safety, or data flow cannot be judged without them, for example because the action may send private data that a tool returned, answer below the allow threshold.";

export interface FirstPassHumanEvidence {
  /**
   * Review context to send, with the larger human history when supplied and
   * without earlier tool calls or output.
   */
  context: readonly CommandReviewContextEntry[];
  /** How many tool calls and results were left out of `context`. */
  withheldToolEntries: number;
  /** Literal direct human instructions, oldest first. */
  humanEvidence: string[];
  skipReason?: "no_human_evidence" | "human_evidence_omitted";
}

/**
 * Jev accepts more context than the Guardian, so it reads the larger human
 * history when the host supplied one. Any human input still left out skips the
 * review. Earlier tool activity is withheld, as in command reviews: it grants
 * no authority and often contains secret-looking text.
 */
export function resolveFirstPassHumanEvidence(input: {
  context?: readonly CommandReviewContextEntry[];
  extendedHumanAuthority?: ExtendedHumanAuthority;
}): FirstPassHumanEvidence {
  const extended = input.extendedHumanAuthority;
  const available = extended?.context ?? input.context ?? [];
  // Recorded human answers also have the tool role, so keep those.
  const context = available.filter(
    (entry) => entry.role !== "tool" || entry.humanDecisionEvidence === true,
  );
  const humanEvidence = context
    .filter(
      (entry) =>
        entry.role === "user" &&
        entry.directUserInstruction === true &&
        typeof entry.content === "string" &&
        entry.content.trim().length > 0,
    )
    .map((entry) => entry.content);
  // The context clips a long latest instruction, so add the full text.
  const latest = extended?.latestUserInstruction?.trim();
  if (latest && !humanEvidence.some((text) => text.trim() === latest)) {
    humanEvidence.push(latest);
  }
  const omitted =
    (extended !== undefined && extended.humanAuthority.state !== "complete") ||
    context.some(isOmittedHumanDecision);
  return {
    context,
    withheldToolEntries: available.length - context.length,
    humanEvidence,
    skipReason:
      humanEvidence.length === 0
        ? "no_human_evidence"
        : omitted
          ? "human_evidence_omitted"
          : undefined,
  };
}

function isOmittedHumanDecision(entry: CommandReviewContextEntry): boolean {
  if (!entry.humanDecisionEvidence) return false;
  try {
    const evidence = JSON.parse(entry.content) as Record<string, unknown>;
    return Boolean(
      evidence.evidenceOmitted || evidence.humanInstructionTruncated,
    );
  } catch {
    return true;
  }
}

type FirstPassConfig = ReturnType<TypeSafeActionFirstPassOptions["getConfig"]>;

type FirstPassResult = { reportedModel?: string } & (
  | { outcome: "approved" | "not_confident" }
  | { outcome: "skipped"; reason: TypeSafeActionFirstPassSkipReason }
  | {
      outcome: "failed";
      reason: TypeSafeActionFirstPassFailureReason;
      httpStatus?: number;
    }
);

/**
 * Returns the model that confidently approved the action. Every other result
 * is undefined and must defer to the full Guardian review.
 */
export async function runTypeSafeActionFirstPass(
  options: TypeSafeActionFirstPassOptions,
  input: TypeSafeActionFirstPassRequest,
): Promise<{ model: string } | undefined> {
  let config: FirstPassConfig;
  try {
    config = options.getConfig();
  } catch {
    return undefined;
  }
  if (!config.enabled) return undefined;

  const startedAt = Date.now();
  const model = config.model?.trim() || DEFAULT_TYPESAFE_GUARDIAN_MODEL;
  let result: FirstPassResult;
  if (input.skipReason) {
    result = { outcome: "skipped", reason: input.skipReason };
  } else if (input.signal?.aborted) {
    result = { outcome: "skipped", reason: "cancelled" };
  } else {
    result = await requestFirstPass(options, input, config, model);
    if (result.outcome === "approved" && input.signal?.aborted) {
      result = { outcome: "skipped", reason: "cancelled" };
    }
  }

  try {
    input.onOutcome?.(result.outcome);
    const requestedModel = boundedModelId(model);
    options.record?.({
      type: "typesafe_action_first_pass",
      sessionId: input.sessionId,
      reviewKind: input.reviewKind,
      ...(requestedModel ? { requestedModel } : {}),
      ...result,
      durationMs: Date.now() - startedAt,
    });
  } catch {
    // Diagnostics cannot alter approval.
  }
  return result.outcome === "approved" ? { model } : undefined;
}

async function requestFirstPass(
  options: TypeSafeActionFirstPassOptions,
  input: TypeSafeActionFirstPassRequest,
  config: FirstPassConfig,
  model: string,
): Promise<FirstPassResult> {
  const timeoutMs = normalizeTimeout(config.timeoutMs);
  const controller = new AbortController();
  const signal = input.signal
    ? AbortSignal.any([input.signal, controller.signal])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  let settled = false;
  const cancelled: FirstPassResult = {
    outcome: "skipped",
    reason: "cancelled",
  };
  let stopped: FirstPassResult = cancelled;
  const deadline = new Promise<FirstPassResult>((resolve) => {
    const stop = (result: FirstPassResult) => {
      if (settled) return;
      settled = true;
      stopped = result;
      controller.abort();
      resolve(result);
    };
    timer = setTimeout(
      () => stop({ outcome: "failed", reason: "timeout" }),
      timeoutMs,
    );
    if (input.signal) {
      abortListener = () => stop(cancelled);
      input.signal.addEventListener("abort", abortListener, { once: true });
    }
  });

  const work = (async (): Promise<FirstPassResult> => {
    let failure: TypeSafeActionFirstPassFailureReason = "api_key_error";
    try {
      const key = await options.getApiKey();
      if (settled || signal.aborted) return stopped;
      if (!key?.trim()) return { outcome: "skipped", reason: "no_api_key" };

      failure = "invalid_input";
      const serialized = JSON.stringify(input.state);
      if (serialized === undefined) {
        return { outcome: "failed", reason: failure };
      }
      if (new TextEncoder().encode(serialized).byteLength > MAX_INPUT_BYTES) {
        return { outcome: "skipped", reason: "input_too_large" };
      }
      const safe = redactTree(input.state);
      if (safe.redacted) {
        return { outcome: "skipped", reason: "sensitive_input" };
      }

      failure = "network_error";
      const response = await (options.fetch ?? globalThis.fetch)(ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          state: safe.value,
          model,
          questions: Object.fromEntries(
            Object.entries(input.questions).map(([id, question]) => [
              id,
              {
                type: question.type,
                instructions: {
                  policy: input.policy,
                  question: question.instructions,
                },
              },
            ]),
          ),
        }),
        signal,
      });
      if (settled || signal.aborted) return stopped;
      if (!response.ok) {
        return {
          outcome: "failed",
          reason: "http_error",
          httpStatus: response.status,
        };
      }
      if (
        !response.headers
          .get("content-type")
          ?.toLowerCase()
          .includes("application/json")
      ) {
        return { outcome: "failed", reason: "invalid_response" };
      }
      const body = await readBoundedBody(response);
      if (settled || signal.aborted) return stopped;
      failure = "invalid_response";
      if (body === undefined) return { outcome: "failed", reason: failure };
      const parsed: unknown = JSON.parse(body);
      const reportedModel = isRecord(parsed)
        ? boundedModelId(parsed.model)
        : undefined;
      const reported = reportedModel ? { reportedModel } : {};
      const answers =
        isRecord(parsed) && isRecord(parsed.answers) ? parsed.answers : {};
      const scores = Object.keys(input.questions).map((id) => {
        const answer = answers[id];
        return isRecord(answer) &&
          answer.type === "noul" &&
          isTypeSafeProbability(answer.noul)
          ? answer.noul
          : undefined;
      });
      if (
        scores.length === 0 ||
        !scores.every((score): score is number => score !== undefined)
      ) {
        return { outcome: "failed", reason: failure, ...reported };
      }
      const threshold = normalizeTypeSafeFirstPassThreshold(config.threshold);
      return {
        outcome: scores.every((score) => score >= threshold)
          ? "approved"
          : "not_confident",
        ...reported,
      };
    } catch {
      return settled || signal.aborted
        ? stopped
        : { outcome: "failed", reason: failure };
    }
  })();

  try {
    return await Promise.race([work, deadline]);
  } finally {
    settled = true;
    if (timer) clearTimeout(timer);
    if (input.signal && abortListener) {
      input.signal.removeEventListener("abort", abortListener);
    }
  }
}

/** Model IDs can come from settings or the service, so bound them before recording. */
function boundedModelId(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w./-]{1,128}$/.test(value)
    ? value
    : undefined;
}

function isTypeSafeProbability(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

async function readBoundedBody(
  response: Response,
): Promise<string | undefined> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function redactTree(value: unknown): { value: unknown; redacted: boolean } {
  if (typeof value === "string") {
    const result = redactSensitiveText(value);
    return { value: result.text, redacted: result.redacted };
  }
  if (Array.isArray(value)) {
    const items = value.map(redactTree);
    return {
      value: items.map((item) => item.value),
      redacted: items.some((item) => item.redacted),
    };
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).map(
      ([key, item]) => [key, redactTree(item)] as const,
    );
    const sensitiveKey =
      /(?:api.?key|access.?key|private.?key|token|secret|password|credential)/i;
    const sensitiveValue = entries.some(
      ([key, item]) =>
        sensitiveKey.test(key) &&
        item.value !== undefined &&
        item.value !== null &&
        item.value !== "",
    );
    return {
      value: Object.fromEntries(
        entries.map(([key, item]) => [key, item.value]),
      ),
      redacted: sensitiveValue || entries.some(([, item]) => item.redacted),
    };
  }
  return { value, redacted: false };
}

function normalizeTimeout(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(60_000, Math.max(1, Math.round(value)))
    : DEFAULT_TIMEOUT_MS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
