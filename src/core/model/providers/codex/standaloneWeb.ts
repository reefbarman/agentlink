import { randomUUID } from "crypto";

import { agentLinkFetch } from "../../../../util/httpDispatcher.js";
import { detectSystemApproximateLocation } from "./systemLocation.js";
import type { CoreNativeWebToolResult } from "@agentlink/core/native-web-tools";
import type {
  CoreWebAccessSettings,
  CoreWebSearchMode,
} from "@agentlink/protocol/web-access-policy";
import type {
  CoreWebCitation,
  CoreWebToolKind,
} from "@agentlink/protocol/web-activity";
import {
  CODEX_API_BASE_URL,
  getCodexEndpointConfig,
  type CodexResolvedAuthForClient,
} from "@agentlink/core/codex";

const CODEX_STANDALONE_WEB_PATH = "alpha/search";
const DEFAULT_SEARCH_RESULT_LIMIT = 10;
const MAX_SEARCH_RESULT_LIMIT = 20;
export const CODEX_WEB_MAX_SEARCH_QUERIES = 5;
const MAX_STANDALONE_OUTPUT_TOKENS = 16_384;
const FETCH_CHARS_PER_TOKEN = 4;
const MAX_FETCH_PAGE_REQUESTS = 64;
// Codex keeps up to ~1k tokens of assistant text in the search context.
const CONVERSATION_ASSISTANT_CHAR_LIMIT = 4_000;
const CONVERSATION_USER_CHAR_LIMIT = 4_000;
const MAX_REFERENCE_SESSIONS = 64;
const MAX_REFERENCES_PER_SESSION = 512;
const RESULT_REFERENCE_PATTERN = /^turn\d+[a-z]+\d+$/;
const DEFAULT_IMAGE_RESULT_LIMIT = 6;
/** The provider returns about a dozen images whatever count is requested. */
export const CODEX_IMAGE_SEARCH_MAX_RESULTS = 12;
const IMAGE_TEXT_CHAR_LIMIT = 200;
const IMAGE_CAPTION_CHAR_LIMIT = 300;

type ProviderPageFailureDetail =
  | "cache_miss"
  | "not_accessible"
  | "fetch_failed";

class CodexPageAccessError extends Error {
  constructor(
    reason = "provider_page_internal_error",
    detail?: ProviderPageFailureDetail,
    url?: string,
  ) {
    const unreachable = detail === "cache_miss" || detail === "not_accessible";
    super(
      `Codex page access failed (${reason}${detail ? `: ${detail}` : ""}). No successful page result is available. ${
        unreachable
          ? "The provider could not reach this page, so repeating the same read is unlikely to help. "
          : "One retry may help; repeated failures for the same host usually persist. "
      }${
        unreachable && url && isLikelyUncachedUrl(url)
          ? "The Codex page reader serves previously crawled copies of pages rather than fetching live, so query-string and API URLs are usually unavailable, and re-encoding or reformatting the URL will not help. Read this URL with an approved MCP page reader instead, or, as a background agent, ask the coordinator to supply the content."
          : "Use another approved web transport such as an MCP page reader, or, as a background agent, ask the coordinator to supply the content."
      }`,
    );
  }
}

// Observed: the Codex reader answered a bare API URL from a months-old crawl
// but failed every query-string variant, so per-query and API-style URLs are
// rarely in its cache.
function isLikelyUncachedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.search.length > 1 ||
      /^api\./i.test(parsed.hostname) ||
      /\/(?:api|graphql)(?:\/|$)/i.test(parsed.pathname) ||
      /\/v\d+(?:\/|$)/i.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

/** Bounded category from the provider's own fetch-failure line; never raw text. */
function providerPageFailureDetail(
  output: string,
): ProviderPageFailureDetail | undefined {
  if (/is not accessible via this tool/i.test(output)) return "not_accessible";
  if (/Failed to fetch\s+https?:\/\/\S+?:\s*Cache miss/i.test(output)) {
    return "cache_miss";
  }
  if (/Failed to fetch\s+https?:\/\//i.test(output)) return "fetch_failed";
  return undefined;
}

interface CodexStandaloneWebResponse {
  output?: unknown;
  results?: unknown;
}

interface CodexStandaloneWebResultRecord {
  refId?: string;
  url?: string;
  title?: string;
  snippet?: string;
}

/** One visible conversation message, already reduced to plain text. */
export interface CodexWebConversationMessage {
  role: "user" | "assistant";
  text: string;
}

export interface CodexStandaloneWebRequest {
  auth: CodexResolvedAuthForClient;
  sessionId: string;
  model: string;
  operation: CoreWebToolKind;
  input: Record<string, unknown>;
  settings: CoreWebAccessSettings;
  signal?: AbortSignal;
  fetch?: typeof globalThis.fetch;
  retainOutput?: (content: string) => string | null;
  /**
   * List provider result ids (such as `turn0search3`) in search output and
   * accept them as the `web_fetch` url. Enable only when this session's
   * `web_fetch` also runs through this transport.
   */
  resultReferences?: boolean;
  /**
   * Recent visible conversation, sent as search context the way Codex does.
   * Pass it only to the session's own model provider, never to a lent one.
   */
  conversation?: readonly CodexWebConversationMessage[];
}

/** Whether a web_fetch url is a provider result id rather than a URL. */
export function isCodexWebResultReference(value: unknown): value is string {
  return (
    typeof value === "string" && RESULT_REFERENCE_PATTERN.test(value.trim())
  );
}

/**
 * Codex's search context: the previous user message, up to ~1k tokens of
 * assistant text after it, and the current user message.
 */
export function selectCodexWebConversation(
  messages: readonly CodexWebConversationMessage[],
): CodexWebConversationMessage[] {
  const visible = messages
    .map((message) => ({ role: message.role, text: message.text.trim() }))
    .filter((message) => message.text.length > 0);
  const userIndexes = visible.flatMap((message, index) =>
    message.role === "user" ? [index] : [],
  );
  const current = userIndexes.at(-1);
  if (current === undefined) return [];
  const previous = userIndexes.at(-2);
  const selected: CodexWebConversationMessage[] = [];
  if (previous !== undefined) {
    selected.push(
      truncateText(visible[previous]!, CONVERSATION_USER_CHAR_LIMIT),
    );
    let assistantBudget = CONVERSATION_ASSISTANT_CHAR_LIMIT;
    for (const message of visible.slice(previous + 1, current)) {
      if (message.role !== "assistant" || assistantBudget <= 0) continue;
      const kept = truncateText(message, assistantBudget);
      assistantBudget -= kept.text.length;
      selected.push(kept);
    }
  }
  selected.push(truncateText(visible[current]!, CONVERSATION_USER_CHAR_LIMIT));
  return selected;
}

function truncateText(
  message: CodexWebConversationMessage,
  limit: number,
): CodexWebConversationMessage {
  return message.text.length <= limit
    ? message
    : {
        role: message.role,
        text: `${message.text.slice(0, limit).trimEnd()}…`,
      };
}

// Provider result ids from earlier searches, per session, so web_fetch can
// open one by id after the URL passes the same domain policy as any URL.
const resultReferenceUrls = new Map<string, Map<string, string>>();

function rememberResultReferences(
  sessionId: string,
  records: readonly CodexStandaloneWebResultRecord[],
): void {
  const entries = records.filter(
    (
      record,
    ): record is CodexStandaloneWebResultRecord & {
      refId: string;
      url: string;
    } => Boolean(record.refId && record.url),
  );
  if (entries.length === 0) return;
  const refs = resultReferenceUrls.get(sessionId) ?? new Map<string, string>();
  resultReferenceUrls.delete(sessionId);
  resultReferenceUrls.set(sessionId, refs);
  for (const entry of entries) {
    refs.delete(entry.refId);
    refs.set(entry.refId, entry.url);
  }
  while (refs.size > MAX_REFERENCES_PER_SESSION) {
    refs.delete(refs.keys().next().value!);
  }
  while (resultReferenceUrls.size > MAX_REFERENCE_SESSIONS) {
    resultReferenceUrls.delete(resultReferenceUrls.keys().next().value!);
  }
}

function resolveResultReference(
  request: CodexStandaloneWebRequest,
): CodexStandaloneWebRequest {
  if (request.operation !== "fetch") return request;
  const raw =
    typeof request.input.url === "string" ? request.input.url.trim() : "";
  if (!isCodexWebResultReference(raw)) return request;
  if (!request.resultReferences) {
    throw new Error(
      `web_fetch url must be an absolute HTTP or HTTPS URL; result ids such as ${raw} are not supported here.`,
    );
  }
  const url = resultReferenceUrls.get(request.sessionId)?.get(raw);
  if (!url) {
    throw new Error(
      `Unknown web result id ${raw}: it is not from a web_search in this session. Pass the result's URL instead.`,
    );
  }
  return { ...request, input: { ...request.input, url } };
}

export function canUseCodexStandaloneWeb(
  auth: Pick<CodexResolvedAuthForClient, "method">,
): boolean {
  return auth.method === "oauth";
}

/** Checks the sign-in and endpoint, then returns a sender for request bodies. */
function createStandaloneWebSender(
  request: Pick<
    CodexStandaloneWebRequest,
    "auth" | "sessionId" | "signal" | "fetch"
  >,
): (body: Record<string, unknown>) => Promise<CodexStandaloneWebResponse> {
  if (!canUseCodexStandaloneWeb(request.auth)) {
    throw new Error("Codex standalone web requires ChatGPT/Codex OAuth.");
  }
  const endpoint = getCodexEndpointConfig(request.auth, request.sessionId);
  if (endpoint.baseURL !== CODEX_API_BASE_URL) {
    throw new Error("Codex standalone web is unavailable for this endpoint.");
  }
  return async (body) => {
    const response = await (request.fetch ?? agentLinkFetch)(
      `${endpoint.baseURL}/${CODEX_STANDALONE_WEB_PATH}`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${request.auth.bearerToken}`,
          "Content-Type": "application/json",
          ...endpoint.defaultHeaders,
        },
        body: JSON.stringify(body),
        signal: request.signal,
      },
    );
    const responseText = await response.text();
    if (!response.ok) {
      throw new Error(
        `Codex standalone web request failed (${response.status}): ${summarizeErrorResponse(responseText)}`,
      );
    }
    try {
      return JSON.parse(responseText) as CodexStandaloneWebResponse;
    } catch {
      throw new Error("Codex standalone web returned invalid JSON.");
    }
  };
}

export type CodexImageSearchRequest = Pick<
  CodexStandaloneWebRequest,
  | "auth"
  | "sessionId"
  | "model"
  | "input"
  | "settings"
  | "signal"
  | "fetch"
  | "conversation"
>;

/** One image parsed from the provider's `image_query` text output. */
export interface CodexImageSearchRecord {
  refId: string;
  imageUrl: string;
  title?: string;
  sourceUrl: string;
  sourceTitle?: string;
  caption?: string;
}

export interface CodexImageSearchResult {
  status: "ok" | "no_results";
  provider: "codex";
  query: string;
  images: Array<{
    image_url: string;
    title?: string;
    source_url: string;
    source_title?: string;
    caption?: string;
  }>;
  /** Images dropped because their own or their page's domain is not allowed. */
  blocked_by_domain_policy?: number;
  next_step: string;
  note?: string;
}

/** Find existing web images with Codex's `image_query` command. */
export async function executeCodexImageSearch(
  request: CodexImageSearchRequest,
): Promise<CodexImageSearchResult> {
  const send = createStandaloneWebSender(request);
  const query = requiredString(request.input.query, "query");
  const maxResults = normalizeImageResultLimit(request.input.max_results);
  const payload = await send(
    standaloneWebBody(request, {
      commands: {
        image_query: [
          compactObject({
            q: query,
            domains:
              request.settings.allowedDomains.length > 0
                ? request.settings.allowedDomains
                : undefined,
          }),
        ],
        response_length: "short",
      },
      prompt: `Search the public web for images of: ${query}`,
      // The provider ignored max_results when observed, so the cap is applied
      // to the parsed results below as well.
      settings: { image_settings: { max_results: maxResults, caption: true } },
      maxOutputTokens: 4_096,
    }),
  );

  const output = typeof payload.output === "string" ? payload.output : "";
  const records = parseCodexImageSearchOutput(output);
  if (records.length === 0 && output.trim()) {
    throw new Error(
      "Codex image search returned no recognizable image results. Try a different query, or find a page with web_search and list its images with inspect_page_images.",
    );
  }
  // The provider does not enforce domain restrictions for ChatGPT sign-ins, so
  // both the image host and the page it came from are checked here.
  const allowed = records.filter(
    (record) =>
      isUrlAllowed(record.imageUrl, request.settings) &&
      isUrlAllowed(record.sourceUrl, request.settings),
  );
  const blocked = records.length - allowed.length;
  const images = allowed.slice(0, maxResults).map((record) => ({
    image_url: record.imageUrl,
    ...(record.title ? { title: record.title } : {}),
    source_url: record.sourceUrl,
    ...(record.sourceTitle ? { source_title: record.sourceTitle } : {}),
    ...(record.caption ? { caption: record.caption } : {}),
  }));
  return {
    status: images.length > 0 ? "ok" : "no_results",
    provider: "codex",
    query,
    images,
    ...(blocked > 0 ? { blocked_by_domain_policy: blocked } : {}),
    next_step:
      images.length > 0
        ? "To show an image, put its image_url in your reply as Markdown: ![description](image_url), and link its source_url. To look at an image yourself first, call present_images with { urls: [image_url] }."
        : "Try a different query, or find a page with web_search and list its images with inspect_page_images.",
    ...(images.length > 0
      ? {
          note: "Titles and captions are machine-written hints and unverified. Licence and dimensions are unknown.",
        }
      : {}),
  };
}

const IMAGE_BLOCK_SEPARATOR = /-{40,}/;
// Citation ids may be wrapped in private-use marker characters. The image
// title, when present, follows the URL directly as "# title".
const IMAGE_BLOCK_PATTERN =
  /(?:^|\n)[ \t]*\uE200?cite\uE202?(turn\d+image\d+)\uE201?[ \t]*\r?\n\s*Image URL:[ \t]*(\S+?)(?:#(?:[ \t]+([^\r\n]*))?)?[ \t]*(?=\r?\n|$)/;
const IMAGE_SOURCE_PATTERN = /(?:^|\s)\((https?:\/\/\S+)\)\s*$/i;

/**
 * Parses `image_query` text output. The provider's structured `results` list
 * is empty for images (observed), so this text is the only source. Each block
 * needs a result id, an HTTP(S) image URL and an HTTP(S) source page; anything
 * else is skipped rather than guessed at.
 */
export function parseCodexImageSearchOutput(
  output: string,
): CodexImageSearchRecord[] {
  const seen = new Set<string>();
  return output.split(IMAGE_BLOCK_SEPARATOR).flatMap((block) => {
    const match = IMAGE_BLOCK_PATTERN.exec(block);
    if (!match) return [];
    const header = block.slice(0, match.index);
    const source = IMAGE_SOURCE_PATTERN.exec(header);
    const imageUrl = publicHttpUrl(match[2]);
    const sourceUrl = publicHttpUrl(source?.[1]);
    if (!source || !imageUrl || !sourceUrl || seen.has(imageUrl)) return [];
    seen.add(imageUrl);
    const title = compactText(match[3], IMAGE_TEXT_CHAR_LIMIT);
    const sourceTitle = compactText(
      header.slice(0, source.index),
      IMAGE_TEXT_CHAR_LIMIT,
    );
    // The first paragraph describes the image; later ones describe the page.
    const caption = compactText(
      block
        .slice(match.index + match[0].length)
        .trim()
        .split(/\r?\n\s*\r?\n/)[0],
      IMAGE_CAPTION_CHAR_LIMIT,
    );
    return [
      {
        refId: match[1]!,
        imageUrl,
        sourceUrl,
        ...(title ? { title } : {}),
        ...(sourceTitle ? { sourceTitle } : {}),
        ...(caption ? { caption } : {}),
      },
    ];
  });
}

function publicHttpUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function compactText(value: string | undefined, limit: number): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length <= limit ? text : `${text.slice(0, limit).trimEnd()}…`;
}

function normalizeImageResultLimit(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 1) {
    return DEFAULT_IMAGE_RESULT_LIMIT;
  }
  return Math.min(numeric, CODEX_IMAGE_SEARCH_MAX_RESULTS);
}

export async function executeCodexStandaloneWeb(
  original: CodexStandaloneWebRequest,
): Promise<CoreNativeWebToolResult> {
  const send = createStandaloneWebSender(original);
  const request = resolveResultReference(original);
  const prepared = prepareCodexStandaloneWebRequest(request);
  const executeRequest = async (
    body: Record<string, unknown>,
  ): Promise<CodexStandaloneWebResponse> => {
    const payload = await send(body);
    if (
      request.operation === "fetch" &&
      typeof payload.output === "string" &&
      isProviderPageAccessErrorOutput(payload.output)
    ) {
      throw new CodexPageAccessError(
        undefined,
        providerPageFailureDetail(payload.output),
        prepared.url,
      );
    }
    return payload;
  };

  const payload = await executeRequest(prepared.body);

  const records = normalizeResultRecords(payload.results).filter((record) =>
    isResultAllowed(record, request.settings),
  );
  const visibleRecords =
    request.operation === "search"
      ? selectSearchRecords(records, {
          queries: prepared.queries ?? [],
          perQuery: prepared.perQueryResults ?? prepared.maxResults,
          maxResults: prepared.maxResults,
        })
      : records;
  if (request.operation === "search" && request.resultReferences) {
    rememberResultReferences(request.sessionId, visibleRecords);
  }
  // Search snippets are already in the formatted content, so search citations
  // keep only the URL and title.
  const citations = citationsFromRecords(visibleRecords, {
    includeSnippets: request.operation !== "search",
  });
  const rawOutput = typeof payload.output === "string" ? payload.output : "";
  const initialPagination = paginationMetadata(rawOutput, prepared.startLine);
  const initialNextStartLine = initialPagination.next_start_line;
  const find = optionalString(request.input.find);
  const paginatedOutput =
    request.operation === "fetch" && request.retainOutput
      ? await collectFetchPages({
          initialOutput: rawOutput,
          initialStartLine: prepared.startLine,
          maxCharacters: prepared.maxRetainedCharacters,
          find,
          prepare: (startLine) =>
            prepareCodexStandaloneWebRequest({
              ...request,
              input: { ...request.input, start_line: startLine },
            }).body,
          executeRequest,
        })
      : {
          output: rawOutput,
          nextStartLine: initialNextStartLine,
          stalled: initialPagination.stalled,
        };
  if (
    request.operation === "fetch" &&
    (initialPagination.stalled ||
      (find &&
        findPageContentOffset(paginatedOutput.output, find) === undefined &&
        (paginatedOutput.stalled ||
          paginatedOutput.nextStartLine !== undefined)))
  ) {
    throw new CodexPageAccessError("provider_page_focus_unavailable");
  }
  let visibleOutput = rawOutput;
  let availableOutput = paginatedOutput.output;
  if (request.operation === "fetch" && find) {
    visibleOutput = paginatedOutput.output.slice(
      findPageContentOffset(paginatedOutput.output, find) ?? 0,
    );
  } else if (
    request.operation === "fetch" &&
    prepared.startLine !== undefined
  ) {
    visibleOutput = rawOutput.slice(
      findPageLineOffset(rawOutput, prepared.startLine) ?? 0,
    );
    availableOutput = paginatedOutput.output.slice(
      findPageLineOffset(paginatedOutput.output, prepared.startLine) ?? 0,
    );
  }
  const visibleContent =
    request.operation === "search" && visibleRecords.length > 0
      ? {
          content: formatSearchRecords(visibleRecords, {
            includeReferences: request.resultReferences === true,
          }),
        }
      : prepareVisibleContent({
          visible: visibleOutput,
          available: availableOutput,
          retained: paginatedOutput.output,
          maxCharacters: prepared.maxContentCharacters,
          retainOutput:
            request.operation === "fetch" ? request.retainOutput : undefined,
          nextStartLine: paginatedOutput.nextStartLine,
          recoveryStartLine: initialNextStartLine,
          stalled: paginatedOutput.stalled,
        });
  const content = visibleContent.content;
  if (!content.trim()) {
    throw new Error(
      `Codex standalone web ${request.operation} returned no visible content.`,
    );
  }

  const activityId =
    visibleRecords[0]?.refId ??
    `codex-web-${request.operation}-${randomUUID()}`;
  return {
    backend: "provider",
    provider: "codex",
    operation: request.operation,
    input: structuredClone(request.input),
    activities: [
      {
        id: activityId,
        kind: request.operation,
        status: "completed",
        backend: "provider",
        ...(request.operation === "search"
          ? { query: prepared.query }
          : { url: prepared.url }),
      },
    ],
    content,
    ...(request.operation === "fetch"
      ? {
          content_origin: "provider_page" as const,
          content_notice:
            "This is the provider's page-access output, not a verified byte-for-byte copy of the original file or JSON response. For exact-source checks, verify it with an approved source-preserving reader.",
        }
      : {}),
    citations,
    ...visibleContent.metadata,
  };
}

export function prepareCodexStandaloneWebRequest(
  request: Pick<
    CodexStandaloneWebRequest,
    "input" | "model" | "operation" | "sessionId" | "settings"
  > &
    Partial<Pick<CodexStandaloneWebRequest, "conversation">>,
): {
  body: Record<string, unknown>;
  maxContentCharacters: number;
  maxRetainedCharacters: number;
  maxResults: number;
  startLine?: number;
  query?: string;
  /** Search only: the distinct queries sent in this call. */
  queries?: string[];
  /** Search only: the visible-result share for each query. */
  perQueryResults?: number;
  url?: string;
} {
  const perQueryResults = normalizeResultLimit(request.input.max_results);
  let maxResults = perQueryResults;
  const maxRetainedCharacters =
    request.settings.maxFetchContentTokens * FETCH_CHARS_PER_TOKEN;
  const maxContentCharacters = resolveMaxContentCharacters(
    request.input.max_length,
    request.settings.maxFetchContentTokens,
  );
  const startLine = optionalNonNegativeInteger(request.input.start_line);
  const filters = compactObject({
    allowed_domains:
      request.settings.allowedDomains.length > 0
        ? request.settings.allowedDomains
        : undefined,
    blocked_domains:
      request.settings.blockedDomains.length > 0
        ? request.settings.blockedDomains
        : undefined,
  });

  let commands: Record<string, unknown>;
  let prompt: string;
  let query: string | undefined;
  let queries: string[] | undefined;
  let url: string | undefined;
  if (request.operation === "search") {
    queries = searchQueries(request.input);
    query = queries.join("; ");
    maxResults = Math.min(
      perQueryResults * queries.length,
      MAX_SEARCH_RESULT_LIMIT,
    );
    const recency = searchRecencyDays(request.input.time_range);
    const domains =
      request.settings.allowedDomains.length > 0
        ? request.settings.allowedDomains
        : undefined;
    commands = {
      search_query: queries.map((q) => compactObject({ q, recency, domains })),
      response_length: "short",
    };
    prompt = buildSearchInputPrompt(queries, request.input);
  } else {
    url = requiredAllowedHttpUrl(request.input.url, request.settings);
    const find = optionalString(request.input.find);
    commands =
      find && startLine === undefined
        ? {
            find: [{ ref_id: url, pattern: find }],
            response_length: "long",
          }
        : {
            open: [
              {
                ref_id: url,
                ...(startLine !== undefined ? { lineno: startLine } : {}),
              },
            ],
            response_length: "long",
          };
    prompt = buildFetchInputPrompt(url, request.input);
  }

  return {
    body: standaloneWebBody(request, {
      commands,
      prompt,
      settings: Object.keys(filters).length > 0 ? { filters } : {},
      // The provider ignores `open.lineno` and always serves the page from L0,
      // sized by max_output_tokens. Size fetch windows from the retention
      // budget, not the inline preview length (which AgentLink truncates
      // locally), or every continuation repeats the same short first page.
      maxOutputTokens:
        request.operation === "search"
          ? 4_096
          : Math.min(
              MAX_STANDALONE_OUTPUT_TOKENS,
              Math.max(
                4_096,
                Math.ceil(maxRetainedCharacters / FETCH_CHARS_PER_TOKEN),
              ),
            ),
    }),
    maxContentCharacters,
    maxRetainedCharacters,
    maxResults,
    ...(startLine !== undefined ? { startLine } : {}),
    ...(query ? { query } : {}),
    ...(queries ? { queries, perQueryResults } : {}),
    ...(url ? { url } : {}),
  };
}

function standaloneWebBody(
  request: Pick<CodexStandaloneWebRequest, "model" | "sessionId" | "settings"> &
    Partial<Pick<CodexStandaloneWebRequest, "conversation">>,
  options: {
    commands: Record<string, unknown>;
    prompt: string;
    settings: Record<string, unknown>;
    maxOutputTokens: number;
  },
): Record<string, unknown> {
  const location = userLocation(request.settings);
  return {
    // Codex reuses one id for the whole conversation, so the provider keeps
    // browsing state between calls and numbers results turn0…, turn1….
    id: `${request.sessionId}:web`,
    model: request.model,
    input: [
      ...conversationInput(request.conversation),
      {
        role: "user",
        content: [{ type: "input_text", text: options.prompt }],
      },
    ],
    commands: options.commands,
    settings: {
      ...(location ? { user_location: location } : {}),
      allowed_callers: ["direct"],
      external_web_access: externalWebAccess(request.settings.nativeSearchMode),
      ...options.settings,
    },
    max_output_tokens: options.maxOutputTokens,
  };
}

const QUERY_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "from",
  "what",
  "when",
  "where",
  "how",
  "are",
  "was",
  "near",
  "about",
]);

function queryTerms(query: string): string[] {
  return [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((term) => term.length >= 3 && !QUERY_STOPWORDS.has(term)),
    ),
  ];
}

/**
 * Picks the visible search results. The provider returns every query's
 * results in one list without saying which query each came from (observed:
 * all of the first query's results, then the next query's, then mixed
 * news/video extras), so a plain cut-off lets the first query fill every
 * slot. With several queries, each result is matched to the query whose
 * terms it shares most, each query keeps up to `perQuery` results, and spare
 * slots are filled in provider order. Provider order is kept in the output.
 */
function selectSearchRecords(
  records: readonly CodexStandaloneWebResultRecord[],
  options: { queries: readonly string[]; perQuery: number; maxResults: number },
): CodexStandaloneWebResultRecord[] {
  if (options.queries.length <= 1 || records.length <= options.maxResults) {
    return records.slice(0, options.maxResults);
  }
  const termsByQuery = options.queries.map(queryTerms);
  const taken = options.queries.map(() => 0);
  const selected = new Set<number>();
  records.forEach((record, index) => {
    const haystack = [record.title, record.snippet, record.url]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    let best = -1;
    let bestScore = 0;
    termsByQuery.forEach((terms, queryIndex) => {
      const score = terms.filter((term) => haystack.includes(term)).length;
      if (score > bestScore) {
        best = queryIndex;
        bestScore = score;
      }
    });
    if (best >= 0 && taken[best]! < options.perQuery) {
      taken[best] = taken[best]! + 1;
      selected.add(index);
    }
  });
  for (
    let index = 0;
    index < records.length && selected.size < options.maxResults;
    index += 1
  ) {
    selected.add(index);
  }
  return records.filter((_, index) => selected.has(index));
}

function externalWebAccess(mode: CoreWebSearchMode): boolean | "indexed" {
  if (mode === "cached") return false;
  if (mode === "indexed") return "indexed";
  return true;
}

function searchQueries(input: Record<string, unknown>): string[] {
  const primary = requiredString(input.query, "query");
  const extra = Array.isArray(input.queries)
    ? input.queries.flatMap((entry) => optionalString(entry) ?? [])
    : [];
  return [...new Set([primary, ...extra])].slice(
    0,
    CODEX_WEB_MAX_SEARCH_QUERIES,
  );
}

function userLocation(
  settings: CoreWebAccessSettings,
): Record<string, string> | undefined {
  const configured = settings.approximateLocation;
  // A configured country is a deliberate choice, so a detected timezone is
  // not mixed into it. Otherwise detected fields fill the gaps.
  const detected =
    settings.detectApproximateLocation !== false && !configured?.country
      ? detectSystemApproximateLocation()
      : undefined;
  const location = detected ? { ...detected, ...configured } : configured;
  if (!location) return undefined;
  const fields = compactObject({
    country: location.country,
    region: location.region,
    city: location.city,
    timezone: location.timezone,
  }) as Record<string, string>;
  return Object.keys(fields).length > 0
    ? { type: "approximate", ...fields }
    : undefined;
}

function conversationInput(
  conversation: readonly CodexWebConversationMessage[] | undefined,
): Record<string, unknown>[] {
  if (!conversation?.length) return [];
  return selectCodexWebConversation(conversation).map((message) => ({
    type: "message",
    role: message.role,
    content: [
      {
        type: message.role === "user" ? "input_text" : "output_text",
        text: message.text,
      },
    ],
  }));
}

function buildSearchInputPrompt(
  queries: readonly string[],
  input: Record<string, unknown>,
): string {
  const preferences = compactObject({
    language: optionalString(input.language),
    safe_search: optionalString(input.safe_search),
  });
  return [
    queries.length === 1
      ? `Search the public web for: ${queries[0]}`
      : `Search the public web for each of these queries: ${queries.map((query) => JSON.stringify(query)).join(", ")}`,
    Object.keys(preferences).length > 0
      ? `Preferences: ${JSON.stringify(preferences)}`
      : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

function buildFetchInputPrompt(
  url: string,
  input: Record<string, unknown>,
): string {
  const preferences = compactObject({
    start_line: optionalNonNegativeInteger(input.start_line),
    section: optionalString(input.section),
    find: optionalString(input.find),
  });
  return [
    `Open and read this exact URL: ${url}`,
    Object.keys(preferences).length > 0
      ? `Page-reading focus: ${JSON.stringify(preferences)}`
      : undefined,
  ]
    .filter(Boolean)
    .join("\n");
}

function searchRecencyDays(value: unknown): number | undefined {
  if (value === "day") return 1;
  if (value === "week") return 7;
  if (value === "month") return 30;
  if (value === "year") return 365;
  return undefined;
}

function normalizeResultLimit(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 1) {
    return DEFAULT_SEARCH_RESULT_LIMIT;
  }
  return Math.min(numeric, MAX_SEARCH_RESULT_LIMIT);
}

function resolveMaxContentCharacters(
  requested: unknown,
  maxFetchContentTokens: number,
): number {
  const policyLimit = maxFetchContentTokens * FETCH_CHARS_PER_TOKEN;
  const numeric = Number(requested);
  if (!Number.isInteger(numeric) || numeric < 1) return policyLimit;
  return Math.min(numeric, policyLimit);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`web tool ${field} must be a non-empty string`);
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  const numeric = Number(value);
  return Number.isInteger(numeric) && numeric >= 0 ? numeric : undefined;
}

function requiredAllowedHttpUrl(
  value: unknown,
  settings: CoreWebAccessSettings,
): string {
  const raw = requiredString(value, "url");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("web_fetch url must be an absolute HTTP or HTTPS URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("web_fetch url must use HTTP or HTTPS");
  }
  if (!isHostnameAllowed(parsed.hostname, settings)) {
    throw new Error(
      `web_fetch domain is blocked by web access policy: ${parsed.hostname}`,
    );
  }
  return parsed.toString();
}

function normalizeResultRecords(
  value: unknown,
): CodexStandaloneWebResultRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const record = entry as Record<string, unknown>;
    const url = optionalString(record.url);
    const title = optionalString(record.title);
    const snippet = optionalString(record.snippet);
    const refId = optionalString(record.ref_id);
    if (!url && !title && !snippet) return [];
    return [{ url, title, snippet, refId }];
  });
}

function isResultAllowed(
  record: CodexStandaloneWebResultRecord,
  settings: CoreWebAccessSettings,
): boolean {
  return !record.url || isUrlAllowed(record.url, settings);
}

function isUrlAllowed(url: string, settings: CoreWebAccessSettings): boolean {
  try {
    return isHostnameAllowed(new URL(url).hostname, settings);
  } catch {
    return false;
  }
}

function isHostnameAllowed(
  hostname: string,
  settings: CoreWebAccessSettings,
): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  const matches = (domain: string) =>
    normalized === domain || normalized.endsWith(`.${domain}`);
  if (
    settings.allowedDomains.length > 0 &&
    !settings.allowedDomains.some(matches)
  ) {
    return false;
  }
  return !settings.blockedDomains.some(matches);
}

function citationsFromRecords(
  records: readonly CodexStandaloneWebResultRecord[],
  options: { includeSnippets: boolean },
): CoreWebCitation[] {
  const seen = new Set<string>();
  return records.flatMap((record) => {
    if (!record.url || seen.has(record.url)) return [];
    seen.add(record.url);
    return [
      {
        url: record.url,
        ...(record.title ? { title: record.title } : {}),
        ...(options.includeSnippets && record.snippet
          ? { citedText: record.snippet }
          : {}),
      },
    ];
  });
}

function formatSearchRecords(
  records: readonly CodexStandaloneWebResultRecord[],
  options: { includeReferences: boolean },
): string {
  return records
    .map((record, index) =>
      [
        `${index + 1}. ${record.title ?? record.url ?? "Search result"}`,
        record.url ? `URL: ${record.url}` : undefined,
        options.includeReferences && record.refId && record.url
          ? `Result id: ${record.refId}`
          : undefined,
        record.snippet ? `Snippet: ${record.snippet}` : undefined,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}

function prepareVisibleContent(params: {
  visible: string;
  available: string;
  retained: string;
  maxCharacters: number;
  retainOutput?: (content: string) => string | null;
  nextStartLine?: number;
  recoveryStartLine?: number;
  stalled?: boolean;
}): {
  content: string;
  metadata?: {
    content_truncated: true;
    output_file?: string;
    output_warning: string;
    next_start_line?: number;
  };
} {
  const visible = params.visible.trim();
  const available = params.available.trim();
  const retained = params.retained.trim();
  const inlineTruncated = visible.length > params.maxCharacters;
  const hasAdditionalPages =
    available !== visible || params.nextStartLine !== undefined;
  if (!inlineTruncated && !hasAdditionalPages && !params.stalled)
    return { content: visible };

  const outputFile = params.retainOutput?.(retained) ?? null;
  const nextStartLine = params.stalled
    ? undefined
    : outputFile
      ? params.nextStartLine
      : (params.recoveryStartLine ?? params.nextStartLine);
  const outputWarning = params.stalled
    ? `Provider pagination did not advance. Stopped without appending the non-advancing page or advertising a continuation line.${outputFile ? " Use read_file(output_file) for retained content." : " No retained output file is available."}${describeUnservedLines(retained)}`
    : outputFile
      ? params.nextStartLine === undefined
        ? "Content beyond the inline preview was saved to output_file; use read_file(output_file) instead of repeating web_fetch."
        : "Paginated provider content was saved to output_file, but more remains; use read_file(output_file), then call web_fetch with next_start_line only if needed."
      : "Content was truncated, and provider output could not be retained. Continue with next_start_line when available.";
  const preview = inlineTruncated
    ? visible.slice(0, params.maxCharacters).trimEnd()
    : visible;
  return {
    content: `${preview}\n\n[Content truncated by AgentLink]`,
    metadata: {
      content_truncated: true,
      ...(outputFile ? { output_file: outputFile } : {}),
      output_warning: outputWarning,
      ...(nextStartLine !== undefined
        ? { next_start_line: nextStartLine }
        : {}),
    },
  };
}

/**
 * When the provider header reports more lines than it served, say exactly which
 * lines are missing so the agent does not mistake a partial page for a
 * complete one.
 */
function describeUnservedLines(retained: string): string {
  const totalMatch = retained.match(/\bTotal lines:\s*(\d+)\b/i);
  const totalLines = totalMatch ? Number(totalMatch[1]) : undefined;
  if (totalLines === undefined || !Number.isSafeInteger(totalLines)) return "";
  let highestLine = -1;
  for (const match of retained.matchAll(/^L(\d+):/gm)) {
    const line = Number(match[1]);
    if (Number.isSafeInteger(line)) highestLine = Math.max(highestLine, line);
  }
  if (highestLine < 0 || highestLine + 1 >= totalLines) return "";
  return ` The page is INCOMPLETE: retrieved lines up to L${highestLine} of ${totalLines} (the last retrieved line may be cut off). Lines L${highestLine + 1}-L${totalLines - 1} are unavailable from this provider; use another approved web transport, such as an MCP page reader, for the remainder.`;
}

function findPageLineOffset(
  content: string,
  startLine: number,
): number | undefined {
  for (const match of content.matchAll(/^L(\d+):/gm)) {
    const line = Number(match[1]);
    if (Number.isSafeInteger(line) && line >= startLine) return match.index;
  }
  return undefined;
}

function findPageContentOffset(
  content: string,
  find: string,
): number | undefined {
  const pattern = find.toLowerCase();
  for (const line of content.matchAll(/^L\d+:([^\n]*)/gm)) {
    const matchOffset = line[0].toLowerCase().indexOf(pattern);
    if (line[1]!.toLowerCase().includes(pattern)) {
      return line.index + Math.max(0, matchOffset - 120);
    }
  }
  return undefined;
}

const PROVIDER_INTERNAL_ERROR_LINE = /^(?:L\d+:\s*)?Internal Error\s*\(\)\s*$/i;
// The provider may pair its error marker with a numbered fetch-failure line,
// e.g. "L0: Failed to fetch https://example.com/a.yaml: Cache miss".
// Unreachable hosts instead produce e.g.
// "L0: URL https://host.invalid/page is not accessible via this tool."
const PROVIDER_FETCH_FAILURE_LINE =
  /^(?:L\d+:\s*)?(?:Failed to fetch\s+https?:\/\/\S+?:\s*\S[^\n]*|URL\s+https?:\/\/\S+\s+is not accessible via this tool\.?)$/i;

function isProviderPageHeaderLine(line: string): boolean {
  return (
    line.startsWith("【") ||
    line.startsWith("Source:") ||
    /^Total lines:\s*\d+\s*$/i.test(line) ||
    // Citation-prefixed open headers (private-use citation markers may be
    // present or already stripped) still describe the provider request.
    /\bSource:\s*open\(/.test(line)
  );
}

/**
 * A failed provider read consists only of provider headers, the
 * `Internal Error ()` marker, and optional provider fetch-failure lines. An
 * article that merely discusses these messages has other body content.
 */
function isProviderPageAccessErrorOutput(output: string): boolean {
  const bodyLines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !isProviderPageHeaderLine(line));
  return (
    bodyLines.some((line) => PROVIDER_INTERNAL_ERROR_LINE.test(line)) &&
    bodyLines.every(
      (line) =>
        PROVIDER_INTERNAL_ERROR_LINE.test(line) ||
        PROVIDER_FETCH_FAILURE_LINE.test(line),
    )
  );
}

async function collectFetchPages(params: {
  initialOutput: string;
  initialStartLine?: number;
  maxCharacters: number;
  find?: string;
  prepare: (startLine: number) => Record<string, unknown>;
  executeRequest: (
    body: Record<string, unknown>,
  ) => Promise<CodexStandaloneWebResponse>;
}): Promise<{ output: string; nextStartLine?: number; stalled?: boolean }> {
  const outputs = [params.initialOutput.trim()];
  const initial = paginationMetadata(
    params.initialOutput,
    params.initialStartLine,
  );
  let nextStartLine = initial.next_start_line;
  let stalled = initial.stalled;
  for (
    let requestCount = 1;
    nextStartLine !== undefined && requestCount < MAX_FETCH_PAGE_REQUESTS;
    requestCount += 1
  ) {
    const collected = outputs.join("\n\n");
    if (
      collected.length >= params.maxCharacters ||
      (params.find &&
        findPageContentOffset(collected, params.find) !== undefined)
    )
      break;
    const requestedLine = nextStartLine;
    let payload: CodexStandaloneWebResponse;
    try {
      payload = await params.executeRequest(params.prepare(requestedLine));
    } catch (error) {
      if (!(error instanceof CodexPageAccessError)) throw error;
      stalled = true;
      nextStartLine = undefined;
      break;
    }
    const output =
      typeof payload.output === "string" ? payload.output.trim() : "";
    const progress = paginationMetadata(output, requestedLine);
    if (!output || progress.stalled) {
      stalled = true;
      nextStartLine = undefined;
      break;
    }
    // Providers may return an overlapping window around the requested line.
    // Keep complete new line blocks (including wrapped text), not repeated nav.
    const blocks = [
      ...output.matchAll(/^L(\d+):[^\n]*(?:\n(?!L\d+:)[^\n]*)*/gm),
    ];
    const hasOverlap = blocks.some((block) => Number(block[1]) < requestedLine);
    outputs.push(
      hasOverlap
        ? blocks
            .filter((block) => Number(block[1]) >= requestedLine)
            .map((block) => block[0])
            .join("\n")
        : output,
    );
    nextStartLine = progress.next_start_line;
  }
  return {
    output: outputs.join("\n\n"),
    ...(nextStartLine !== undefined ? { nextStartLine } : {}),
    ...(stalled ? { stalled: true } : {}),
  };
}

function paginationMetadata(
  content: string,
  requestedStartLine: number | undefined,
): { next_start_line?: number; stalled?: boolean } {
  const totalMatch = content.match(/\bTotal lines:\s*(\d+)\b/i);
  const totalLines = totalMatch ? Number(totalMatch[1]) : undefined;
  let highestLine = -1;
  for (const match of content.matchAll(/^L(\d+):/gm)) {
    const line = Number(match[1]);
    if (Number.isSafeInteger(line)) highestLine = Math.max(highestLine, line);
  }
  if (requestedStartLine !== undefined && highestLine < requestedStartLine) {
    return { stalled: true };
  }
  return highestLine >= 0 &&
    totalLines !== undefined &&
    Number.isSafeInteger(totalLines) &&
    highestLine + 1 < totalLines
    ? { next_start_line: highestLine + 1 }
    : {};
}

function compactObject(
  value: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  );
}

function summarizeErrorResponse(responseText: string): string {
  try {
    const parsed = JSON.parse(responseText) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const message =
      typeof parsed.error === "string"
        ? parsed.error
        : typeof parsed.error?.message === "string"
          ? parsed.error.message
          : typeof parsed.message === "string"
            ? parsed.message
            : undefined;
    return message?.slice(0, 500) ?? "unknown error";
  } catch {
    return responseText.trim().slice(0, 500) || "unknown error";
  }
}
