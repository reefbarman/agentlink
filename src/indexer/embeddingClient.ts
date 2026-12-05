import { createEmbeddingRequest } from "./embeddingConfig.js";
import { parseRetryAfterMs } from "@agentlink/core/openai-compatible";
import { sleep } from "../util/sleep.js";

const EMBEDDING_URL = "https://api.openai.com/v1/embeddings";

interface EmbeddingResponseItem {
  index?: number;
  embedding?: unknown;
}

export interface EmbeddingClientOptions {
  maxRetries: number;
  retryFetchErrors?: boolean;
  shouldRetryStatus?: (status: number) => boolean;
  retryDelayMs?: (
    attempt: number,
    random: number,
    retryAfterMs?: number,
  ) => number;
  now?: () => number;
  refreshBearerToken?: () => Promise<string>;
  bisectOnBadRequest?: boolean;
  sortByIndex?: boolean;
  fetch?: typeof fetch;
  sleep?: (delayMs: number) => Promise<void>;
  random?: () => number;
}

/**
 * A non-success response from the embeddings API. The message keeps the
 * `OpenAI API error (<status>): <body>` shape that callers already match on.
 */
export class EmbeddingRequestError extends Error {
  readonly status: number;
  /** OpenAI's machine-readable error code, such as `insufficient_quota`. */
  readonly code: string | undefined;
  /** OpenAI's human-readable error message, when the body had one. */
  readonly apiMessage: string | undefined;

  constructor(status: number, body: string) {
    super(`OpenAI API error (${status}): ${body}`);
    this.name = "EmbeddingRequestError";
    this.status = status;
    const parsed = parseOpenAiErrorBody(body);
    this.code = parsed.code;
    this.apiMessage = parsed.message;
  }
}

/**
 * Errors that will fail every later request with the same credentials, so
 * retrying or sending more batches only wastes time: a rejected key, a key
 * without access to the model, or an account that cannot be billed.
 */
export function isFatalEmbeddingError(
  error: unknown,
): error is EmbeddingRequestError {
  if (!(error instanceof EmbeddingRequestError)) return false;
  if (error.status === 401 || error.status === 403 || error.status === 404) {
    return true;
  }
  return error.status === 429 && isAccountBlockedCode(error.code);
}

/** A short, user-facing explanation of a fatal embedding error. */
export function describeEmbeddingError(error: EmbeddingRequestError): string {
  const cause =
    error.status === 401
      ? "the API key was rejected"
      : error.status === 403
        ? "the API key does not have access to the embedding model"
        : error.status === 404
          ? "the embedding model was not found for this API key"
          : error.status === 429
            ? error.code === "billing_not_active"
              ? "billing is not active on the OpenAI account"
              : "the OpenAI account has no remaining quota"
            : "the request was rejected";
  const detail = error.apiMessage ? ` ${truncate(error.apiMessage, 240)}` : "";
  return `OpenAI embeddings failed with HTTP ${error.status}: ${cause}.${detail}`;
}

/**
 * OpenAI uses 429 both for rate limits, which clear after a wait, and for
 * account problems such as `insufficient_quota` or `billing_not_active`,
 * which do not. Any error code other than a rate limit is treated as an
 * account problem; a 429 without a parseable code is still retried.
 */
function isAccountBlockedCode(code: string | undefined): boolean {
  if (!code) return false;
  return !/rate_limit|^(requests|tokens)$/.test(code);
}

function parseOpenAiErrorBody(body: string): {
  code?: string;
  message?: string;
} {
  try {
    const parsed = JSON.parse(body) as {
      error?: { code?: unknown; type?: unknown; message?: unknown };
    };
    const error = parsed.error;
    if (!error || typeof error !== "object") return {};
    const code =
      typeof error.code === "string"
        ? error.code
        : typeof error.type === "string"
          ? error.type
          : undefined;
    const message =
      typeof error.message === "string" && error.message.trim()
        ? error.message.trim()
        : undefined;
    return { code, message };
  } catch {
    return {};
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

export async function requestEmbeddings(
  input: string | string[],
  bearerToken: string,
  options: EmbeddingClientOptions,
): Promise<number[][]> {
  const fetchImpl = options.fetch ?? fetch;
  const sleepImpl = options.sleep ?? sleep;
  const random = options.random ?? Math.random;

  for (let attempt = 0; attempt <= options.maxRetries; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(EMBEDDING_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify(createEmbeddingRequest(input)),
      });
    } catch (error) {
      if (options.retryFetchErrors && attempt < options.maxRetries) {
        await sleepImpl(getRetryDelay(options, attempt, random));
        continue;
      }
      throw error;
    }

    if (response.ok) {
      const data = (await response.json()) as {
        data?: EmbeddingResponseItem[];
      };
      if (!Array.isArray(data.data)) {
        throw new Error("OpenAI API returned invalid embedding data");
      }
      if (options.sortByIndex && Array.isArray(input)) {
        return getIndexedEmbeddings(data.data, input.length);
      }
      return data.data.map((item) => requireFiniteEmbedding(item.embedding));
    }

    if (
      attempt < options.maxRetries &&
      options.shouldRetryStatus?.(response.status)
    ) {
      if (response.status === 429) {
        // Account problems also return 429, but waiting will not fix them.
        const body = await response.text();
        const error = new EmbeddingRequestError(response.status, body);
        if (isAccountBlockedCode(error.code)) throw error;
      }
      const retryAfterMs = response.headers
        ? parseRetryAfterMs(response.headers, options.now?.() ?? Date.now())
        : undefined;
      await sleepImpl(getRetryDelay(options, attempt, random, retryAfterMs));
      continue;
    }

    if (
      response.status === 401 &&
      attempt < options.maxRetries &&
      options.refreshBearerToken
    ) {
      bearerToken = await options.refreshBearerToken();
      continue;
    }

    if (
      response.status === 400 &&
      options.bisectOnBadRequest &&
      Array.isArray(input) &&
      input.length > 1
    ) {
      const mid = Math.ceil(input.length / 2);
      const [left, right] = await Promise.all([
        requestEmbeddings(input.slice(0, mid), bearerToken, options),
        requestEmbeddings(input.slice(mid), bearerToken, options),
      ]);
      return [...left, ...right];
    }

    throw new EmbeddingRequestError(response.status, await response.text());
  }

  throw new Error("Unreachable");
}

function getIndexedEmbeddings(
  items: EmbeddingResponseItem[],
  expectedCount: number,
): number[][] {
  if (items.length !== expectedCount) {
    throw new Error("OpenAI API returned incomplete embedding data");
  }

  const embeddings: number[][] = Array.from({ length: expectedCount });
  for (const item of items) {
    if (
      !Number.isInteger(item.index) ||
      item.index === undefined ||
      item.index < 0 ||
      item.index >= expectedCount ||
      embeddings[item.index] !== undefined
    ) {
      throw new Error("OpenAI API returned invalid indexed embedding data");
    }
    embeddings[item.index] = requireFiniteEmbedding(item.embedding);
  }
  return embeddings;
}

function requireFiniteEmbedding(value: unknown): number[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "number" || !Number.isFinite(item))
  ) {
    throw new Error("OpenAI API returned invalid embedding data");
  }
  return value;
}

function getRetryDelay(
  options: EmbeddingClientOptions,
  attempt: number,
  random: () => number,
  retryAfterMs?: number,
): number {
  return options.retryDelayMs?.(attempt, random(), retryAfterMs) ?? 0;
}
