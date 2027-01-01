/**
 * Client for ChatGPT's hosted Sound tools (effects, ambience, music, speech).
 *
 * The endpoint uses the ChatGPT login rather than MCP OAuth, so it does not go
 * through McpClientHub. A submission spends the user's quota: it is sent at
 * most once, and only read-only lookups (clip status, voices) are repeated.
 */
import {
  Client,
  SdkHttpError,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { ResultSchema } from "@modelcontextprotocol/core";

import { getCodexOriginator, getCodexUserAgent } from "@agentlink/core/codex";

const ENDPOINT = new URL("https://chatgpt.com/backend-api/ps/mcp");
const CONNECT_TIMEOUT_MS = 60_000;
const SUBMIT_TIMEOUT_MS = 180_000;
const LOOKUP_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const DEFAULT_POLL_SECONDS = 10;
const MAX_POLL_SECONDS = 60;
const MAX_WAV_BYTES = 116_000_000;
const MAX_STATE_BYTES = 10 * 1024 * 1024;
const LOOKUP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];
const CONNECTOR_SCOPE = "api.connectors.invoke";

export const CODEX_SOUND_MAX_SECONDS = 180;
export const CODEX_SOUND_TASK_ID_PATTERN = /^(?:ag|audiogen)_[a-f0-9]{32}$/;
export const CODEX_VOICE_ID_PATTERN = /^voice_[A-Za-z0-9_-]{1,250}$/;
const MAX_VOICE_DESCRIPTION_LENGTH = 1_000;

export interface CodexSoundAuth {
  bearerToken: string;
  accountId?: string;
}

/**
 * Times are seconds into the clip. OpenAI also accepts `throughout` instead of
 * times, but speech sent that way came back silent.
 */
export interface CodexTranscriptLine {
  text: string;
  start: number;
  end: number;
}

export interface CodexVoice {
  voiceId: string;
  /** Written by whoever made the voice, so treat it as untrusted text. */
  description: string;
}

export interface CodexSoundRequest {
  caption: {
    description: string;
    genres?: string[];
    instruments?: string[];
    keywords?: string[];
    /** Language of the transcript. */
    language?: string;
  };
  seconds: number;
  seed?: number;
  /** Speak the transcript in this voice. */
  voice_id?: string;
  transcript?: CodexTranscriptLine[];
}

export type CodexSoundOutcome =
  | {
      status: "completed";
      taskId?: string;
      wav: Uint8Array;
      /** Continuation data OpenAI returns with the clip (`.dat`). */
      state?: Uint8Array;
      warning?: string;
    }
  | {
      /** The clip may still arrive; look it up again with the task ID. */
      status: "pending" | "unconfirmed" | "unknown" | "download_failed";
      taskId?: string;
      message: string;
    }
  | { status: "failed" | "blocked"; taskId?: string; message: string };

export interface RunCodexSoundTaskOptions {
  auth: CodexSoundAuth;
  /** Refresh the same account's login after a 401. */
  refreshAuth: () => Promise<CodexSoundAuth | null>;
  /** Submit a new clip, or look up one that was already submitted. */
  task: { request: CodexSoundRequest } | { taskId: string };
  timeoutMs: number;
  signal?: AbortSignal;
  /** Awaited before the first wait, so the caller can store the task ID. */
  onAccepted?: (taskId: string) => Promise<void>;
  onWaiting?: (taskId: string, elapsedMs: number) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export class CodexSoundError extends Error {
  constructor(
    message: string,
    /** True when OpenAI may have started, and charged for, the clip. */
    readonly mayHaveSubmitted: boolean,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "CodexSoundError";
  }
}

/**
 * Whether the login carries the permission Codex requests for hosted tools.
 * Undefined when the token does not list its permissions.
 */
export function hasCodexSoundPermission(
  bearerToken: string,
): boolean | undefined {
  try {
    const claims = JSON.parse(
      Buffer.from(bearerToken.split(".")[1] ?? "", "base64url").toString(
        "utf8",
      ),
    ) as { scp?: unknown; scope?: unknown };
    const scopes = claims.scp ?? claims.scope;
    if (Array.isArray(scopes)) return scopes.includes(CONNECTOR_SCOPE);
    if (typeof scopes === "string") {
      return scopes.split(/\s+/).includes(CONNECTOR_SCOPE);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function contentBlocks(result: JsonObject): JsonObject[] {
  const blocks: unknown[] = Array.isArray(result.content) ? result.content : [];
  return blocks.flatMap((block) => {
    const object = asObject(block);
    return object ? [object] : [];
  });
}

/** Service text for the user, without signed links and bounded in length. */
function safeMessage(text: string, fallback: string): string {
  const cleaned = text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link removed]")
    .trim()
    .slice(0, 500);
  return cleaned || fallback;
}

function textBlocks(result: JsonObject): string[] {
  return contentBlocks(result).flatMap((block) =>
    typeof block.text === "string" ? [block.text] : [],
  );
}

/** Structured data, which some replies carry only as JSON text. */
function structuredData(result: JsonObject): JsonObject | undefined {
  const structured = asObject(result.structuredContent);
  if (structured) return structured;
  for (const text of textBlocks(result)) {
    try {
      const data = asObject(JSON.parse(text));
      if (data) return data;
    } catch {
      continue;
    }
  }
  return undefined;
}

interface SoundReply {
  taskId?: string;
  status:
    | "completed"
    | "pending"
    | "unconfirmed"
    | "unknown"
    | "failed"
    | "blocked"
    /** The call itself failed, which says nothing about an existing task. */
    | "call_error";
  pollSeconds: number;
  text: string;
}

const TERMINAL_STATUSES: Record<string, SoundReply["status"]> = {
  blocked: "blocked",
  moderation_blocked: "blocked",
  failed: "failed",
  error: "failed",
  cancelled: "failed",
  canceled: "failed",
  expired: "failed",
  unconfirmed: "unconfirmed",
};

/** The service answers with structured data or plain "Task ID: ..." lines. */
function parseReply(result: JsonObject): SoundReply {
  const texts = textBlocks(result);
  const data = structuredData(result);
  const lines = texts.flatMap((text) => text.split(/\r?\n/));
  const field = (label: string) =>
    lines
      .map((line) => line.trim())
      .find((line) => line.startsWith(`${label}:`))
      ?.slice(label.length + 1)
      .trim();

  const rawTaskId =
    typeof data?.task_id === "string" ? data.task_id : field("Task ID");
  const rawStatus = (
    typeof data?.status === "string" ? data.status : field("Status")
  )?.toLowerCase();
  let status: SoundReply["status"];
  if (rawStatus && TERMINAL_STATUSES[rawStatus]) {
    status = TERMINAL_STATUSES[rawStatus];
  } else if (result.isError === true) {
    status = "call_error";
  } else if (rawStatus === undefined || rawStatus === "completed") {
    status = "completed";
  } else {
    status = rawStatus === "pending" ? "pending" : "unknown";
  }
  const poll = Number(
    data?.retry_after_seconds ??
      data?.poll_after_seconds ??
      field("Retry after")?.split(/\s/)[0],
  );
  return {
    ...(rawTaskId && CODEX_SOUND_TASK_ID_PATTERN.test(rawTaskId)
      ? { taskId: rawTaskId }
      : {}),
    status,
    pollSeconds: Number.isFinite(poll)
      ? Math.min(Math.max(poll, 1), MAX_POLL_SECONDS)
      : DEFAULT_POLL_SECONDS,
    text: texts.join("\n"),
  };
}

interface SoundLink {
  url: URL;
  size?: number;
}

/** Accept only OpenAI's signed storage links; anything else is ignored. */
function findLink(
  result: JsonObject,
  mimeTypes: string[],
  extensions: string[],
  maxBytes: number,
): SoundLink | undefined {
  for (const block of contentBlocks(result)) {
    if (block.type !== "resource_link") continue;
    const declared =
      typeof block.mimeType === "string"
        ? block.mimeType.split(";")[0]!.trim().toLowerCase()
        : undefined;
    const name = typeof block.name === "string" ? block.name : "";
    const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
    if (declared !== undefined && !mimeTypes.includes(declared)) continue;
    if (extension !== undefined && !extensions.includes(extension)) continue;
    // Octet-stream alone does not identify the continuation file.
    if (
      extension === undefined &&
      (declared === undefined || declared === "application/octet-stream")
    ) {
      continue;
    }
    const href = asObject(block._meta)?.["openai/downloadUrl"];
    if (typeof href !== "string" || !URL.canParse(href)) continue;
    const url = new URL(href);
    if (
      url.protocol !== "https:" ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== "" ||
      !/^sdmnt[a-z0-9]+\.oaiusercontent\.com$/.test(url.hostname)
    ) {
      continue;
    }
    const size = typeof block.size === "number" ? block.size : undefined;
    if (size !== undefined && (size <= 0 || size > maxBytes)) continue;
    return { url, ...(size !== undefined ? { size } : {}) };
  }
  return undefined;
}

/** Download without the login: the link itself is the credential. */
async function download(
  link: SoundLink,
  maxBytes: number,
  fetchImpl: typeof fetch,
): Promise<Uint8Array> {
  const response = await fetchImpl(link.url, {
    redirect: "error",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`download returned HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error("download is larger than expected");
    }
    chunks.push(value);
  }
  if (total === 0 || (link.size !== undefined && link.size !== total)) {
    throw new Error("download is incomplete");
  }
  return Buffer.concat(chunks);
}

function isWav(bytes: Uint8Array): boolean {
  const header = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  return header.startsWith("RIFF") && header.endsWith("WAVE");
}

/**
 * Fetch resends a request by itself after HTTP 421 when it can replay the
 * body. A stream can be read only once, so a submission cannot be repeated.
 * The explicit length keeps the request from becoming a chunked upload.
 */
function withSingleUseBody(init: RequestInit | undefined): RequestInit {
  if (typeof init?.body !== "string") return { ...init };
  const bytes = new TextEncoder().encode(init.body);
  const headers = new Headers(init.headers);
  headers.set("content-length", String(bytes.byteLength));
  const singleUse: RequestInit & { duplex: "half" } = {
    ...init,
    headers,
    body: new Blob([bytes]).stream(),
    duplex: "half",
  };
  return singleUse;
}

function httpStatus(error: unknown): number | undefined {
  return error instanceof SdkHttpError ? error.status : undefined;
}

class SoundConnection {
  private session?: {
    client: Client;
    transport: StreamableHTTPClientTransport;
  };

  constructor(
    private auth: CodexSoundAuth,
    private readonly refreshAuth: () => Promise<CodexSoundAuth | null>,
    private readonly fetchImpl: typeof fetch,
  ) {}

  /** Opening a session has no side effects, so an expired login may retry. */
  async open(signal?: AbortSignal): Promise<Client> {
    if (this.session) return this.session.client;
    try {
      return await this.connect(signal);
    } catch (error) {
      if (httpStatus(error) !== 401 || !(await this.refresh())) throw error;
      return await this.connect(signal);
    }
  }

  async refresh(): Promise<boolean> {
    const refreshed = await this.refreshAuth();
    if (!refreshed) return false;
    this.auth = refreshed;
    this.close();
    return true;
  }

  close(): void {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    void session.transport
      .terminateSession()
      .catch(() => undefined)
      .then(() => session.client.close())
      .catch(() => undefined);
  }

  private async connect(signal?: AbortSignal): Promise<Client> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.auth.bearerToken}`,
      "User-Agent": getCodexUserAgent(),
      originator: getCodexOriginator(),
    };
    if (this.auth.accountId) {
      headers["ChatGPT-Account-Id"] = this.auth.accountId;
    }
    const client = new Client({ name: "agentlink", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(ENDPOINT, {
      requestInit: { headers },
      fetch: (url, init) =>
        this.fetchImpl(url, {
          ...withSingleUseBody(init),
          // Never follow a redirect with the login attached.
          redirect: "error",
          ...(init?.method === "DELETE"
            ? { signal: AbortSignal.timeout(5_000) }
            : {}),
        }),
    });
    try {
      await client.connect(transport, {
        timeout: CONNECT_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
    this.session = { client, transport };
    return client;
  }
}

function describeError(error: unknown): string {
  const status = httpStatus(error);
  if (status !== undefined) return `OpenAI returned HTTP ${status}`;
  return safeMessage(
    error instanceof Error ? error.message : String(error),
    "The request failed",
  );
}

/** Read-only, so transient failures and expired sessions may be retried. */
async function lookUp(
  connection: SoundConnection,
  tool: {
    name: "sound.get_audio_result" | "sound.list_voices" | "sound.get_voice";
    arguments: JsonObject;
  },
  sleep: NonNullable<RunCodexSoundTaskOptions["sleep"]>,
  signal?: AbortSignal,
): Promise<JsonObject> {
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    try {
      const client = await connection.open(signal);
      return await client.request(
        { method: "tools/call", params: tool },
        ResultSchema,
        { timeout: LOOKUP_TIMEOUT_MS, ...(signal ? { signal } : {}) },
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      const status = httpStatus(error);
      if (status === 401 && !refreshed && (await connection.refresh())) {
        refreshed = true;
        continue;
      }
      const permanent =
        status !== undefined &&
        status < 500 &&
        status !== 404 &&
        status !== 408 &&
        status !== 421;
      const delay = LOOKUP_RETRY_DELAYS_MS[attempt];
      if (permanent || delay === undefined) throw error;
      connection.close();
      await sleep(delay, signal);
    }
  }
}

function clipStatus(taskId: string) {
  return {
    name: "sound.get_audio_result" as const,
    arguments: { task_id: taskId },
  };
}

export type CodexVoiceLookupOptions = Pick<
  RunCodexSoundTaskOptions,
  "auth" | "refreshAuth" | "signal" | "fetch" | "sleep"
>;

async function lookUpVoices(
  tool: Parameters<typeof lookUp>[1],
  options: CodexVoiceLookupOptions,
): Promise<JsonObject | undefined> {
  const connection = new SoundConnection(
    options.auth,
    options.refreshAuth,
    options.fetch ?? fetch,
  );
  let result: JsonObject;
  try {
    result = await lookUp(
      connection,
      tool,
      options.sleep ?? defaultSleep,
      options.signal,
    );
  } catch (error) {
    throw new CodexSoundError(describeError(error), false, httpStatus(error));
  } finally {
    connection.close();
  }
  if (result.isError === true) {
    throw new CodexSoundError(
      safeMessage(textBlocks(result).join("\n"), "OpenAI reported an error."),
      false,
    );
  }
  return structuredData(result);
}

function parseVoice(value: unknown): CodexVoice | undefined {
  const voice = asObject(value);
  if (
    typeof voice?.voice_id !== "string" ||
    !CODEX_VOICE_ID_PATTERN.test(voice.voice_id)
  ) {
    return undefined;
  }
  const description =
    typeof voice.description === "string" ? voice.description : "";
  return {
    voiceId: voice.voice_id,
    description: description
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_VOICE_DESCRIPTION_LENGTH),
  };
}

/** Every ready-made voice. OpenAI returns this catalog in one reply. */
export async function listCodexVoices(
  options: CodexVoiceLookupOptions,
): Promise<CodexVoice[]> {
  const data = await lookUpVoices(
    { name: "sound.list_voices", arguments: { source: "voicecaster" } },
    options,
  );
  const items: unknown[] | undefined = Array.isArray(data?.voices)
    ? data.voices
    : undefined;
  const voices = (items ?? []).flatMap((item) => parseVoice(item) ?? []);
  if (!items || (items.length > 0 && voices.length === 0)) {
    throw new CodexSoundError(
      "OpenAI returned the voice list in an unexpected format",
      false,
    );
  }
  return voices;
}

/** Look up one voice; throws when it does not exist. */
export async function getCodexVoice(
  voiceId: string,
  options: CodexVoiceLookupOptions,
): Promise<CodexVoice> {
  const voice = parseVoice(
    await lookUpVoices(
      { name: "sound.get_voice", arguments: { voice_id: voiceId } },
      options,
    ),
  );
  if (voice?.voiceId !== voiceId) {
    throw new CodexSoundError(
      "OpenAI returned the voice in an unexpected format",
      false,
    );
  }
  return voice;
}

async function complete(
  result: JsonObject,
  taskId: string | undefined,
  text: string,
  fetchImpl: typeof fetch,
): Promise<CodexSoundOutcome> {
  const task = taskId ? { taskId } : {};
  const wavLink = findLink(
    result,
    ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"],
    ["wav"],
    MAX_WAV_BYTES,
  );
  if (!wavLink) {
    return {
      status: "download_failed",
      ...task,
      message: safeMessage(
        text,
        "OpenAI finished the task but returned no usable WAV link.",
      ),
    };
  }
  let wav: Uint8Array;
  try {
    wav = await download(wavLink, MAX_WAV_BYTES, fetchImpl);
    if (!isWav(wav)) throw new Error("download is not a WAV file");
  } catch (error) {
    return {
      status: "download_failed",
      ...task,
      message: `The clip was generated but could not be downloaded: ${describeError(error)}.`,
    };
  }
  const stateLink = findLink(
    result,
    ["application/octet-stream"],
    ["dat", "latents"],
    MAX_STATE_BYTES,
  );
  if (!stateLink) {
    return {
      status: "completed",
      ...task,
      wav,
      warning: "OpenAI returned no .dat file for this clip.",
    };
  }
  try {
    const state = await download(stateLink, MAX_STATE_BYTES, fetchImpl);
    return { status: "completed", ...task, wav, state };
  } catch (error) {
    return {
      status: "completed",
      ...task,
      wav,
      warning: `The .dat file could not be downloaded: ${describeError(error)}.`,
    };
  }
}

/** Submit a clip once (or look up an earlier one) and wait for its files. */
export async function runCodexSoundTask(
  options: RunCodexSoundTaskOptions,
): Promise<CodexSoundOutcome> {
  const { task, signal } = options;
  const fetchImpl = options.fetch ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const startedAt = Date.now();
  const connection = new SoundConnection(
    options.auth,
    options.refreshAuth,
    fetchImpl,
  );
  const submitting = "request" in task;
  let taskId = submitting ? undefined : task.taskId;
  let waitedMs = 0;
  try {
    let result: JsonObject;
    if (submitting) {
      let client: Client;
      try {
        client = await connection.open(signal);
        signal?.throwIfAborted();
      } catch (error) {
        throw new CodexSoundError(
          `${describeError(error)}; nothing was generated`,
          false,
          httpStatus(error),
        );
      }
      try {
        // Deliberately not cancellable: stopping here would lose the task ID
        // of a clip OpenAI has already started.
        result = await client.request(
          {
            method: "tools/call",
            params: {
              // OpenAI speaks in a chosen voice only through extend_audio; the
              // clip does not include the voice's own sample.
              name: task.request.voice_id
                ? "sound.extend_audio"
                : "sound.generate_audio",
              arguments: { ...task.request },
            },
          },
          ResultSchema,
          { timeout: SUBMIT_TIMEOUT_MS },
        );
      } catch (error) {
        const status = httpStatus(error);
        const refused = status === 401 || status === 403 || status === 429;
        throw new CodexSoundError(describeError(error), !refused, status);
      }
    } else {
      try {
        result = await lookUp(
          connection,
          clipStatus(task.taskId),
          sleep,
          signal,
        );
      } catch (error) {
        throw new CodexSoundError(
          describeError(error),
          false,
          httpStatus(error),
        );
      }
    }

    let checkedUnknown = false;
    let accepted = !submitting;
    for (;;) {
      const reply = parseReply(result);
      if (reply.taskId && taskId && reply.taskId !== taskId) {
        return {
          status: "unknown",
          taskId,
          message: "OpenAI answered about a different task.",
        };
      }
      taskId ??= reply.taskId;
      if (!accepted && taskId) {
        accepted = true;
        await options.onAccepted?.(taskId);
      }
      if (reply.status === "completed") {
        return await complete(result, taskId, reply.text, fetchImpl);
      }
      if (reply.status === "call_error") {
        return {
          status: taskId ? "unknown" : "failed",
          ...(taskId ? { taskId } : {}),
          message: safeMessage(reply.text, "OpenAI reported an error."),
        };
      }
      if (reply.status === "failed" || reply.status === "blocked") {
        return {
          status: reply.status,
          ...(taskId ? { taskId } : {}),
          message: safeMessage(reply.text, `OpenAI reported ${reply.status}.`),
        };
      }
      if (
        !taskId ||
        reply.status === "unconfirmed" ||
        (reply.status === "unknown" && checkedUnknown)
      ) {
        return {
          status: reply.status,
          ...(taskId ? { taskId } : {}),
          message: safeMessage(
            reply.text,
            "OpenAI did not confirm what happened to the clip.",
          ),
        };
      }
      checkedUnknown ||= reply.status === "unknown";

      const waitMs = reply.pollSeconds * 1000;
      waitedMs = Math.max(waitedMs, Date.now() - startedAt);
      if (signal?.aborted || waitedMs + waitMs > options.timeoutMs) {
        return {
          status: "pending",
          taskId,
          message: "The clip was still being generated when the wait ended.",
        };
      }
      options.onWaiting?.(taskId, waitedMs);
      await sleep(waitMs, signal);
      waitedMs += waitMs;
      try {
        signal?.throwIfAborted();
        result = await lookUp(connection, clipStatus(taskId), sleep, signal);
      } catch (error) {
        return signal?.aborted
          ? {
              status: "pending",
              taskId,
              message: "Stopped waiting while the clip was being generated.",
            }
          : {
              status: "unknown",
              taskId,
              message: `The clip was submitted but its status could not be checked: ${describeError(error)}.`,
            };
      }
    }
  } finally {
    connection.close();
  }
}
