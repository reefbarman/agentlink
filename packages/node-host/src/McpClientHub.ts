import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  createTaskSessionFromClient,
  DispatchError,
  JsonRpcResponseError,
  TaskFailedError,
  toolDeclarationFromMcpTool,
} from "@modelcontextprotocol/ext-tasks/client";
import {
  ProtocolError,
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  UnauthorizedError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
} from "@modelcontextprotocol/client";
import type {
  CallToolResult,
  ElicitRequestURLParams,
  ElicitResult,
  Prompt,
  Resource,
  Tool,
  OAuthClientProvider,
  Transport,
  RequestOptions,
  McpSubscription,
} from "@modelcontextprotocol/client";
import {
  CallToolResultSchema,
  ResultSchema,
  ToolSchema,
} from "@modelcontextprotocol/core";
import type {
  CoreModelJsonSchema as JsonSchema,
  CoreModelToolDefinition as ToolDefinition,
} from "@agentlink/core/model-runtime";
import type {
  McpAuthEvent,
  McpAuthorizationDecision,
} from "./mcpAuthCoordinator.js";
import {
  isProjectFileMcpConfig,
  mcpCredentialServerName,
} from "./projectMcpConfig.js";
import {
  McpAuthCoordinator,
  mcpServerIdentityHash,
  type McpAuthorizationAttempt,
  type McpAuthMode,
  type McpAuthTrigger,
} from "./mcpAuthCoordinator.js";
import { createHash, randomUUID } from "crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  MCP_RELISTEN_POLICY,
  McpResourceSubscriptions,
} from "./mcpResourceSubscriptions.js";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import {
  isMcpToolName,
  parseMcpToolName,
} from "@agentlink/protocol/mcp-tool-identity";
import type { McpServerConfig } from "./mcpConfig.js";
import type { ToolResult } from "@agentlink/protocol/tool-result";
import {
  validateMcpElicitationUrl,
  type McpUrlElicitationRequest,
} from "@agentlink/protocol/mcp-url-elicitation";
import { normalizeMcpToolResult } from "./mcpToolResult.js";
import { mcpStartupDiagnostic } from "./mcpStartupDiagnostic.js";
import {
  listMcpSkills,
  MCP_SKILLS_EXTENSION,
  readMcpSkillFile,
  supportsMcpSkills,
  type McpSkill,
} from "./mcpSkills.js";
import {
  createInMemoryMcpProtocolVerdictStore,
  isMcpProbeRejection,
  mcpProtocolVerdictKey,
  normalizeMcpProtocolSetting,
  resolveMcpProtocolPlan,
  type McpProtocolPlan,
  type McpProtocolVerdictStore,
} from "./mcpProtocolNegotiation.js";
import {
  MAX_MCP_ELICITATION_SUMMARY_MESSAGE_LENGTH,
  boundMcpElicitationSummaryText,
  normalizeMcpElicitationSchema,
  summarizeMcpFormElicitation,
  type McpElicitationInteraction,
  type McpFormElicitationInput,
} from "@agentlink/protocol/mcp-elicitation";

interface InFlightMcpCall {
  readonly interactions: McpElicitationInteraction[];
}

export type McpServerStatus =
  | "connecting"
  | "connected"
  | "error"
  | "disconnected"
  | "disabled";

export interface McpToolInfo {
  name: string;
  description?: string;
}

export interface McpServerInfo {
  name: string;
  status: McpServerStatus;
  error?: string;
  toolCount: number;
  resourceCount: number;
  promptCount: number;
  tools: McpToolInfo[];
  /** Parked until browser sign-in; reconnecting starts that sign-in. */
  awaitingSignIn?: boolean;
}

export interface McpResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpPrompt {
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

export type UrlElicitationAction = "accept" | "cancel" | "decline";

export interface McpConnectOptions {
  readonly interactiveForNewServers?: boolean;
  readonly interactiveServerNames?: ReadonlySet<string>;
  readonly trigger?: McpAuthTrigger;
  readonly userInitiated?: boolean;
  /** Require an unexpired mcp-remote access token for every unattended launch. */
  readonly requireUnexpiredMcpRemoteTokens?: boolean;
  /** Disconnect only definitions that changed before reconciling them. */
  readonly reconcileChangedServers?: boolean;
  /** Leave these stopped until `activatePendingServer` first needs them. */
  readonly deferredServerNames?: ReadonlySet<string>;
}

interface ConnectServerOptions {
  signal?: AbortSignal;
  retryCount?: number;
  afterAuth?: boolean;
  authMode?: McpAuthMode;
  trigger?: McpAuthTrigger;
  userInitiated?: boolean;
  rootAttemptId?: string;
  parentAttemptId?: string;
  retryAfterConnected?: boolean;
  /** Set on the one reconnect made after remembered capabilities went stale. */
  capabilitiesRefreshed?: boolean;
}

type McpCatalogKind = "tools" | "resources" | "prompts";

type McpOutputValidator = (
  input: unknown,
) =>
  | { valid: true; data: Record<string, unknown>; errorMessage: undefined }
  | { valid: false; data: undefined; errorMessage: string };

export interface McpHubRequestContext {
  readonly principal: import("@agentlink/core").AgentPrincipal;
  readonly sessionId: string;
  readonly turnId: string;
}

/**
 * AgentLink's `dev.agentlink/session-context` MCP extension. The client
 * advertises it in `capabilities.extensions`; a server that also advertises
 * it (in `extensions`, or `experimental` for older server SDKs) receives the
 * calling session's host-assigned context in request `_meta` under this key.
 * Servers that do not advertise it receive nothing.
 */
export const MCP_SESSION_CONTEXT_EXTENSION = "dev.agentlink/session-context";

/** Resource request context and interaction policy supplied by the host. */
export interface McpResourceReadOptions {
  readonly sessionContext?: McpSessionContext;
  readonly signal?: AbortSignal;
  /** Automatic reads must never open sign-in or input UI. Defaults to true. */
  readonly interactive?: boolean;
}

/**
 * Host-set identity of the session making an MCP request. Set by AgentLink,
 * never by the model; it is client-declared and is not authentication.
 */
export interface McpSessionContext {
  /** Stable AgentLink session id. Survives tab display-number reuse. */
  readonly sessionId: string;
  /** Short display label, for example `tab-2` or `tab-2/bg-1a2b3c4d`. */
  readonly label: string;
  readonly kind: "foreground" | "background";
  /** Session that started a background agent. */
  readonly parentSessionId?: string;
}

/**
 * The server's current capabilities. On 2026-07-28 connections the latest
 * `server/discover` result wins: a connection that adopted a remembered
 * verdict refreshes it after connecting, but the SDK only updates
 * `getDiscoverResult()`, not `getServerCapabilities()`.
 */
function currentServerCapabilities(
  client: Client,
): ReturnType<Client["getServerCapabilities"]> {
  if (client.getProtocolEra() === "modern") {
    return (
      client.getDiscoverResult()?.capabilities ?? client.getServerCapabilities()
    );
  }
  return client.getServerCapabilities();
}

/** Completion suggestions are shown inline, so keep them short and few. */
const MCP_COMPLETION_MAX_VALUES = 20;
const MCP_COMPLETION_VALUE_MAX_CHARS = 200;
const MCP_COMPLETION_TIMEOUT_MS = 5_000;

/** Result of {@link McpClientHub.getPromptMessages}. */
export type McpPromptMessagesResult =
  | {
      ok: true;
      description?: string;
      messages: Array<{ role: "user" | "assistant"; text: string }>;
    }
  | { ok: false; error: string };

function promptContentText(content: unknown): string {
  if (!content || typeof content !== "object") return "";
  const block = content as {
    type?: unknown;
    text?: unknown;
    resource?: { uri?: unknown; text?: unknown };
  };
  if (block.type === "text" && typeof block.text === "string") {
    return block.text;
  }
  if (block.type === "resource" && block.resource) {
    if (typeof block.resource.text === "string") return block.resource.text;
    return `[resource ${String(block.resource.uri ?? "")}]`;
  }
  return `[${typeof block.type === "string" ? block.type : "content"}]`;
}

function sessionContextMeta(
  client: Client,
  sessionContext: McpSessionContext | undefined,
): Record<string, unknown> | undefined {
  return sessionContext && serverAcceptsSessionContext(client)
    ? { [MCP_SESSION_CONTEXT_EXTENSION]: { ...sessionContext } }
    : undefined;
}

function serverAcceptsSessionContext(client: Client): boolean {
  const capabilities = currentServerCapabilities(client);
  return Boolean(
    capabilities?.extensions?.[MCP_SESSION_CONTEXT_EXTENSION] ??
    capabilities?.experimental?.[MCP_SESSION_CONTEXT_EXTENSION],
  );
}

export interface McpToolAuthorizationRequest {
  readonly context?: Readonly<McpHubRequestContext>;
  readonly serverName: string;
  readonly bareToolName: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly config: Readonly<McpServerConfig>;
  readonly approvedByCaller: boolean;
}

/** Credential storage and browser OAuth belong to the consuming host. */
export interface McpHubOAuthProvider extends OAuthClientProvider {
  readonly signal: AbortSignal;
  onLog?: (message: string) => void;
  onBeforeAuthorizationOpen?: (
    request: Readonly<McpAuthorizationAttempt>,
  ) => McpAuthorizationDecision | Promise<McpAuthorizationDecision>;
  onTokensSaved?: (
    request: Readonly<McpAuthorizationAttempt>,
  ) => void | Promise<void>;
  readTokenGeneration?: (
    serverIdentityHash: string,
  ) => number | Promise<number>;
  onAuthEvent?: (event: McpAuthEvent) => void;
  authorizationAttempt?: Readonly<McpAuthorizationAttempt>;
  suppressRefreshTokenReauthPrompt: boolean;
  start(): Promise<void>;
  stop(): void;
  forceReauth(): Promise<void>;
  clearTokens(): Promise<void>;
  invalidateCredentials(kind: "client" | "tokens" | "all"): Promise<void>;
  debugStateSnapshot(label: string): Promise<void>;
}

export class McpOAuthError extends Error {
  constructor(
    public readonly kind:
      | "callback_timeout"
      | "callback_missing_code"
      | "authorization_error"
      | "stale_client_redirect"
      | "credentials_updated"
      | "interactive_required",
    message: string,
  ) {
    super(message);
    this.name = "McpOAuthError";
  }
}

export type McpNativeConnectionRequest =
  | {
      readonly context?: Readonly<McpHubRequestContext>;
      readonly config: Readonly<McpServerConfig>;
      readonly transport: "stdio";
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd?: string;
      readonly env: Readonly<Record<string, string>>;
      readonly remoteServerUrl?: string;
      readonly signal: AbortSignal;
    }
  | {
      readonly config: Readonly<McpServerConfig>;
      readonly context?: Readonly<McpHubRequestContext>;
      readonly transport: "sse" | "streamable-http" | "http";
      readonly url: string;
      readonly signal: AbortSignal;
    };

/** Host capabilities are explicit; plugin transports must never silently use native defaults. */
export interface McpHubHost {
  /** Immutable authenticated turn identity for a request-scoped hub. */
  readonly requestContext?: Readonly<McpHubRequestContext>;
  /** Current operation authority for a session-owned hub; undefined when idle. */
  readonly getRequestContext?: () => Readonly<McpHubRequestContext> | undefined;
  /** Called for every native connection/reconnect before OAuth startup or transport launch. */
  readonly authorizeNativeConnection: (
    request: McpNativeConnectionRequest,
  ) => boolean | Promise<boolean>;
  /** Restrict OAuth setup without restricting the underlying MCP transport. */
  readonly supportsOAuth?: (serverUrl: string) => boolean;
  readonly createOAuthProvider?: (
    serverName: string,
    serverUrl: string,
    oauthForceDcr?: boolean,
    /** Key stored credentials with `mcpCredentialServerName(config)`. */
    config?: Readonly<McpServerConfig>,
  ) => McpHubOAuthProvider | Promise<McpHubOAuthProvider>;
  readonly notify: (
    level: "warning" | "error",
    message: string,
    action?: string,
  ) => Promise<string | undefined>;
  readonly baseEnvironment: () => Record<string, string>;
  readonly buildPluginEnvironment: (
    base: Record<string, string>,
    configured: Record<string, string> | undefined,
    boundary: { pluginRoot: string; pluginData: string },
  ) => Record<string, string>;
  readonly fetch: typeof globalThis.fetch;
  /** Wrap native HTTP fetch per request, including SDK discovery and redirects. */
  readonly createNativeFetch: (
    config: Readonly<McpServerConfig>,
    baseFetch: typeof globalThis.fetch,
    context?: Readonly<McpHubRequestContext>,
  ) => typeof globalThis.fetch;
  readonly createPluginFetch: (
    url: string,
    headers: Readonly<Record<string, string>> | undefined,
    baseFetch: typeof globalThis.fetch,
  ) => typeof globalThis.fetch;
  readonly createPluginSseTransport: (
    url: URL,
    options: {
      authProvider?: OAuthClientProvider;
      mcpFetch: typeof globalThis.fetch;
      oauthFetch: typeof globalThis.fetch;
    },
  ) => Transport;
  readonly createSchemaValidator: () => Promise<McpSchemaValidatorProvider>;
  /**
   * Durable store for protocol negotiation verdicts. Without one, verdicts
   * are remembered for the life of the process.
   */
  readonly protocolVerdicts?: McpProtocolVerdictStore;
}

export interface McpClientHubOptions {
  readonly isConfigCurrent?: (
    config: Readonly<McpServerConfig>,
  ) => boolean | Promise<boolean>;
  readonly onBeforeToolCall?: (
    request: Readonly<McpToolAuthorizationRequest>,
  ) => "allow" | "deny" | Promise<"allow" | "deny">;
  readonly authCoordinator?: McpAuthCoordinator;
  /** Opt in to SEP-2640 discovery and verified, lazy skill reads. */
  readonly enableSkills?: boolean;
  readonly hubScope?: string;
  readonly hubGeneration?: number;
}

export interface McpSchemaValidatorProvider {
  getValidator<T>(
    schema: object,
  ): (
    input: unknown,
  ) =>
    | { valid: true; data: T; errorMessage: undefined }
    | { valid: false; data: undefined; errorMessage: string };
}

interface CatalogRefreshState {
  running: boolean;
  dirty: boolean;
  scheduled?: ReturnType<typeof setTimeout>;
}

interface ConnectedServer {
  taskSession?: ReturnType<typeof createTaskSessionFromClient>;
  taskTools?: Map<string, Tool>;
  name: string;
  config: McpServerConfig;
  client: Client;
  connectionController: AbortController;
  skillConfigHash?: string;
  skillIdentity?: string;
  tools: ToolDefinition[];
  /** Bare tool names whose MCP annotations declare read-only behavior. */
  parallelSafeToolNames: Set<string>;
  outputValidators: Map<string, McpOutputValidator>;
  resources: McpResource[];
  prompts: McpPrompt[];
  catalogRefresh: Record<McpCatalogKind, CatalogRefreshState>;
  status: McpServerStatus;
  error?: string;
  retryCount: number;
  connectedAt?: number;
  retryTimer?: ReturnType<typeof setTimeout>;
  /** Pending re-open of a dropped `subscriptions/listen` stream. */
  listenTimer?: ReturnType<typeof setTimeout>;
}

/**
 * OAuth credentials are stored per server identity and shared by every hub in
 * this extension host, so concurrent connects to the same server (e.g. the Ask
 * Agent hub and a project hub both hosting a global server) must not race:
 * a token refresh rotates the refresh token, and a parallel refresh with the
 * superseded token fails and falls back to interactive auth. Serializing the
 * connect (which embeds any SDK-driven refresh) per server URL lets the second
 * connect reuse the tokens the first one just saved.
 */
const httpConnectQueues = new Map<string, Promise<unknown>>();
/**
 * Browser sign-in runs inside the initialize request, so an interactive
 * connect must outlast the OAuth callback window (10 minutes) rather than the
 * SDK's 60s request default.
 */
const INTERACTIVE_CONNECT_TIMEOUT_MS = 11 * 60_000;
const MAX_MCP_CATALOG_PAGES = 100;
const MAX_MCP_CATALOG_ITEMS = 10_000;
const MCP_SKILL_RPC_TIMEOUT_MS = 5_000;
const MCP_SKILL_OPERATION_TIMEOUT_MS = 15_000;

function hashSkillConnectionConfig(
  config: McpServerConfig,
  environment: Record<string, string> | undefined,
): string {
  const type = config.type ?? "stdio";
  const ordered = (input?: Record<string, string>) =>
    Object.entries(input ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
  const origin =
    config.provenance?.kind === "agent-plugin"
      ? [config.provenance.installInstanceId, config.provenance.packageDigest]
      : config.provenance?.kind === "project-file"
        ? [config.provenance.projectRoot, config.provenance.grantId]
        : [];
  const connection =
    type === "stdio"
      ? [
          config.command,
          config.args ?? [],
          path.resolve(config.cwd ?? "."),
          // Ignore volatile editor launch IDs, but keep configured values and
          // inherited credentials (including auth sockets) bound to consent.
          ordered(environment ?? config.env).filter(
            ([key]) =>
              Object.hasOwn(config.env ?? {}, key) ||
              !/^(?:VSCODE_(?:PID|IPC_HOOK.*)|PWD|OLDPWD|SHLVL|_)$/.test(key),
          ),
          // Auth proxies manage their own credentials. Never reuse skill
          // approval across an opaque auth-proxy reconnection.
          isMcpRemoteConfig(config) ? randomUUID() : undefined,
        ]
      : [config.url, ordered(config.headers)];
  return createHash("sha256")
    .update(JSON.stringify([config.name, type, origin, connection]))
    .digest("hex");
}
/** Cap on 2026-07-28 `input_required` rounds (elicitation) for one request. */
const MAX_MCP_INPUT_ROUNDS = 10;
/** Re-listen backoff after a change-notification stream drops unexpectedly. */
const MCP_RELISTEN_BASE_DELAY_MS = MCP_RELISTEN_POLICY.baseDelayMs;
const MCP_RELISTEN_MAX_DELAY_MS = MCP_RELISTEN_POLICY.maxDelayMs;
const MCP_RELISTEN_MAX_ATTEMPTS = MCP_RELISTEN_POLICY.maxAttempts;
/** A stream that stayed open this long resets the re-listen attempt budget. */
const MCP_RELISTEN_STABLE_MS = MCP_RELISTEN_POLICY.stableMs;
const sharedProtocolVerdicts = createInMemoryMcpProtocolVerdictStore();

interface McpRemoteInvocation {
  readonly serverUrl: string;
  readonly args: readonly string[];
}

/** Identity for sign-in state, kept apart for same-named project-file servers. */
function authIdentityHash(cfg: Readonly<McpServerConfig>): string {
  return cfg.url
    ? mcpServerIdentityHash(mcpCredentialServerName(cfg), cfg.url)
    : "stdio";
}

/** Why a native server config cannot be started, if it is incomplete. */
function nativeConfigError(cfg: Readonly<McpServerConfig>): string | undefined {
  const type = cfg.type ?? "stdio";
  if (type === "stdio")
    return cfg.command
      ? undefined
      : `Server '${cfg.name}' is stdio but missing 'command'`;
  return cfg.url
    ? undefined
    : `Server '${cfg.name}' is ${type} but missing 'url'`;
}

function parseMcpRemoteInvocation(
  config: Readonly<McpServerConfig>,
): McpRemoteInvocation | undefined {
  if ((config.type ?? "stdio") !== "stdio" || !config.command) return undefined;
  const command = config.command
    .split(/[\\/]/u)
    .at(-1)
    ?.toLowerCase()
    .replace(/\.cmd$/u, "");
  const configuredArgs = config.args ?? [];
  const packageIndex =
    command === "mcp-remote"
      ? -1
      : command === "npx"
        ? configuredArgs.findIndex((arg) =>
            /^mcp-remote(?:@[^/]+)?$/u.test(arg),
          )
        : -2;
  if (packageIndex === -2) return undefined;

  const args = configuredArgs.slice(packageIndex + 1);
  const positionalArgs = [...args];
  for (let index = 0; index < positionalArgs.length;) {
    if (
      (positionalArgs[index] === "--header" ||
        positionalArgs[index] === "--header-file") &&
      index < positionalArgs.length - 1
    ) {
      positionalArgs.splice(index, 2);
    } else {
      index += 1;
    }
  }
  const serverUrl = positionalArgs[0];
  if (!serverUrl || !/^https?:\/\//u.test(serverUrl)) return undefined;
  return { serverUrl, args };
}

function isMcpRemoteConfig(config: Readonly<McpServerConfig>): boolean {
  return parseMcpRemoteInvocation(config) !== undefined;
}

function optionValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 && index < args.length - 1 ? args[index + 1] : undefined;
}

function parseMcpRemoteHeader(line: string): [string, string] | undefined {
  const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/u);
  return match ? [match[1], match[2]] : undefined;
}

async function mcpRemoteCacheHash(
  config: Readonly<McpServerConfig>,
  invocation: Readonly<McpRemoteInvocation>,
): Promise<string> {
  const { args, serverUrl } = invocation;
  const headers: Record<string, string> = {};
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === "--header") {
      const parsed = parseMcpRemoteHeader(args[index + 1]);
      if (parsed) headers[parsed[0]] = parsed[1];
      index += 1;
      continue;
    }
    if (args[index] !== "--header-file") continue;
    const headerFile = path.resolve(
      config.cwd ?? process.cwd(),
      args[index + 1],
    );
    try {
      const contents = await fs.readFile(headerFile, "utf8");
      for (const line of contents.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const parsed = parseMcpRemoteHeader(trimmed);
        if (parsed) headers[parsed[0]] = parsed[1];
      }
    } catch {
      // mcp-remote will report an unreadable header file when it starts. It
      // cannot match an existing cache identity until the file is readable.
    }
    index += 1;
  }

  let authorizeResource = optionValue(args, "--resource")?.trim();
  if (!authorizeResource || args.includes("--disable-resource-parameter")) {
    authorizeResource = undefined;
  }
  const authorizeParams: Record<string, string> = {};
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] !== "--authorize-param") continue;
    const raw = args[index + 1];
    const separator = raw.indexOf("=");
    if (separator > 0) {
      authorizeParams[raw.slice(0, separator).trim()] = raw.slice(
        separator + 1,
      );
    }
    index += 1;
  }

  let clientMetadataUrl = optionValue(args, "--client-metadata-url")?.trim();
  try {
    const parsed = clientMetadataUrl ? new URL(clientMetadataUrl) : undefined;
    if (
      !parsed ||
      parsed.protocol !== "https:" ||
      parsed.pathname === "/" ||
      parsed.username ||
      parsed.password ||
      parsed.hash
    ) {
      clientMetadataUrl = undefined;
    }
  } catch {
    clientMetadataUrl = undefined;
  }

  let tokenEndpoint = args.includes("--client-credentials")
    ? optionValue(args, "--token-endpoint")?.trim()
    : undefined;
  try {
    tokenEndpoint = tokenEndpoint
      ? new URL(tokenEndpoint).toString()
      : undefined;
  } catch {
    tokenEndpoint = undefined;
  }

  const parts = [serverUrl];
  if (authorizeResource) parts.push(authorizeResource);
  if (Object.keys(authorizeParams).length > 0) {
    parts.push(
      JSON.stringify(authorizeParams, Object.keys(authorizeParams).sort()),
    );
  }
  if (Object.keys(headers).length > 0) {
    parts.push(JSON.stringify(headers, Object.keys(headers).sort()));
  }
  if (clientMetadataUrl) parts.push(clientMetadataUrl);
  if (tokenEndpoint) parts.push(tokenEndpoint);
  return createHash("md5").update(parts.join("|")).digest("hex");
}

export async function hasMcpRemoteCachedTokens(
  config: Readonly<McpServerConfig>,
  requireUnexpired = false,
): Promise<boolean> {
  const invocation = parseMcpRemoteInvocation(config);
  if (!invocation) return false;
  const baseDirectory =
    config.env?.MCP_REMOTE_CONFIG_DIR ??
    process.env.MCP_REMOTE_CONFIG_DIR ??
    path.join(os.homedir(), ".mcp-auth");
  const currentHash = await mcpRemoteCacheHash(config, invocation);
  try {
    const entries = await fs.readdir(baseDirectory, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith("mcp-remote"))
        continue;
      try {
        const raw = await fs.readFile(
          path.join(baseDirectory, entry.name, `${currentHash}_tokens.json`),
          "utf8",
        );
        const tokens = JSON.parse(raw) as Record<string, unknown>;
        if (typeof tokens.access_token !== "string" || !tokens.access_token) {
          continue;
        }
        const expiresAt = Number(tokens.expires_at);
        const isExpired =
          Number.isFinite(expiresAt) && Date.now() >= expiresAt - 60_000;
        if (
          !isExpired ||
          (!requireUnexpired &&
            typeof tokens.refresh_token === "string" &&
            Boolean(tokens.refresh_token))
        ) {
          return true;
        }
      } catch {
        // Missing, malformed, or unreadable credentials are not safe to start
        // in the background because mcp-remote may fall back to browser auth.
      }
    }
  } catch {
    // A missing or unreadable cache is equivalent to a first-time connection.
  }
  return false;
}

function isCallToolResult(value: unknown): value is CallToolResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "content" in value &&
    Array.isArray(value.content)
  );
}

const MAX_MCP_PROGRESS_MESSAGE_CHARS = 500;

/** Bound untrusted server progress before it crosses into host UI. */
export function normalizeMcpProgress(progress: {
  progress: number;
  total?: number;
  message?: string;
}): { progress: number; total?: number; message?: string } {
  const value = Number.isFinite(progress.progress) ? progress.progress : 0;
  const total =
    typeof progress.total === "number" &&
    Number.isFinite(progress.total) &&
    progress.total > 0
      ? progress.total
      : undefined;
  const message =
    typeof progress.message === "string"
      ? progress.message.replace(/\s+/g, " ").trim()
      : "";
  return {
    progress: value,
    ...(total !== undefined ? { total } : {}),
    ...(message
      ? {
          message:
            message.length > MAX_MCP_PROGRESS_MESSAGE_CHARS
              ? `${message.slice(0, MAX_MCP_PROGRESS_MESSAGE_CHARS - 1)}…`
              : message,
        }
      : {}),
  };
}

class TaskInputRequiredError extends Error {}

function unknownCompletionResult(
  error: string,
  server: string,
  tool: string,
  message: string,
  timeoutMs?: number,
): ToolResult {
  const detail = {
    error,
    server,
    tool,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(error === "mcp_task_input_required" ? { message } : {}),
    completionState: "unknown",
    retrySafe: false,
    guidance:
      "The MCP operation may have reached the server. Check server-provided status before retrying a potentially mutating call.",
  };
  return {
    data: detail,
    content: [{ type: "text", text: JSON.stringify(detail) }],
    isError: true,
    error: { kind: error, message },
  };
}

function describeMcpTransportFailure(
  error: unknown,
  serverName: string,
  toolName: string,
  timeout: number,
): ToolResult | undefined {
  // v2 reports local timeouts and closed connections as SdkError with string
  // codes; JSON-RPC errors from the server stay ProtocolError.
  if (!(error instanceof SdkError)) return undefined;

  const kind =
    error.code === SdkErrorCode.RequestTimeout
      ? "mcp_request_timeout"
      : error.code === SdkErrorCode.ConnectionClosed
        ? "mcp_connection_closed"
        : undefined;
  if (!kind) return undefined;

  return unknownCompletionResult(
    kind,
    serverName,
    toolName,
    kind === "mcp_request_timeout"
      ? `MCP tool '${toolName}' timed out after ${timeout}ms.`
      : `MCP connection closed while calling '${toolName}'.`,
    kind === "mcp_request_timeout" ? timeout : undefined,
  );
}

/**
 * Streamable HTTP transport errors carry the HTTP status on `status`
 * (SdkHttpError). SSE transport errors still carry it as a positive numeric
 * `code`; JSON-RPC errors (ProtocolError) use negative codes.
 */
function isHttpNotFound(error: unknown): boolean {
  if (error instanceof SdkHttpError) return error.status === 404;
  return (
    error instanceof Error &&
    !(error instanceof ProtocolError) &&
    !(error instanceof SdkError) &&
    "code" in error &&
    error.code === 404
  );
}

/**
 * The SDK rejects responses that fail its result schema, either as
 * SdkError(InvalidResult) or as the underlying ZodError.
 */
function isSchemaValidationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof SdkError) {
    return error.code === SdkErrorCode.InvalidResult;
  }
  const candidate = error as { name?: unknown; issues?: unknown };
  return candidate.name === "ZodError" || Array.isArray(candidate.issues);
}

/**
 * JSON Schema 2020-12 allows boolean subschemas (`true` accepts anything,
 * `false` accepts nothing), but the SDK requires object property schemas.
 */
function normalizeBooleanPropertySchemas(schema: unknown): unknown {
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    return schema;
  const record = schema as Record<string, unknown>;
  const properties = record.properties;
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  )
    return schema;
  let changed = false;
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (typeof value === "boolean") {
      normalized[key] = value ? {} : { not: {} };
      changed = true;
    } else normalized[key] = value;
  }
  return changed ? { ...record, properties: normalized } : schema;
}

/**
 * Parse a raw tools/list page tool by tool, so one non-standard definition
 * cannot hide the server's whole catalog.
 */
function parseLenientToolsPage(raw: Record<string, unknown>):
  | {
      items: Tool[];
      nextCursor?: string;
      repaired: string[];
      dropped: string[];
    }
  | undefined {
  if (!Array.isArray(raw.tools)) return undefined;
  const items: Tool[] = [];
  const repaired: string[] = [];
  const dropped: string[] = [];
  for (const candidate of raw.tools as unknown[]) {
    const direct = ToolSchema.safeParse(candidate);
    if (direct.success) {
      items.push(direct.data);
      continue;
    }
    const record =
      candidate && typeof candidate === "object" && !Array.isArray(candidate)
        ? (candidate as Record<string, unknown>)
        : undefined;
    const name =
      typeof record?.name === "string"
        ? record.name.slice(0, 120)
        : "<unnamed>";
    if (!record) {
      dropped.push(name);
      continue;
    }
    const normalized: Record<string, unknown> = {
      ...record,
      inputSchema: normalizeBooleanPropertySchemas(record.inputSchema),
    };
    if (record.outputSchema !== undefined) {
      normalized.outputSchema = normalizeBooleanPropertySchemas(
        record.outputSchema,
      );
    }
    const repairedTool = ToolSchema.safeParse(normalized);
    if (repairedTool.success) {
      items.push(repairedTool.data);
      repaired.push(name);
      continue;
    }
    // Output schemas only drive optional result validation; keep the tool.
    delete normalized.outputSchema;
    const withoutOutput = ToolSchema.safeParse(normalized);
    if (withoutOutput.success) {
      items.push(withoutOutput.data);
      repaired.push(name);
    } else dropped.push(name);
  }
  return {
    items,
    nextCursor: typeof raw.nextCursor === "string" ? raw.nextCursor : undefined,
    repaired,
    dropped,
  };
}

/**
 * v2 reports a 401 that survives re-authentication as SdkHttpError
 * (ClientHttpAuthentication); v1 raised UnauthorizedError from the SSE
 * transport in the same situation.
 */
function isHttpAuthenticationFailure(error: unknown): boolean {
  return (
    error instanceof SdkHttpError &&
    error.code === SdkErrorCode.ClientHttpAuthentication
  );
}

/** A 404 is a session expiry only when the request carried a session ID. */
function isExpiredStreamableHttpSession(
  error: unknown,
  sessionId: string | undefined,
): boolean {
  return Boolean(sessionId) && isHttpNotFound(error);
}

function expiredSessionResult(server: string, tool: string): ToolResult {
  const detail = {
    error: "mcp_session_expired",
    server,
    tool,
    completionState: "unknown",
    retrySafe: false,
    guidance:
      "The MCP server no longer recognises this session, usually because it restarted. AgentLink is reconnecting with a new session; do not repeat a potentially mutating call until server-provided status confirms it did not run.",
  };
  return {
    data: detail,
    content: [{ type: "text", text: JSON.stringify(detail) }],
    isError: true,
    error: {
      kind: "mcp_session_expired",
      message: `MCP server '${server}' ended the session while calling '${tool}'. Reconnecting.`,
    },
  };
}

function describeOutputSchemaError(
  error: unknown,
  toolName: string,
): string | undefined {
  if (!(error instanceof ProtocolError)) return undefined;
  const message = error.message.replace(/^MCP error -?\d+: /, "");
  if (
    error.code === ProtocolErrorCode.InvalidRequest &&
    message ===
      `Tool ${toolName} has an output schema but did not return structured content`
  ) {
    return `MCP tool '${toolName}' declares an output schema but returned no structured content.`;
  }
  if (
    error.code === ProtocolErrorCode.InvalidParams &&
    (message.startsWith(
      "Structured content does not match the tool's output schema:",
    ) ||
      message.startsWith("Failed to validate structured content:"))
  ) {
    return `MCP tool '${toolName}' returned structured content that does not match its output schema. ${message}`;
  }
  return undefined;
}

/**
 * The `subscriptions/listen` filter for the change notifications a modern
 * server advertises. Empty on 2025-era connections, which deliver
 * notifications unsolicited.
 */
function modernChangeFilter(client: Client): McpSubscription["honoredFilter"] {
  if (client.getProtocolEra() !== "modern") return {};
  const capabilities = currentServerCapabilities(client);
  return {
    ...(capabilities?.tools?.listChanged ? { toolsListChanged: true } : {}),
    ...(capabilities?.resources?.listChanged
      ? { resourcesListChanged: true }
      : {}),
    ...(capabilities?.prompts?.listChanged ? { promptsListChanged: true } : {}),
  };
}

/**
 * Background connects queued on or holding a URL's connect lock. A manual
 * reauthentication preempts them so the sign-in does not wait behind a
 * silent attempt that may hang until its request timeout.
 */
const preemptibleHttpConnects = new Map<string, Set<AbortController>>();

/** A background connect gave way to a user-initiated sign-in for the same URL. */
export class McpConnectPreemptedError extends Error {
  constructor() {
    super("MCP connect paused for a sign-in to the same server");
    this.name = "McpConnectPreemptedError";
  }
}

interface HttpConnectLockOptions {
  /** May be cancelled by a later `preemptOthers` caller for the same URL. */
  readonly preemptible?: boolean;
  /** Cancel preemptible connects already queued on or holding the lock. */
  readonly preemptOthers?: boolean;
}

async function withHttpConnectLock<T>(
  url: string,
  fn: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  options: HttpConnectLockOptions = {},
): Promise<T> {
  signal.throwIfAborted();
  if (options.preemptOthers) {
    for (const preemptible of preemptibleHttpConnects.get(url) ?? []) {
      preemptible.abort(new McpConnectPreemptedError());
    }
  }
  let lockSignal = signal;
  let preempt: AbortController | undefined;
  if (options.preemptible) {
    preempt = new AbortController();
    const holders = preemptibleHttpConnects.get(url) ?? new Set();
    holders.add(preempt);
    preemptibleHttpConnects.set(url, holders);
    lockSignal = AbortSignal.any([signal, preempt.signal]);
  }
  const previous = httpConnectQueues.get(url) ?? Promise.resolve();
  const run = previous.then(() => {
    lockSignal.throwIfAborted();
    return fn(lockSignal);
  });
  const tail = run.catch(() => {});
  httpConnectQueues.set(url, tail);
  void tail.finally(() => {
    if (httpConnectQueues.get(url) === tail) httpConnectQueues.delete(url);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(lockSignal.reason);
      lockSignal.addEventListener("abort", onAbort, { once: true });
      run.then(resolve, reject).finally(() => {
        lockSignal.removeEventListener("abort", onAbort);
      });
      if (lockSignal.aborted) onAbort();
    });
  } finally {
    if (preempt) {
      const holders = preemptibleHttpConnects.get(url);
      holders?.delete(preempt);
      if (holders?.size === 0) preemptibleHttpConnects.delete(url);
    }
  }
}

/**
 * McpClientHub manages connections to external MCP servers.
 *
 * Tool names are prefixed with the server name to avoid collisions: `servername__toolname`
 */
export class McpClientHub {
  private servers = new Map<string, ConnectedServer>();
  private readonly inFlightCalls = new Map<string, Set<InFlightMcpCall>>();
  private disabledServers = new Map<string, McpServerConfig>();
  private oauthProviders = new Map<string, McpHubOAuthProvider>();
  private pendingInteractiveServers = new Map<string, McpServerConfig>();
  /** Parked configs that wait for first use rather than for sign-in. */
  private deferredConfigs = new WeakSet<McpServerConfig>();
  private pendingActivations = new Map<string, Promise<void>>();
  private connectionAttempts = new Map<
    string,
    {
      config: McpServerConfig;
      controller: AbortController;
      /** Set while a manual reauthentication waits for browser sign-in. */
      browserSignIn?: boolean;
    }
  >();

  private authFailureCounts = new Map<string, number>();
  private invalidRedirectRecoveryAttempted = new Set<string>();
  private runtimeReconnectPending = new Set<string>();
  private interactiveAuthUseCounts = new Map<string, number>();
  private readonly noninteractiveResourceUse = new AsyncLocalStorage<
    true | "skill"
  >();
  private readonly automaticResourceReads = new Map<
    Client,
    Set<{ interactionRequired: boolean }>
  >();
  private readonly resourceSubscriptions = new Map<
    string,
    {
      config: string;
      manager: McpResourceSubscriptions;
    }
  >();
  private static readonly MAX_AUTH_RETRIES = 3;
  private schemaValidator: McpSchemaValidatorProvider | undefined;

  private readonly options: Readonly<McpClientHubOptions>;
  private readonly authCoordinator: McpAuthCoordinator;
  private requireUnexpiredMcpRemoteTokens = false;

  constructor(
    private readonly host: Readonly<McpHubHost>,
    private readonly clientVersion = "unknown",
    options:
      | Readonly<McpClientHubOptions>
      | McpClientHubOptions["isConfigCurrent"] = {},
  ) {
    this.options =
      typeof options === "function" ? { isConfigCurrent: options } : options;
    this.authCoordinator =
      this.options.authCoordinator ??
      new McpAuthCoordinator({ log: (message) => this.log(message) });
  }

  onLog?: (message: string) => void;

  private log(message: string): void {
    this.onLog?.(message);
  }

  private summarizeUnknown(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    if (value instanceof Error) {
      return `${value.name}: ${value.message}`;
    }
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  private describeError(err: unknown): string {
    if (!(err instanceof Error)) {
      return `non-error thrown: ${this.summarizeUnknown(err)}`;
    }

    const e = err as Error & {
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
      cause?: unknown;
      data?: unknown;
      body?: unknown;
      response?: {
        status?: unknown;
        statusText?: unknown;
        data?: unknown;
        body?: unknown;
      };
    };

    const parts = [`name=${e.name}`, `message=${e.message}`];
    if (e.code !== undefined)
      parts.push(`code=${this.summarizeUnknown(e.code)}`);
    if (e.status !== undefined)
      parts.push(`status=${this.summarizeUnknown(e.status)}`);
    if (e.statusCode !== undefined)
      parts.push(`statusCode=${this.summarizeUnknown(e.statusCode)}`);
    if (e.cause !== undefined)
      parts.push(`cause=${this.summarizeUnknown(e.cause)}`);
    if (e.data !== undefined)
      parts.push(`data=${this.summarizeUnknown(e.data)}`);
    if (e.body !== undefined)
      parts.push(`body=${this.summarizeUnknown(e.body)}`);
    if (e.response) {
      parts.push(`response.status=${this.summarizeUnknown(e.response.status)}`);
      parts.push(
        `response.statusText=${this.summarizeUnknown(e.response.statusText)}`,
      );
      if (e.response.data !== undefined) {
        parts.push(`response.data=${this.summarizeUnknown(e.response.data)}`);
      }
      if (e.response.body !== undefined) {
        parts.push(`response.body=${this.summarizeUnknown(e.response.body)}`);
      }
    }

    return parts.join(" | ");
  }

  private showReauthenticateNotification(
    serverName: string,
    message: string,
  ): void {
    const action = "Reauthenticate";
    void this.host
      .notify("error", `AgentLink: ${message}`, action)
      .then((selection) => {
        if (selection !== action) return;
        void this.reauthenticateServer(serverName).catch((error) => {
          this.log(
            `[mcp:${serverName}] notification-triggered reauthentication failed: ${this.describeError(error)}`,
          );
        });
      });
  }

  private async onBeforeAuthorizationOpen(
    request: Readonly<McpAuthorizationAttempt>,
  ) {
    const decision = await this.authCoordinator.beforeBrowserOpen(request);
    if (!decision.allowed) {
      const entry = this.servers.get(request.serverName);
      const message = `Authentication for '${request.serverName}' was paused (${decision.reason}). Use Reauthenticate to try again.`;
      if (entry) {
        entry.status = "error";
        entry.error = message;
      }
      if (decision.reason === "blocked_dialog_cap") {
        void this.oauthProviders
          .get(request.serverName)
          ?.debugStateSnapshot("at repeated oauth authorization request");
      }
      this.log(`[mcp:${request.serverName}] ${message}`);
      this.onStatusChange?.(this.getServerInfos());
    }
    return decision;
  }

  onStatusChange?: (servers: McpServerInfo[]) => void;

  /**
   * Called when an MCP server requests elicitation (a form for user input).
   * Resolve with the filled values, or reject/cancel to abort.
   */
  onElicitation?: (
    request: McpFormElicitationInput,
    resolve: (values: Record<string, unknown>) => void,
    cancel: () => void,
    /** The user refused to provide the information (distinct from cancel). */
    decline: () => void,
  ) => void;

  /** Called when an MCP server requests URL-mode elicitation. */
  onUrlElicitation?: (
    request: McpUrlElicitationRequest,
    resolve: (action: UrlElicitationAction) => void,
  ) => void;

  /** Called when an MCP server reports a URL elicitation completed out-of-band. */
  onUrlElicitationComplete?: (
    serverName: string,
    elicitationId: string,
  ) => void;

  /** Connect to all configured servers, replacing existing connections. */
  async connect(
    configs: McpServerConfig[],
    options: McpConnectOptions = {},
  ): Promise<void> {
    this.requireUnexpiredMcpRemoteTokens =
      options.requireUnexpiredMcpRemoteTokens ?? false;
    const existingNames = new Set([
      ...this.servers.keys(),
      ...this.disabledServers.keys(),
      ...this.pendingInteractiveServers.keys(),
    ]);
    const newNames = new Set(configs.map((config) => config.name));
    for (const [name, subscriptions] of this.resourceSubscriptions) {
      const config = configs.find((candidate) => candidate.name === name);
      if (
        !config ||
        config.disabled ||
        JSON.stringify(config) !== subscriptions.config
      ) {
        this.resourceSubscriptions.delete(name);
        await subscriptions.manager.dispose();
      }
    }
    if (options.reconcileChangedServers) {
      await Promise.all(
        configs.map(async (config) => {
          const existing =
            this.servers.get(config.name)?.config ??
            this.connectionAttempts.get(config.name)?.config ??
            this.pendingInteractiveServers.get(config.name) ??
            this.disabledServers.get(config.name);
          if (existing && JSON.stringify(existing) !== JSON.stringify(config))
            await this.disconnectServer(config.name);
        }),
      );
    }
    for (const name of new Set([
      ...this.servers.keys(),
      ...this.connectionAttempts.keys(),
      ...this.oauthProviders.keys(),
      ...this.pendingInteractiveServers.keys(),
    ])) {
      if (!newNames.has(name)) await this.disconnectServer(name);
    }
    for (const name of this.disabledServers.keys()) {
      if (!newNames.has(name)) this.disabledServers.delete(name);
    }
    await Promise.all(
      configs.map(async (cfg) => {
        if (cfg.disabled) {
          await this.disconnectServer(cfg.name);
          this.disabledServers.set(cfg.name, cfg);
          return;
        }
        this.disabledServers.delete(cfg.name);
        const isInteractive = options.interactiveServerNames
          ? options.interactiveServerNames.has(cfg.name)
          : Boolean(
              options.interactiveForNewServers && !existingNames.has(cfg.name),
            );
        const pending = this.pendingInteractiveServers.get(cfg.name);
        if (
          !isInteractive &&
          pending &&
          JSON.stringify(pending) === JSON.stringify(cfg)
        )
          return;
        if (
          !isInteractive &&
          options.deferredServerNames?.has(cfg.name) &&
          this.servers.get(cfg.name)?.status !== "connected" &&
          !this.connectionAttempts.has(cfg.name)
        ) {
          await this.disconnectServer(cfg.name);
          this.deferredConfigs.add(cfg);
          this.pendingInteractiveServers.set(cfg.name, cfg);
          return;
        }
        if (
          !isInteractive &&
          this.servers.get(cfg.name)?.status !== "connected" &&
          !this.connectionAttempts.has(cfg.name) &&
          isMcpRemoteConfig(cfg) &&
          parseMcpRemoteInvocation(cfg) !== undefined &&
          !(await hasMcpRemoteCachedTokens(cfg))
        ) {
          await this.disconnectServer(cfg.name);
          this.pendingInteractiveServers.set(cfg.name, cfg);
          return;
        }
        this.pendingInteractiveServers.delete(cfg.name);
        await this.connectServer(cfg, {
          authMode: isInteractive ? "interactive" : "noninteractive",
          trigger: options.trigger ?? "startup",
          userInitiated: options.userInitiated ?? false,
        });
      }),
    );
    this.onStatusChange?.(this.getServerInfos());
  }

  private createCatalogRefreshState(): Record<
    McpCatalogKind,
    CatalogRefreshState
  > {
    return {
      tools: { running: false, dirty: false },
      resources: { running: false, dirty: false },
      prompts: { running: false, dirty: false },
    };
  }

  private async walkCatalog<T>(
    entry: ConnectedServer,
    kind: McpCatalogKind,
    loadPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
  ): Promise<T[]> {
    const items: T[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MAX_MCP_CATALOG_PAGES; page += 1) {
      const result = await loadPage(cursor);
      const remaining = MAX_MCP_CATALOG_ITEMS - items.length;
      items.push(...result.items.slice(0, remaining));
      if (result.items.length > remaining) {
        this.log(
          `[mcp:${entry.name}] ${kind} catalog reached ${MAX_MCP_CATALOG_ITEMS} item safety limit; retaining collected items`,
        );
        return items;
      }

      const nextCursor = result.nextCursor;
      if (!nextCursor) return items;
      if (seenCursors.has(nextCursor)) {
        this.log(
          `[mcp:${entry.name}] ${kind} catalog repeated cursor '${nextCursor.slice(0, 120)}'; retaining collected items`,
        );
        return items;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    this.log(
      `[mcp:${entry.name}] ${kind} catalog reached ${MAX_MCP_CATALOG_PAGES} page safety limit; retaining collected items`,
    );
    return items;
  }

  private async getSchemaValidator(): Promise<McpSchemaValidatorProvider> {
    if (!this.schemaValidator) {
      this.schemaValidator = await this.host.createSchemaValidator();
    }
    return this.schemaValidator;
  }

  private async loadCatalog(
    entry: ConnectedServer,
    kind: McpCatalogKind,
  ): Promise<
    | {
        tools: ToolDefinition[];
        taskTools: Map<string, Tool>;
        parallelSafeToolNames: Set<string>;
        outputValidators: Map<string, McpOutputValidator>;
      }
    | McpResource[]
    | McpPrompt[]
  > {
    if (kind === "tools") {
      const tools = await this.walkCatalog<Tool>(
        entry,
        kind,
        async (cursor) => {
          const params = cursor ? { cursor } : undefined;
          try {
            // Fetch one page per call: a cursor-less listTools() would walk
            // every page itself and bypass the catalog safety limits.
            const result = await entry.client.request({
              method: "tools/list",
              ...(params ? { params } : {}),
            });
            return { items: result.tools, nextCursor: result.nextCursor };
          } catch (error) {
            // The SDK rejects the whole page when one tool uses a valid JSON
            // Schema form it does not model (for example `true` as a property
            // schema). Re-read the page leniently and repair or skip per tool.
            if (!isSchemaValidationError(error)) throw error;
            const raw = await entry.client.request(
              { method: "tools/list", params },
              ResultSchema,
            );
            const page = parseLenientToolsPage(raw);
            if (!page) throw error;
            if (page.repaired.length > 0) {
              this.log(
                `[mcp:${entry.name}] normalized non-standard tool schemas: ${page.repaired.join(", ")}`,
              );
            }
            if (page.dropped.length > 0) {
              this.log(
                `[mcp:${entry.name}] skipped tools with invalid definitions: ${page.dropped.join(", ")}`,
              );
            }
            return { items: page.items, nextCursor: page.nextCursor };
          }
        },
      );
      const outputValidators = new Map<string, McpOutputValidator>();
      const toolsWithOutputSchema = tools.filter((tool) => tool.outputSchema);
      const schemaValidator =
        toolsWithOutputSchema.length > 0
          ? await this.getSchemaValidator()
          : undefined;
      for (const tool of toolsWithOutputSchema) {
        if (tool.outputSchema && schemaValidator) {
          outputValidators.set(
            tool.name,
            schemaValidator.getValidator<Record<string, unknown>>(
              tool.outputSchema,
            ),
          );
        }
      }
      return {
        tools: tools.map((tool) => ({
          name: `${entry.name}__${tool.name}`,
          description: tool.description ?? tool.name,
          input_schema: (tool.inputSchema ?? {
            type: "object",
            properties: {},
          }) as JsonSchema,
        })),
        taskTools: new Map(
          tools
            .filter(
              (tool) =>
                tool.annotations?.readOnlyHint === true &&
                (tool.execution?.taskSupport === "optional" ||
                  tool.execution?.taskSupport === "required"),
            )
            .map((tool) => [tool.name, tool]),
        ),
        parallelSafeToolNames: new Set(
          tools
            .filter((tool) => tool.annotations?.readOnlyHint === true)
            .map((tool) => tool.name),
        ),
        outputValidators,
      };
    }

    if (kind === "resources") {
      const resources = await this.walkCatalog<Resource>(
        entry,
        kind,
        async (cursor) => {
          const result = await entry.client.request({
            method: "resources/list",
            ...(cursor ? { params: { cursor } } : {}),
          });
          return { items: result.resources, nextCursor: result.nextCursor };
        },
      );
      return resources.map((resource) => ({
        uri: resource.uri,
        name: resource.name,
        description: resource.description,
        mimeType: resource.mimeType,
      }));
    }

    const prompts = await this.walkCatalog<Prompt>(
      entry,
      kind,
      async (cursor) => {
        const result = await entry.client.request({
          method: "prompts/list",
          ...(cursor ? { params: { cursor } } : {}),
        });
        return { items: result.prompts, nextCursor: result.nextCursor };
      },
    );
    return prompts.map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      arguments: prompt.arguments,
    }));
  }

  private async refreshCatalog(
    entry: ConnectedServer,
    kind: McpCatalogKind,
    publish: boolean,
    options: { failOnError?: boolean } = {},
  ): Promise<boolean> {
    try {
      const catalog = await this.loadCatalog(entry, kind);
      if (this.servers.get(entry.name) !== entry) return false;
      if (kind === "tools") {
        const toolCatalog = catalog as {
          tools: ToolDefinition[];
          taskTools: Map<string, Tool>;
          parallelSafeToolNames: Set<string>;
          outputValidators: Map<string, McpOutputValidator>;
        };
        entry.tools = toolCatalog.tools;
        entry.taskTools = toolCatalog.taskTools;
        entry.parallelSafeToolNames = toolCatalog.parallelSafeToolNames;
        entry.outputValidators = toolCatalog.outputValidators;
      } else if (kind === "resources") {
        entry.resources = catalog as McpResource[];
      } else entry.prompts = catalog as McpPrompt[];
      if (publish) this.onStatusChange?.(this.getServerInfos());
      return true;
    } catch (error) {
      // An initial tools/list failure (for example a 401 after the handshake)
      // must fail the connection rather than report "connected" with an
      // empty catalog. Servers without tools support answer MethodNotFound.
      if (
        options.failOnError &&
        !(
          error instanceof ProtocolError &&
          error.code === ProtocolErrorCode.MethodNotFound
        )
      ) {
        this.log(
          `[mcp:${entry.name}] initial ${kind} catalog failed: ${this.describeError(error)}`,
        );
        throw error;
      }
      this.log(
        `[mcp:${entry.name}] failed to refresh ${kind} catalog; retaining previous snapshot: ${this.describeError(error)}`,
      );
      return false;
    }
  }

  private scheduleCatalogRefresh(
    entry: ConnectedServer,
    kind: McpCatalogKind,
  ): void {
    if (this.servers.get(entry.name) !== entry) return;
    const state = entry.catalogRefresh[kind];
    state.dirty = true;
    if (state.running || state.scheduled) return;
    state.scheduled = setTimeout(() => {
      state.scheduled = undefined;
      void this.drainCatalogRefresh(entry, kind);
    }, 0);
  }

  private get protocolVerdicts(): McpProtocolVerdictStore {
    return this.host.protocolVerdicts ?? sharedProtocolVerdicts;
  }

  private async readProtocolVerdict(
    cfg: Readonly<McpServerConfig>,
  ): Promise<unknown> {
    // Only `auto` consults remembered verdicts.
    if (normalizeMcpProtocolSetting(cfg.protocol) !== "auto") return undefined;
    try {
      return await this.protocolVerdicts.get(mcpProtocolVerdictKey(cfg));
    } catch (error) {
      this.log(
        `[mcp:${cfg.name}] could not read remembered protocol verdict: ${this.describeError(error)}`,
      );
      return undefined;
    }
  }

  /** Remember a fresh `auto` probe outcome so later connects skip the probe. */
  private async rememberProtocolVerdict(
    entry: ConnectedServer,
    plan: McpProtocolPlan,
  ): Promise<void> {
    if (!plan.verdictKey || plan.prior) return;
    const era = entry.client.getProtocolEra();
    const discover = entry.client.getDiscoverResult();
    const checkedAt = Date.now();
    try {
      if (era === "modern" && discover) {
        await this.protocolVerdicts.set(plan.verdictKey, {
          kind: "modern",
          discover,
          checkedAt,
        });
      } else if (era === "legacy") {
        await this.protocolVerdicts.set(plan.verdictKey, {
          kind: "legacy",
          checkedAt,
        });
      }
    } catch (error) {
      this.log(
        `[mcp:${entry.name}] could not remember protocol verdict: ${this.describeError(error)}`,
      );
    }
  }

  /**
   * A remembered modern verdict skips the probe but carries the capabilities
   * the server had when it was stored, which go stale when a server is
   * updated in place. Ask the live connection once (one request, no extra
   * process) and remember the fresh result. On failure the remembered
   * capabilities stay in use. Returns true when the capabilities changed.
   */
  private async refreshRememberedDiscovery(
    entry: ConnectedServer,
    plan: McpProtocolPlan,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (
      plan.prior?.kind !== "modern" ||
      entry.client.getProtocolEra() !== "modern"
    ) {
      return false;
    }
    let discover;
    try {
      discover = await entry.client.discover({ signal });
    } catch (error) {
      if (signal.aborted) throw error;
      this.log(
        `[mcp:${entry.name}] could not refresh remembered server capabilities: ${this.describeError(error)}`,
      );
      return false;
    }
    const changed =
      JSON.stringify(discover.capabilities) !==
      JSON.stringify(plan.prior.discover.capabilities);
    if (!plan.verdictKey) return changed;
    try {
      await this.protocolVerdicts.set(plan.verdictKey, {
        kind: "modern",
        discover,
        checkedAt: Date.now(),
      });
    } catch (error) {
      this.log(
        `[mcp:${entry.name}] could not remember protocol verdict: ${this.describeError(error)}`,
      );
    }
    return changed;
  }

  private async forgetProtocolVerdict(key: string): Promise<void> {
    try {
      await this.protocolVerdicts.delete(key);
    } catch (error) {
      this.log(
        `[mcp] could not forget protocol verdict: ${this.describeError(error)}`,
      );
    }
  }

  private isLiveConnection(entry: ConnectedServer, client: Client): boolean {
    return (
      this.servers.get(entry.name) === entry &&
      entry.client === client &&
      entry.status === "connected" &&
      !entry.connectionController.signal.aborted
    );
  }

  /**
   * On 2026-07-28 connections, change notifications arrive only while a
   * client-opened `subscriptions/listen` stream is open, and the SDK does not
   * reopen one that drops. Reopen it with bounded backoff, then refresh what
   * it covers because notifications sent during the gap were lost.
   */
  private watchChangeSubscription(
    entry: ConnectedServer,
    client: Client,
    subscription: McpSubscription,
    attempt: number,
  ): void {
    const openedAt = Date.now();
    void subscription.closed.then((cause) => {
      // Closing the client also reports "remote", so only a still-live
      // connection is worth re-listening on.
      if (cause !== "remote" || !this.isLiveConnection(entry, client)) return;
      const nextAttempt =
        Date.now() - openedAt >= MCP_RELISTEN_STABLE_MS ? 0 : attempt;
      this.log(
        `[mcp:${entry.name}] change notification stream closed unexpectedly; re-listening (attempt ${nextAttempt + 1}/${MCP_RELISTEN_MAX_ATTEMPTS})`,
      );
      this.scheduleRelisten(
        entry,
        client,
        subscription.honoredFilter,
        nextAttempt,
      );
    });
  }

  private scheduleRelisten(
    entry: ConnectedServer,
    client: Client,
    filter: McpSubscription["honoredFilter"],
    attempt: number,
  ): void {
    if (attempt >= MCP_RELISTEN_MAX_ATTEMPTS) {
      this.log(
        `[mcp:${entry.name}] gave up re-opening the change notification stream; catalog changes will be picked up on reconnect`,
      );
      return;
    }
    if (entry.listenTimer) clearTimeout(entry.listenTimer);
    const delay = Math.min(
      MCP_RELISTEN_BASE_DELAY_MS * 2 ** attempt,
      MCP_RELISTEN_MAX_DELAY_MS,
    );
    entry.listenTimer = setTimeout(() => {
      entry.listenTimer = undefined;
      if (!this.isLiveConnection(entry, client)) return;
      void client.listen(filter).then(
        (next) => {
          if (!this.isLiveConnection(entry, client)) {
            void next.close().catch(() => undefined);
            return;
          }
          this.log(`[mcp:${entry.name}] change notification stream reopened`);
          const honored = next.honoredFilter;
          if (honored.toolsListChanged)
            this.scheduleCatalogRefresh(entry, "tools");
          if (honored.resourcesListChanged)
            this.scheduleCatalogRefresh(entry, "resources");
          if (honored.promptsListChanged)
            this.scheduleCatalogRefresh(entry, "prompts");
          this.watchChangeSubscription(entry, client, next, attempt + 1);
        },
        (error: unknown) => {
          if (!this.isLiveConnection(entry, client)) return;
          this.log(
            `[mcp:${entry.name}] re-listen failed: ${this.describeError(error)}`,
          );
          this.scheduleRelisten(entry, client, filter, attempt + 1);
        },
      );
    }, delay);
  }

  private async drainCatalogRefresh(
    entry: ConnectedServer,
    kind: McpCatalogKind,
  ): Promise<void> {
    const state = entry.catalogRefresh[kind];
    if (state.running) return;
    state.running = true;
    try {
      while (state.dirty && this.servers.get(entry.name) === entry) {
        state.dirty = false;
        await this.refreshCatalog(entry, kind, true);
      }
    } finally {
      state.running = false;
    }
  }

  private resolveAuthMode(
    cfg: McpServerConfig,
    authMode: McpAuthMode,
  ): McpAuthMode {
    if (this.noninteractiveResourceUse.getStore()) return "noninteractive";
    return authMode === "interactive" ||
      (this.interactiveAuthUseCounts.get(cfg.name) ?? 0) > 0
      ? "interactive"
      : "noninteractive";
  }

  private guardResourceReadAuthorization(provider: McpHubOAuthProvider): void {
    const redirect = provider.redirectToAuthorization;
    provider.redirectToAuthorization = (url) => {
      // Check at the actual UI entry, not the provider's connection-scoped
      // auth mode: that mode can still be interactive from an earlier connect.
      if (this.noninteractiveResourceUse.getStore()) {
        throw new Error(
          "Automatic MCP resource reads require explicit authentication recovery.",
        );
      }
      return redirect.call(provider, url);
    };
  }

  private async withInteractiveAuthForUse<T>(
    serverName: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const current = this.interactiveAuthUseCounts.get(serverName) ?? 0;
    this.interactiveAuthUseCounts.set(serverName, current + 1);
    try {
      return await fn();
    } finally {
      const next = (this.interactiveAuthUseCounts.get(serverName) ?? 1) - 1;
      if (next > 0) {
        this.interactiveAuthUseCounts.set(serverName, next);
      } else {
        this.interactiveAuthUseCounts.delete(serverName);
      }
    }
  }

  private async connectServer(
    cfg: McpServerConfig,
    options: ConnectServerOptions = {},
  ): Promise<void> {
    if (
      options.authMode !== "interactive" &&
      this.servers.get(cfg.name)?.status !== "connected" &&
      !this.connectionAttempts.has(cfg.name) &&
      this.requireUnexpiredMcpRemoteTokens &&
      isMcpRemoteConfig(cfg) &&
      !(await hasMcpRemoteCachedTokens(cfg, true))
    ) {
      await this.disconnectServer(cfg.name);
      this.pendingInteractiveServers.set(cfg.name, cfg);
      this.onStatusChange?.(this.getServerInfos());
      return;
    }
    if (this.connectionAttempts.has(cfg.name)) return;
    if (options.signal?.aborted) throw options.signal.reason;
    const controller = new AbortController();
    const relayAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", relayAbort, { once: true });
    const attempt = { config: cfg, controller };
    this.connectionAttempts.set(cfg.name, attempt);
    let outcome: "stale-capabilities" | undefined;
    try {
      outcome = await this.performConnectServer(cfg, options, controller);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      options.signal?.removeEventListener("abort", relayAbort);
      if (this.connectionAttempts.get(cfg.name) === attempt) {
        this.connectionAttempts.delete(cfg.name);
      }
    }
    if (outcome === "stale-capabilities" && !controller.signal.aborted) {
      // The SDK adopted the remembered capabilities at connect time (for
      // example to decide which change notifications to handle). Reconnect
      // once with the refreshed verdict so it starts from the live ones.
      this.log(
        `[mcp:${cfg.name}] server capabilities changed since they were remembered; reconnecting`,
      );
      await this.disconnectServer(cfg.name);
      await this.connectServer(cfg, {
        ...options,
        capabilitiesRefreshed: true,
      });
    }
  }

  private async performConnectServer(
    cfg: McpServerConfig,
    options: ConnectServerOptions,
    controller: AbortController,
  ): Promise<"stale-capabilities" | undefined> {
    const signal = controller.signal;
    const configCurrent = await this.configIsCurrent(cfg);
    signal.throwIfAborted();
    if (!configCurrent) {
      this.disabledServers.delete(cfg.name);
      await this.disconnectServer(cfg.name);
      this.onStatusChange?.(this.getServerInfos());
      return;
    }
    const retryCount = options.retryCount ?? 0;
    const afterAuth = options.afterAuth ?? false;
    const authMode = this.resolveAuthMode(
      cfg,
      options.authMode ?? "noninteractive",
    );
    const attemptId = randomUUID();
    const rootAttemptId = options.rootAttemptId ?? attemptId;
    const trigger = options.trigger ?? "startup";
    const serverIdentityHash = authIdentityHash(cfg);
    const authorizationAttempt: McpAuthorizationAttempt = {
      serverName: cfg.name,
      serverUrl: cfg.url ?? "",
      serverIdentityHash,
      trigger,
      userInitiated: options.userInitiated ?? false,
      authMode,
      attemptId,
      rootAttemptId,
      parentAttemptId: options.parentAttemptId,
      retryCount,
      hubScope: this.options.hubScope,
      hubGeneration: this.options.hubGeneration,
      tokenGenerationBefore:
        await this.authCoordinator.readTokenGeneration(serverIdentityHash),
    };
    signal.throwIfAborted();
    const existing = this.servers.get(cfg.name);
    if (existing?.status === "connected") return;
    if (existing?.status === "connecting") {
      this.log(`[mcp:${cfg.name}] skip connect; already connecting`);
      return;
    }

    if (
      this.authCoordinator.isManualReauthRequired(serverIdentityHash) &&
      !afterAuth &&
      !authorizationAttempt.userInitiated
    ) {
      this.log(
        `[mcp:${cfg.name}] manual reauthenticate required; skipping auto-connect`,
      );
      return;
    }

    // Cancel any pending retry
    if (existing?.retryTimer) clearTimeout(existing.retryTimer);

    // Report an incomplete config on its own server. Throwing here would
    // reject the whole connect() batch and take valid servers down with it.
    const configError =
      cfg.provenance?.kind === "agent-plugin"
        ? undefined
        : nativeConfigError(cfg);
    if (configError) {
      this.log(`[mcp:${cfg.name}] invalid configuration: ${configError}`);
      this.servers.set(cfg.name, {
        name: cfg.name,
        config: cfg,
        client: new Client({ name: "agentlink", version: this.clientVersion }),
        connectionController: controller,
        tools: [],
        parallelSafeToolNames: new Set(),
        outputValidators: new Map(),
        resources: [],
        prompts: [],
        catalogRefresh: this.createCatalogRefreshState(),
        status: "error",
        error: configError,
        retryCount,
      });
      this.onStatusChange?.(this.getServerInfos());
      return;
    }

    // Plugin boundary failures remain inside the established connection error path.
    const environment =
      cfg.provenance?.kind === "agent-plugin"
        ? undefined
        : this.resolveStdioEnvironment(cfg);
    if (!(await this.authorizeConnection(cfg, signal, environment))) {
      signal.throwIfAborted();
      throw new Error(
        `MCP server '${cfg.name}' connection denied by host policy`,
      );
    }
    signal.throwIfAborted();

    // Get or create OAuth provider for HTTP servers
    let oauthProvider: McpHubOAuthProvider | undefined;
    const isHttpServer =
      cfg.type === "sse" ||
      cfg.type === "streamable-http" ||
      cfg.type === "http";
    if (
      isHttpServer &&
      cfg.url &&
      this.host.createOAuthProvider &&
      (this.host.supportsOAuth?.(cfg.url) ?? true)
    ) {
      oauthProvider = this.oauthProviders.get(cfg.name);
      if (oauthProvider?.signal.aborted) {
        this.oauthProviders.delete(cfg.name);
        oauthProvider = undefined;
      }
      if (!oauthProvider) {
        oauthProvider = await this.host.createOAuthProvider(
          cfg.name,
          cfg.url,
          cfg.oauthForceDcr,
          cfg,
        );
        this.guardResourceReadAuthorization(oauthProvider);
        signal.throwIfAborted();
        oauthProvider.onLog = (message) => this.log(message);
        oauthProvider.onBeforeAuthorizationOpen = (request) =>
          this.onBeforeAuthorizationOpen(request);
        oauthProvider.onTokensSaved = async (request) => {
          await this.authCoordinator.incrementTokenGeneration(
            request.serverIdentityHash,
          );
          this.reconnectAfterLateSignIn(cfg);
        };
        oauthProvider.readTokenGeneration = (identity) =>
          this.authCoordinator.readTokenGeneration(identity);
        oauthProvider.onAuthEvent = (event) =>
          this.authCoordinator.record(event);
        this.oauthProviders.set(cfg.name, oauthProvider);
      }
      oauthProvider.authorizationAttempt = authorizationAttempt;
      oauthProvider.suppressRefreshTokenReauthPrompt = !afterAuth;
      await oauthProvider.start();
      signal.throwIfAborted();
    }

    const entry: ConnectedServer = {
      name: cfg.name,
      config: cfg,
      client: undefined as unknown as Client,
      connectionController: controller,
      tools: [],
      parallelSafeToolNames: new Set(),
      outputValidators: new Map(),
      resources: [],
      prompts: [],
      catalogRefresh: this.createCatalogRefreshState(),
      status: "connecting",
      retryCount,
    };
    const protocolPlan = resolveMcpProtocolPlan(
      cfg,
      await this.readProtocolVerdict(cfg),
      {
        now: Date.now(),
        interactiveAuth: authMode === "interactive",
        authProxy: isMcpRemoteConfig(cfg),
      },
    );
    signal.throwIfAborted();
    entry.client = new Client(
      { name: "agentlink", title: "AgentLink", version: this.clientVersion },
      {
        capabilities: {
          elicitation: { form: { applyDefaults: true }, url: {} },
          extensions: {
            [MCP_SESSION_CONTEXT_EXTENSION]: {},
            ...(this.options.enableSkills
              ? { [MCP_SKILLS_EXTENSION]: {} }
              : {}),
          },
        },
        versionNegotiation: protocolPlan.negotiation,
        // 2026-07-28 servers ask for input (elicitation) by answering a
        // request with `input_required`; the SDK fulfils each round through
        // the `elicitation/create` handler registered below.
        inputRequired: { maxRounds: MAX_MCP_INPUT_ROUNDS },
        listChanged: {
          tools: {
            autoRefresh: false,
            onChanged: () => this.scheduleCatalogRefresh(entry, "tools"),
          },
          resources: {
            autoRefresh: false,
            onChanged: () => this.scheduleCatalogRefresh(entry, "resources"),
          },
          prompts: {
            autoRefresh: false,
            onChanged: () => this.scheduleCatalogRefresh(entry, "prompts"),
          },
        },
      },
    );
    this.servers.set(cfg.name, entry);
    this.onStatusChange?.(this.getServerInfos());

    let stdioEnvironment = environment;
    let stderrBytes = 0;
    let stderrOverflow = false;
    const stderrChunks: Buffer[] = [];
    const captureStderr = (chunk: Buffer | string) => {
      if (stderrOverflow) return;
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      stderrBytes += bytes.length;
      if (stderrBytes > 32768) {
        stderrOverflow = true;
        stderrChunks.length = 0;
        return;
      }
      stderrChunks.push(bytes);
    };
    const processDiagnostic = (message: string) =>
      mcpStartupDiagnostic(
        message,
        stderrOverflow
          ? "Process output exceeded the diagnostic limit and was omitted."
          : Buffer.concat(stderrChunks).toString("utf8"),
        cfg,
        stdioEnvironment,
      );
    try {
      const transport = this.createTransport(
        cfg,
        oauthProvider,
        signal,
        {
          onData: captureStderr,
          onEnvironment: (env) => {
            stdioEnvironment = env;
          },
        },
        environment,
      );

      // Reconnect on unexpected close (only after a successful connected state).
      transport.onclose = () => {
        const current = this.servers.get(cfg.name);
        if (
          current !== entry ||
          signal.aborted ||
          current.status === "disconnected"
        )
          return;
        if (current.status !== "connected") {
          this.log(
            `[mcp:${cfg.name}] transport closed while status=${current.status}; skipping onclose reconnect`,
          );
          return;
        }
        current.status = "disconnected";
        this.resourceSubscriptions.get(cfg.name)?.manager.detach();
        if ((cfg.type ?? "stdio") === "stdio") {
          current.error = processDiagnostic(
            "MCP process closed after connecting.",
          );
          this.log(`[mcp:${cfg.name}] ${current.error}`);
          stderrChunks.length = 0;
        }
        this.onStatusChange?.(this.getServerInfos());
        this.scheduleReconnect(
          cfg,
          this.nextReconnectAttempt(current),
          "transport-error",
          true,
        );
      };

      // A Streamable HTTP server answers 404 to a request carrying a session
      // ID it no longer knows (for example after a restart). The SDK reports
      // the error but keeps the stale session, so every later request fails
      // the same way. Per the MCP transport spec, start a fresh session.
      if (cfg.type === "streamable-http" || cfg.type === "http") {
        transport.onerror = (error) => {
          const { sessionId } = transport as Transport;
          if (isExpiredStreamableHttpSession(error, sessionId)) {
            this.recoverExpiredHttpSession(cfg, entry, signal);
          }
        };
      }

      // Register elicitation handler
      entry.client.setRequestHandler("elicitation/create", async (req) => {
        // Legacy elicitation has no reliable originating request ID. Fail
        // closed while automatic reads are in flight, rather than showing UI
        // in response to a notification-driven read on a shared connection.
        const automaticReads = this.automaticResourceReads.get(entry.client);
        if (
          entry.client.getProtocolEra() !== "modern" &&
          automaticReads?.size
        ) {
          for (const read of automaticReads) read.interactionRequired = true;
          return { action: "cancel" as const };
        }
        const params = (req as { params: unknown }).params as {
          mode?: string;
          message?: string;
          elicitationId?: string;
          url?: string;
          task?: { ttl?: number };
          requestedSchema?: {
            type: string;
            properties?: Record<string, unknown>;
            required?: string[];
          };
        };

        if (params.mode === "url") {
          if (!this.onUrlElicitation) {
            return { action: "decline" as const };
          }
          // 2026-07-28 URL requests carry no `elicitationId` (completion is
          // never notified on that revision), so only the 2025-era shape
          // supplies one. A missing ID gets a local one for correlation.
          const rawElicitationId = (params as { elicitationId?: unknown })
            .elicitationId;
          if (
            typeof params.url !== "string" ||
            typeof params.message !== "string" ||
            (rawElicitationId !== undefined &&
              typeof rawElicitationId !== "string")
          ) {
            this.log(
              `[mcp:${cfg.name}] declined malformed URL elicitation request`,
            );
            return { action: "decline" as const };
          }
          const urlParams = {
            ...params,
            elicitationId:
              typeof rawElicitationId === "string"
                ? rawElicitationId
                : `local_${Date.now()}_${Math.random().toString(36).slice(2)}`,
          } as ElicitRequestURLParams;
          const validated = validateMcpElicitationUrl(urlParams.url);
          if (!validated.ok) {
            this.log(
              `[mcp:${cfg.name}] declined URL elicitation ${urlParams.elicitationId}: ${validated.error}`,
            );
            return { action: "decline" as const };
          }

          const request: McpUrlElicitationRequest = {
            id: `url_elicit_${Date.now()}_${Math.random().toString(36).slice(2)}`,
            serverName: cfg.name,
            message: urlParams.message,
            url: validated.value.url,
            elicitationId: urlParams.elicitationId,
            origin: validated.value.origin,
            host: validated.value.host,
            isLocalAddress: validated.value.isLocalAddress,
          };

          return new Promise((resolve) => {
            this.onUrlElicitation!(request, (action) => {
              this.recordElicitationInteraction(cfg.name, {
                kind: "url",
                serverName: cfg.name,
                message: boundMcpElicitationSummaryText(
                  request.message,
                  MAX_MCP_ELICITATION_SUMMARY_MESSAGE_LENGTH,
                ),
                action,
                origin: request.origin,
              });
              resolve({ action });
            });
          });
        }

        if (!this.onElicitation) {
          return { action: "cancel" as const };
        }
        const normalized = normalizeMcpElicitationSchema(
          params.requestedSchema,
        );
        if (!normalized.ok) {
          this.log(
            `[mcp:${cfg.name}] declined malformed form elicitation request: ${normalized.error}`,
          );
          return { action: "decline" as const };
        }
        const formRequest: McpFormElicitationInput = {
          serverName: cfg.name,
          message: params.message ?? "Please provide the required input.",
          fields: normalized.schema.fields,
        };
        return new Promise((resolve) => {
          let settled = false;
          const finish = (
            action: "accept" | "decline" | "cancel",
            values?: Record<string, unknown>,
          ) => {
            if (settled) return;
            settled = true;
            this.recordElicitationInteraction(
              cfg.name,
              summarizeMcpFormElicitation(formRequest, action, values),
            );
            resolve(
              action === "accept"
                ? { action, content: values as ElicitResult["content"] }
                : { action },
            );
          };
          this.onElicitation!(
            formRequest,
            (values) => finish("accept", values),
            () => finish("cancel"),
            () => finish("decline"),
          );
        });
      });

      entry.client.setNotificationHandler(
        "notifications/elicitation/complete",
        (notification) => {
          this.onUrlElicitationComplete?.(
            cfg.name,
            notification.params.elicitationId,
          );
        },
      );

      this.authCoordinator.record({
        type: "connect_start",
        serverName: cfg.name,
        serverIdentityHash,
        trigger,
        authMode,
        userInitiated: authorizationAttempt.userInitiated,
        attemptId,
        rootAttemptId,
        parentAttemptId: authorizationAttempt.parentAttemptId,
        hubScope: authorizationAttempt.hubScope,
        hubGeneration: authorizationAttempt.hubGeneration,
        retryCount,
        tokenGenerationBefore: authorizationAttempt.tokenGenerationBefore,
      });
      this.log(
        `[mcp:${cfg.name}] connect start type=${cfg.type ?? "stdio"} retryCount=${retryCount} afterAuth=${afterAuth} authMode=${authMode} trigger=${trigger} attemptId=${attemptId} rootAttemptId=${rootAttemptId}`,
      );
      if (isHttpServer && cfg.url) {
        await withHttpConnectLock(
          cfg.url,
          async (lockSignal) => {
            lockSignal.throwIfAborted();
            if (this.servers.get(cfg.name) !== entry) return;
            await entry.client.connect(transport, {
              signal: lockSignal,
              ...(authMode === "interactive"
                ? { timeout: INTERACTIVE_CONNECT_TIMEOUT_MS }
                : {}),
              ...(protocolPlan.prior ? { prior: protocolPlan.prior } : {}),
            });
          },
          signal,
          {
            preemptible:
              authMode === "noninteractive" &&
              !authorizationAttempt.userInitiated,
            // A user's reconnect or post-sign-in handoff must not queue
            // behind background attempts that may hang or race its tokens.
            preemptOthers: authorizationAttempt.userInitiated,
          },
        );
      } else {
        await entry.client.connect(transport, {
          signal,
          ...(protocolPlan.prior ? { prior: protocolPlan.prior } : {}),
        });
      }
      signal.throwIfAborted();
      if (this.servers.get(cfg.name) !== entry) return;
      this.log(
        `[mcp:${cfg.name}] connect succeeded protocol=${entry.client.getNegotiatedProtocolVersion() ?? "unknown"} era=${entry.client.getProtocolEra() ?? "unknown"} negotiation=${protocolPlan.setting}${protocolPlan.prior ? ` remembered=${protocolPlan.prior.kind}` : ""}`,
      );
      this.authCoordinator.record({
        type: "connect_success",
        serverName: cfg.name,
        serverIdentityHash,
        trigger,
        authMode,
        userInitiated: authorizationAttempt.userInitiated,
        attemptId,
        rootAttemptId,
        parentAttemptId: authorizationAttempt.parentAttemptId,
        hubScope: authorizationAttempt.hubScope,
        hubGeneration: authorizationAttempt.hubGeneration,
        retryCount,
        tokenGenerationBefore: authorizationAttempt.tokenGenerationBefore,
        tokenGenerationAfter:
          await this.authCoordinator.readTokenGeneration(serverIdentityHash),
      });
      signal.throwIfAborted();
      // Keep the recovery budget across short-lived successful connections.
      // A process that repeatedly connects then crashes must still exhaust it.
      this.authFailureCounts.delete(cfg.name);
      this.invalidRedirectRecoveryAttempted.delete(cfg.name);
      this.authCoordinator.clearManualReauth(serverIdentityHash);
      this.authCoordinator.clearAttempt(attemptId);
      this.runtimeReconnectPending.delete(cfg.name);

      // Capabilities from a remembered verdict may be out of date; refresh
      // them before anything below reads them.
      const capabilitiesChanged = await this.refreshRememberedDiscovery(
        entry,
        protocolPlan,
        signal,
      );
      signal.throwIfAborted();
      if (capabilitiesChanged && !options.capabilitiesRefreshed) {
        return "stale-capabilities";
      }

      // The SDK opens the change notification stream only after a probe; a
      // remembered modern verdict (or a failed auto-open) leaves none. Open it
      // before loading catalogs so no change between the two is missed.
      const changeFilter = modernChangeFilter(entry.client);
      let subscription = entry.client.autoOpenedSubscription;
      if (!subscription && Object.keys(changeFilter).length > 0) {
        subscription = await entry.client
          .listen(changeFilter, { signal })
          .catch((error: unknown) => {
            this.log(
              `[mcp:${cfg.name}] could not open the change notification stream: ${this.describeError(error)}`,
            );
            return undefined;
          });
        signal.throwIfAborted();
      }

      await Promise.all(
        (["tools", "resources", "prompts"] as const).map((kind) =>
          this.refreshCatalog(entry, kind, false, {
            failOnError: kind === "tools",
          }),
        ),
      );

      signal.throwIfAborted();
      if (oauthProvider) {
        oauthProvider.suppressRefreshTokenReauthPrompt = false;
      }
      if (
        this.options.enableSkills &&
        supportsMcpSkills(currentServerCapabilities(entry.client))
      ) {
        entry.skillConfigHash = hashSkillConnectionConfig(
          cfg,
          stdioEnvironment,
        );
        entry.skillIdentity = await this.readSkillConnectionIdentity(entry);
        signal.throwIfAborted();
        if (this.servers.get(cfg.name) !== entry) return;
      }
      entry.status = "connected";
      entry.connectedAt = Date.now();
      const resourceSubscriptions = this.resourceSubscriptions.get(cfg.name);
      if (resourceSubscriptions) {
        if (resourceSubscriptions.config === JSON.stringify(cfg)) {
          resourceSubscriptions.manager.attach(entry.client, transport);
        } else {
          this.resourceSubscriptions.delete(cfg.name);
          await resourceSubscriptions.manager.dispose();
        }
      }
      void this.rememberProtocolVerdict(entry, protocolPlan);
      if (subscription) {
        this.watchChangeSubscription(entry, entry.client, subscription, 0);
      } else if (Object.keys(changeFilter).length > 0) {
        this.scheduleRelisten(entry, entry.client, changeFilter, 0);
      }
    } catch (err) {
      if (err instanceof McpConnectPreemptedError) {
        if (signal.aborted || this.servers.get(cfg.name) !== entry) return;
        // Not a server failure: retry once the sign-in releases the lock, and
        // keep the remembered protocol verdict.
        this.log(
          `[mcp:${cfg.name}] connect paused for a sign-in to the same server; retrying`,
        );
        entry.status = "error";
        entry.error = `Waiting for a sign-in to '${cfg.name}' to finish. Retrying automatically…`;
        void entry.client.close().catch(() => {
          // best effort; the retry uses a new transport
        });
        this.scheduleReconnect(
          cfg,
          Math.max(retryCount, 1),
          "transport-error",
          options.retryAfterConnected,
        );
        this.onStatusChange?.(this.getServerInfos());
        return;
      }
      // A remembered verdict may be stale (for example the server was
      // downgraded or replaced). Forget it so the next attempt probes again.
      if (protocolPlan.prior && protocolPlan.verdictKey) {
        void this.forgetProtocolVerdict(protocolPlan.verdictKey);
      } else if (protocolPlan.verdictKey && isMcpProbeRejection(err)) {
        // The server rejected the probe itself; retry with `initialize`.
        this.log(
          `[mcp:${cfg.name}] server rejected the protocol version probe; using the 2025-era handshake next`,
        );
        void this.protocolVerdicts.set(protocolPlan.verdictKey, {
          kind: "legacy",
          checkedAt: Date.now(),
        });
      }
      if (signal.aborted || this.servers.get(cfg.name) !== entry) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      const normalizedErr = errMsg.toLowerCase();
      const hasSavedTokens = Boolean(await oauthProvider?.tokens());
      if (signal.aborted || this.servers.get(cfg.name) !== entry) return;
      this.log(
        `[mcp:${cfg.name}] connect exception details: ${this.describeError(err)}`,
      );
      this.log(
        `[mcp:${cfg.name}] connect exception context type=${cfg.type ?? "stdio"} retryCount=${retryCount} afterAuth=${afterAuth} authMode=${authMode} trigger=${trigger} attemptId=${attemptId} manualReauthRequired=${this.authCoordinator.isManualReauthRequired(serverIdentityHash)} authFailureCount=${this.authFailureCounts.get(cfg.name) ?? 0} hasSavedTokens=${hasSavedTokens}`,
      );

      // A rejected dynamic client registration will fail identically on every
      // retry until the server or client configuration changes.
      const registrationRejection = this.oauthRegistrationRejectionCode(err);
      if (
        registrationRejection &&
        !this.isRedirectMismatchMessage(normalizedErr)
      ) {
        const message = `OAuth client registration was rejected (${registrationRejection}) for '${cfg.name}'. Automatic retries are paused. Use Reconnect or Reauthenticate to try again.`;
        entry.status = "error";
        entry.error = message;
        this.authFailureCounts.delete(cfg.name);
        this.log(`[mcp:${cfg.name}] ${message}`);
        this.showReauthenticateNotification(cfg.name, message);
        this.onStatusChange?.(this.getServerInfos());
        return;
      }

      // A silent connect reached a server that needs browser sign-in. Park it
      // until an agent actually uses it instead of prompting or retrying now.
      if (
        authMode === "noninteractive" &&
        this.isInteractiveAuthorizationRequired(err)
      ) {
        this.log(
          `[mcp:${cfg.name}] sign-in required; deferring authorization until first use`,
        );
        this.authFailureCounts.delete(cfg.name);
        if (this.connectionAttempts.get(cfg.name)?.controller !== controller)
          return;
        await this.disconnectServer(cfg.name);
        if (await this.configIsCurrent(cfg)) {
          this.pendingInteractiveServers.set(cfg.name, cfg);
          this.onStatusChange?.(this.getServerInfos());
        }
        return;
      }

      // After a 401, the SDK opens the browser via redirectToAuthorization (which
      // we await fully — it completes the token exchange before returning).
      // Tokens are now saved; retry once immediately without re-triggering auth.
      const isAuthFailure = this.isAuthFailureError(err);
      if (isAuthFailure) {
        this.authCoordinator.record({
          type: "connect_auth_failure",
          serverName: cfg.name,
          serverIdentityHash,
          trigger,
          authMode,
          userInitiated: authorizationAttempt.userInitiated,
          attemptId,
          rootAttemptId,
          parentAttemptId: authorizationAttempt.parentAttemptId,
          hubScope: authorizationAttempt.hubScope,
          hubGeneration: authorizationAttempt.hubGeneration,
          retryCount,
          tokenGenerationBefore: authorizationAttempt.tokenGenerationBefore,
          errorKind: this.authErrorKind(err),
        });
        const nextCount = (this.authFailureCounts.get(cfg.name) ?? 0) + 1;
        this.authFailureCounts.set(cfg.name, nextCount);

        this.log(
          `[mcp:${cfg.name}] auth failure detected attempt=${nextCount}/${McpClientHub.MAX_AUTH_RETRIES} message=${errMsg}`,
        );

        const credentialsUpdated =
          err instanceof McpOAuthError && err.kind === "credentials_updated";
        if (credentialsUpdated) {
          this.log(
            `[mcp:${cfg.name}] credentials changed during connect; retrying silently with shared tokens`,
          );
          this.authFailureCounts.delete(cfg.name);
          await this.disconnectServer(cfg.name);
          await this.connectServer(cfg, {
            authMode: "noninteractive",
            trigger: "scheduled-retry",
            rootAttemptId,
            parentAttemptId: attemptId,
          });
          return;
        }

        const isUnauthorized = normalizedErr === "unauthorized";
        const isStaleClientRedirect =
          err instanceof McpOAuthError && err.kind === "stale_client_redirect";
        const isInvalidRedirectUri =
          this.isRedirectMismatchMessage(normalizedErr);
        if (
          (isStaleClientRedirect || isInvalidRedirectUri) &&
          !this.invalidRedirectRecoveryAttempted.has(cfg.name)
        ) {
          this.invalidRedirectRecoveryAttempted.add(cfg.name);
          this.log(
            `[mcp:${cfg.name}] attempting one-time recovery for stale/invalid redirect URI by clearing cached oauth client registration`,
          );
          try {
            await oauthProvider?.invalidateCredentials("client");
          } catch (invalidateErr) {
            this.log(
              `[mcp:${cfg.name}] failed to clear oauth client registration during redirect recovery: ${invalidateErr}`,
            );
          }
          this.authFailureCounts.delete(cfg.name);
          if (this.connectionAttempts.get(cfg.name)?.controller !== controller)
            return;
          // Routine self-healing: retry immediately with the caller's intent so
          // an interactive first-use sign-in can still open the browser. Only a
          // failed retry is worth surfacing to the user.
          await this.disconnectServer(cfg.name);
          this.onStatusChange?.(this.getServerInfos());
          await this.connectServer(cfg, {
            authMode,
            trigger,
            userInitiated: authorizationAttempt.userInitiated,
            rootAttemptId,
            parentAttemptId: attemptId,
          });
          return;
        }

        if (isUnauthorized && hasSavedTokens && !afterAuth) {
          this.log(
            `[mcp:${cfg.name}] unauthorized immediately after token save; retrying silently with saved tokens`,
          );
          this.authFailureCounts.delete(cfg.name);
          this.invalidRedirectRecoveryAttempted.delete(cfg.name);
          await this.disconnectServer(cfg.name);
          this.onStatusChange?.(this.getServerInfos());
          // Preserve the original caller intent: startup/reload retries stay
          // noninteractive, while explicit/manual/tool-use paths stay interactive.
          await this.connectServer(cfg, {
            afterAuth: true,
            authMode,
            trigger,
            userInitiated: authorizationAttempt.userInitiated,
            rootAttemptId,
            parentAttemptId: attemptId,
          });
          return;
        }

        const wasUserCancel =
          normalizedErr.includes("access_denied") ||
          normalizedErr.includes("cancel");
        const isTransientCoordinationBlock =
          normalizedErr.includes("blocked_active_lease") ||
          normalizedErr.includes("blocked_cooldown");
        if (isTransientCoordinationBlock) {
          const message = `Authentication for '${cfg.name}' is already active or recently completed in another connection. Use Reauthenticate after the active flow finishes.`;
          entry.status = "error";
          entry.error = message;
          this.authFailureCounts.delete(cfg.name);
          this.log(`[mcp:${cfg.name}] ${message}`);
          this.onStatusChange?.(this.getServerInfos());
          return;
        }

        const isManualReauthBlocked =
          normalizedErr.includes("manual reauthentication required") ||
          normalizedErr.includes("blocked_manual_reauth") ||
          normalizedErr.includes("blocked_dialog_cap");

        if (
          isManualReauthBlocked ||
          wasUserCancel ||
          nextCount >= McpClientHub.MAX_AUTH_RETRIES
        ) {
          const reason = isManualReauthBlocked
            ? "Authentication is in manual reauthenticate mode"
            : wasUserCancel
              ? "Authentication was cancelled by the user"
              : `Automatic reauthentication stopped after ${McpClientHub.MAX_AUTH_RETRIES} attempts`;
          const message = `${reason} for '${cfg.name}'. Use Reauthenticate to try again.`;
          entry.status = "error";
          entry.error = message;
          this.authFailureCounts.delete(cfg.name);
          this.authCoordinator.requireManualReauth(serverIdentityHash);
          this.showReauthenticateNotification(cfg.name, message);
          this.log(`[mcp:${cfg.name}] ${message}`);
          this.onStatusChange?.(this.getServerInfos());
          return;
        }

        entry.status = "error";
        entry.error = `Authentication did not succeed for '${cfg.name}' (attempt ${nextCount}/${McpClientHub.MAX_AUTH_RETRIES}). Retrying automatically…`;
        void this.host.notify(
          "warning",
          `AgentLink: Authentication did not succeed for '${cfg.name}' (attempt ${nextCount}/${McpClientHub.MAX_AUTH_RETRIES}). Retrying automatically…`,
        );
        this.scheduleReconnect(cfg, retryCount + 1, "auth-failure");
      } else {
        this.log(`[mcp:${cfg.name}] non-auth error: ${errMsg}`);

        const normalizedErr = errMsg.toLowerCase();
        const hasOpenOauthDialog = authMode === "interactive";
        const isConnectTimeout =
          normalizedErr.includes("request timed out") ||
          normalizedErr.includes("timed out");

        if (isHttpServer && hasOpenOauthDialog && isConnectTimeout) {
          const message = `Authentication for '${cfg.name}' did not complete before timeout. Automatic retries are paused to avoid repeated browser prompts. Use Reauthenticate when ready.`;
          entry.status = "error";
          entry.error = message;
          this.authFailureCounts.delete(cfg.name);
          this.invalidRedirectRecoveryAttempted.delete(cfg.name);
          this.authCoordinator.requireManualReauth(serverIdentityHash);
          this.showReauthenticateNotification(cfg.name, message);
          this.log(`[mcp:${cfg.name}] ${message}`);
          this.onStatusChange?.(this.getServerInfos());
          return;
        }

        this.authFailureCounts.delete(cfg.name);
        entry.status = "error";
        const startupDiagnostic = processDiagnostic(errMsg);
        // A response the SDK cannot parse fails identically on every retry.
        if (isSchemaValidationError(err)) {
          entry.error = `'${cfg.name}' returned a response AgentLink could not read: ${startupDiagnostic}\nAutomatic retries are paused because the same response would fail again. Reconnect after the server is updated.`;
          this.log(`[mcp:${cfg.name}] ${entry.error}`);
          this.onStatusChange?.(this.getServerInfos());
          return;
        }
        if (isMcpRemoteConfig(cfg) && !options.retryAfterConnected) {
          entry.error = `MCP proxy '${cfg.name}' failed to start: ${startupDiagnostic}\nAutomatic startup retries are paused to avoid repeated interactive authentication. Check the process diagnostic and server configuration before another manual reconnect. Reauthenticate only if the diagnostic indicates an authentication failure.`;
          this.log(`[mcp:${cfg.name}] ${entry.error}`);
        } else {
          entry.error = startupDiagnostic;
          this.scheduleReconnect(
            cfg,
            retryCount + 1,
            "transport-error",
            options.retryAfterConnected,
          );
        }
      }
    } finally {
      stderrChunks.length = 0;
      stderrBytes = 0;
      stderrOverflow = false;
    }

    this.onStatusChange?.(this.getServerInfos());
  }

  private authErrorKind(
    err: unknown,
  ): Extract<McpAuthEvent, { type: "connect_auth_failure" }>["errorKind"] {
    if (err instanceof McpOAuthError) {
      if (err.kind === "callback_timeout") return "callback_timeout";
      if (err.kind === "callback_missing_code") return "callback_missing_code";
      if (err.kind === "stale_client_redirect") return "redirect_mismatch";
      return "authorization_error";
    }
    if (err instanceof UnauthorizedError || isHttpAuthenticationFailure(err))
      return "unauthorized";
    const normalized = (
      err instanceof Error ? err.message : String(err)
    ).toLowerCase();
    if (normalized.includes("timeout")) return "request_timeout";
    if (normalized.includes("forbidden")) return "forbidden";
    if (normalized.includes("network")) return "network";
    return "unknown";
  }

  private oauthRegistrationRejectionCode(err: unknown): string | undefined {
    if (!(err instanceof Error)) return undefined;
    // SDK OAuth errors expose errorCode; avoid instanceof across CJS/ESM copies.
    const code = (err as { errorCode?: unknown }).errorCode;
    if (
      code === "invalid_client_metadata" ||
      err.name === "InvalidClientMetadataError"
    )
      return "invalid_client_metadata";
    return undefined;
  }

  private isRedirectMismatchMessage(normalizedMessage: string): boolean {
    return (
      normalizedMessage.includes("invalid redirect uri") ||
      normalizedMessage.includes("redirect_uri_mismatch") ||
      normalizedMessage.includes("does not match the active redirect uri") ||
      normalizedMessage.includes("redirect uri/client registration mismatch")
    );
  }

  private isInteractiveAuthorizationRequired(err: unknown): boolean {
    if (err instanceof McpOAuthError && err.kind === "interactive_required")
      return true;
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes("mcp_oauth_interactive_authorization_required");
  }

  private isAuthFailureError(err: unknown): boolean {
    if (err instanceof UnauthorizedError) return true;
    if (isHttpAuthenticationFailure(err)) return true;
    if (err instanceof McpOAuthError) return true;
    const msg = err instanceof Error ? err.message : String(err);
    const normalized = msg.toLowerCase();
    return (
      normalized.includes("oauth timeout waiting for callback") ||
      normalized.includes("did not include an authorization code") ||
      normalized.includes("oauth authorization failed") ||
      this.isRedirectMismatchMessage(normalized)
    );
  }

  private triggerRuntimeReconnect(cfg: McpServerConfig): void {
    if (this.runtimeReconnectPending.has(cfg.name)) {
      this.log(
        `[mcp:${cfg.name}] runtime auth recovery reconnect already pending; skipping duplicate trigger`,
      );
      return;
    }

    this.runtimeReconnectPending.add(cfg.name);
    if (cfg.url) {
      this.authCoordinator.record({
        type: "runtime_reconnect",
        serverName: cfg.name,
        serverIdentityHash: authIdentityHash(cfg),
        trigger: "runtime-reconnect",
        authMode: "interactive",
        userInitiated: false,
      });
    }
    this.log(
      `[mcp:${cfg.name}] runtime auth recovery scheduling immediate reconnect`,
    );
    void (async () => {
      try {
        await this.disconnectServer(cfg.name);
        await this.connectServer(cfg, {
          authMode: "interactive",
          trigger: "runtime-reconnect",
        });
      } catch (reconnectErr) {
        this.log(
          `[mcp:${cfg.name}] runtime auth recovery reconnect failed: ${this.describeError(reconnectErr)}`,
        );
      } finally {
        this.runtimeReconnectPending.delete(cfg.name);
        this.onStatusChange?.(this.getServerInfos());
      }
    })();
  }

  private async handleRuntimeAuthFailure(
    serverName: string,
    err: unknown,
  ): Promise<string> {
    const errMsg = err instanceof Error ? err.message : String(err);
    const entry = this.servers.get(serverName);
    if (!entry) return errMsg;

    const normalizedErr = errMsg.toLowerCase();
    if (!this.isAuthFailureError(err)) {
      return errMsg;
    }

    const isStaleClientRedirect =
      err instanceof McpOAuthError && err.kind === "stale_client_redirect";
    const isInvalidRedirectUri = this.isRedirectMismatchMessage(normalizedErr);

    if (
      (isStaleClientRedirect || isInvalidRedirectUri) &&
      !this.invalidRedirectRecoveryAttempted.has(serverName)
    ) {
      this.invalidRedirectRecoveryAttempted.add(serverName);
      this.log(
        `[mcp:${serverName}] runtime auth failure indicates stale/invalid redirect URI; clearing cached oauth client registration and reconnecting`,
      );
      try {
        await this.oauthProviders
          .get(serverName)
          ?.invalidateCredentials("client");
      } catch (invalidateErr) {
        this.log(
          `[mcp:${serverName}] failed to clear oauth client registration during runtime redirect recovery: ${invalidateErr}`,
        );
      }

      this.authFailureCounts.delete(serverName);
      entry.status = "error";
      entry.error = `Authentication did not succeed for '${serverName}' (redirect URI/client registration mismatch). Retrying once with fresh OAuth client registration…`;
      this.onStatusChange?.(this.getServerInfos());
      this.triggerRuntimeReconnect(entry.config);
      return entry.error;
    }

    const wasUserCancel =
      normalizedErr.includes("access_denied") ||
      normalizedErr.includes("cancel");
    const isTransientCoordinationBlock =
      normalizedErr.includes("blocked_active_lease") ||
      normalizedErr.includes("blocked_cooldown");
    if (isTransientCoordinationBlock) {
      const message = `Authentication for '${serverName}' is already active or recently completed in another connection. Use Reauthenticate after the active flow finishes.`;
      entry.status = "error";
      entry.error = message;
      this.authFailureCounts.delete(serverName);
      this.onStatusChange?.(this.getServerInfos());
      this.log(`[mcp:${serverName}] ${message}`);
      return message;
    }

    const isManualReauthBlocked =
      normalizedErr.includes("manual reauthentication required") ||
      normalizedErr.includes("blocked_manual_reauth") ||
      normalizedErr.includes("blocked_dialog_cap");

    if (isManualReauthBlocked || wasUserCancel) {
      const reason = isManualReauthBlocked
        ? "Authentication is in manual reauthenticate mode"
        : "Authentication was cancelled by the user";
      const message = `${reason} for '${serverName}'. Use Reauthenticate to try again.`;
      entry.status = "error";
      entry.error = message;
      this.authFailureCounts.delete(serverName);
      if (entry.config.url) {
        this.authCoordinator.requireManualReauth(
          authIdentityHash(entry.config),
        );
      }
      this.onStatusChange?.(this.getServerInfos());
      this.showReauthenticateNotification(serverName, message);
      this.log(`[mcp:${serverName}] ${message}`);
      return message;
    }

    const message = `Authentication did not succeed for '${serverName}'. Reconnecting automatically…`;
    entry.status = "error";
    entry.error = message;
    this.authFailureCounts.delete(serverName);
    this.onStatusChange?.(this.getServerInfos());
    void this.host.notify("warning", `AgentLink: ${message}`);
    this.log(`[mcp:${serverName}] ${message}`);
    this.triggerRuntimeReconnect(entry.config);
    return message;
  }

  /**
   * A browser sign-in can finish after its connect attempt already failed
   * (for example a timeout). Reconnect with the fresh tokens instead of
   * leaving the server in an error state the user has to clear manually.
   */
  private reconnectAfterLateSignIn(cfg: McpServerConfig): void {
    if (
      this.servers.get(cfg.name)?.status !== "error" ||
      this.connectionAttempts.has(cfg.name)
    )
      return;
    this.log(
      `[mcp:${cfg.name}] sign-in completed after connect gave up; reconnecting with saved tokens`,
    );
    if (cfg.url) {
      this.authCoordinator.clearManualReauth(authIdentityHash(cfg));
    }
    this.authFailureCounts.delete(cfg.name);
    void this.connectServer(cfg, {
      authMode: "noninteractive",
      trigger: "scheduled-retry",
    })
      .catch((err) =>
        this.log(`[mcp:${cfg.name}] late sign-in reconnect failed: ${err}`),
      )
      .finally(() => this.onStatusChange?.(this.getServerInfos()));
  }

  /**
   * Replace a connection whose Streamable HTTP session the server rejected.
   * The failed request is never replayed; callers receive an error and can
   * retry once the new session is connected.
   */
  private recoverExpiredHttpSession(
    cfg: McpServerConfig,
    entry: ConnectedServer,
    signal: AbortSignal,
  ): void {
    if (
      signal.aborted ||
      this.servers.get(cfg.name) !== entry ||
      entry.status !== "connected"
    ) {
      return;
    }
    // Mark the session unusable now so concurrent failures coalesce and new
    // calls are not sent with the expired session ID.
    entry.status = "disconnected";
    entry.error =
      "The server ended the MCP session. Reconnecting with a new session.";
    this.log(
      `[mcp:${cfg.name}] server rejected the MCP session (HTTP 404); reconnecting with a new session`,
    );
    this.onStatusChange?.(this.getServerInfos());
    // Defer teardown so the failing request settles with its own HTTP error
    // rather than the connection-closed error raised by closing the client.
    setTimeout(() => {
      if (this.servers.get(cfg.name) !== entry || signal.aborted) return;
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      for (const state of Object.values(entry.catalogRefresh)) {
        if (state.scheduled) clearTimeout(state.scheduled);
        state.scheduled = undefined;
        state.dirty = false;
      }
      void entry.client.close().catch(() => {
        // best effort; the replacement connection uses a new transport
      });
      this.connectServer(cfg, {
        retryCount: 1,
        authMode: "noninteractive",
        trigger: "runtime-reconnect",
        retryAfterConnected: true,
      }).catch((error: unknown) => {
        this.log(
          `[mcp:${cfg.name}] session recovery reconnect failed: ${this.describeError(error)}`,
        );
      });
    }, 0);
  }

  private nextReconnectAttempt(entry: ConnectedServer): number {
    // Reset lazily rather than creating another lifecycle timer per server.
    const stable =
      entry.connectedAt !== undefined &&
      Date.now() - entry.connectedAt >= 60_000;
    return (stable ? 0 : entry.retryCount) + 1;
  }

  private scheduleReconnect(
    cfg: McpServerConfig,
    attempt: number,
    reason: "auth-failure" | "transport-error",
    retryAfterConnected = false,
  ): void {
    const serverIdentity = authIdentityHash(cfg);
    if (
      reason === "auth-failure" &&
      this.authCoordinator.isManualReauthRequired(serverIdentity)
    ) {
      this.log(
        `[mcp:${cfg.name}] not scheduling reconnect (${reason}); manual reauthenticate required`,
      );
      return;
    }

    const MAX_RETRIES = 5;
    if (attempt > MAX_RETRIES) {
      this.log(
        `[mcp:${cfg.name}] automatic reconnect limit reached; reconnect manually to try again`,
      );
      return;
    }
    const delay = Math.min(1000 * 2 ** (attempt - 1), 30000); // 1s, 2s, 4s, 8s, 16s, cap 30s
    const entry = this.servers.get(cfg.name);
    if (!entry) return;
    this.log(
      `[mcp:${cfg.name}] scheduling reconnect reason=${reason} attempt=${attempt} delayMs=${delay}`,
    );
    entry.retryTimer = setTimeout(() => {
      // Nothing awaits a timer retry: an unhandled rejection (such as a
      // host policy denial) would end a Node host like the CLI.
      this.connectServer(cfg, {
        retryCount: attempt,
        authMode: "noninteractive",
        trigger: "scheduled-retry",
        retryAfterConnected,
      }).catch((error: unknown) => {
        this.log(
          `[mcp:${cfg.name}] scheduled reconnect failed: ${this.describeError(error)}`,
        );
      });
    }, delay);
  }

  private resolveStdioEnvironment(
    cfg: Readonly<McpServerConfig>,
  ): Record<string, string> | undefined {
    if ((cfg.type ?? "stdio") !== "stdio") return undefined;
    const baseEnvironment = this.host.baseEnvironment();
    if (cfg.provenance?.kind !== "agent-plugin") {
      return { ...baseEnvironment, ...cfg.env };
    }
    if (!cfg.pluginRoot || !cfg.pluginData) {
      throw new Error(
        `Plugin MCP server '${cfg.name}' is missing its authorized root/data boundary.`,
      );
    }
    return this.host.buildPluginEnvironment(baseEnvironment, cfg.env, {
      pluginRoot: cfg.pluginRoot,
      pluginData: cfg.pluginData,
    });
  }

  private async authorizeConnection(
    cfg: Readonly<McpServerConfig>,
    signal: AbortSignal,
    environment: Readonly<Record<string, string>> | undefined,
  ): Promise<boolean> {
    if (cfg.provenance?.kind === "agent-plugin") return true;
    // Every start and sign-in passes here immediately before launching, so an
    // approval withdrawn since the attempt began still stops it.
    if (isProjectFileMcpConfig(cfg) && !(await this.configIsCurrent(cfg)))
      return false;
    const configError = nativeConfigError(cfg);
    if (configError) throw new Error(configError);
    if ((cfg.type ?? "stdio") === "stdio") {
      return this.host.authorizeNativeConnection({
        context: this.host.getRequestContext?.() ?? this.host.requestContext,
        config: cfg,
        transport: "stdio",
        command: cfg.command!,
        args: cfg.args ?? [],
        cwd: cfg.cwd,
        env: environment ?? {},
        remoteServerUrl: parseMcpRemoteInvocation(cfg)?.serverUrl,
        signal,
      });
    }
    return this.host.authorizeNativeConnection({
      context: this.host.getRequestContext?.() ?? this.host.requestContext,
      config: cfg,
      transport: cfg.type as "sse" | "streamable-http" | "http",
      url: cfg.url!,
      signal,
    });
  }

  private createTransport(
    cfg: McpServerConfig,
    authProvider: McpHubOAuthProvider | undefined,
    signal: AbortSignal,
    stdioDiagnostic: {
      onData: (chunk: Buffer | string) => void;
      onEnvironment: (environment: Record<string, string>) => void;
    },
    environment?: Record<string, string>,
  ) {
    const connectionFetch: typeof globalThis.fetch = (input, init) => {
      const requestSignal =
        init?.signal ?? (input instanceof Request ? input.signal : undefined);
      const response = this.host.fetch(input, {
        ...init,
        signal: requestSignal
          ? AbortSignal.any([signal, requestSignal])
          : signal,
      });
      if (this.noninteractiveResourceUse.getStore() !== "skill")
        return response;
      return response.then((result) => {
        // Do not pass an auth challenge to the SDK's automatic OAuth recovery.
        if (result.status === 401 || result.status === 403) {
          void result.body?.cancel().catch(() => undefined);
          throw new Error(
            "MCP skill request requires explicit authentication recovery.",
          );
        }
        return result;
      });
    };
    const type = cfg.type ?? "stdio";

    if (type === "stdio") {
      if (!cfg.command)
        throw new Error(`Server '${cfg.name}' is stdio but missing 'command'`);
      const env = environment ?? this.resolveStdioEnvironment(cfg)!;
      const transport = new StdioClientTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        env,
        stderr: "pipe",
        ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
      });
      stdioDiagnostic.onEnvironment(env);
      transport.stderr?.on("data", stdioDiagnostic.onData);
      return transport;
    }

    if (type === "sse") {
      if (!cfg.url)
        throw new Error(`Server '${cfg.name}' is sse but missing 'url'`);
      const isPlugin = cfg.provenance?.kind === "agent-plugin";
      if (isPlugin) {
        return this.host.createPluginSseTransport(new URL(cfg.url), {
          authProvider,
          mcpFetch: this.host.createPluginFetch(
            cfg.url,
            cfg.headers,
            connectionFetch,
          ),
          oauthFetch: connectionFetch,
        });
      }
      const headers: Record<string, string> = {};
      if (cfg.headers) Object.assign(headers, cfg.headers);
      return new SSEClientTransport(new URL(cfg.url), {
        authProvider,
        fetch: this.host.createNativeFetch(
          cfg,
          connectionFetch,
          this.host.getRequestContext?.() ?? this.host.requestContext,
        ),
        requestInit: Object.keys(headers).length ? { headers } : undefined,
      });
    }

    if (type === "streamable-http" || type === "http") {
      if (!cfg.url)
        throw new Error(
          `Server '${cfg.name}' is streamable-http but missing 'url'`,
        );
      const isPlugin = cfg.provenance?.kind === "agent-plugin";
      const headers: Record<string, string> = {};
      if (!isPlugin && cfg.headers) Object.assign(headers, cfg.headers);
      return new StreamableHTTPClientTransport(new URL(cfg.url), {
        authProvider,
        fetch: isPlugin
          ? this.host.createPluginFetch(cfg.url, cfg.headers, connectionFetch)
          : this.host.createNativeFetch(
              cfg,
              connectionFetch,
              this.host.getRequestContext?.() ?? this.host.requestContext,
            ),
        requestInit: Object.keys(headers).length ? { headers } : undefined,
      });
    }

    throw new Error(
      `Unknown transport type '${type}' for server '${cfg.name}'`,
    );
  }

  private async disconnectServer(name: string): Promise<void> {
    const entry = this.servers.get(name);
    this.resourceSubscriptions.get(name)?.manager.detach();
    const attempt = this.connectionAttempts.get(name);
    this.connectionAttempts.delete(name);
    this.servers.delete(name);
    this.pendingInteractiveServers.delete(name);
    const provider = this.oauthProviders.get(name);
    this.oauthProviders.delete(name);
    attempt?.controller.abort();
    entry?.connectionController.abort();
    provider?.stop();
    this.runtimeReconnectPending.delete(name);
    if (!entry) return;
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    if (entry.listenTimer) clearTimeout(entry.listenTimer);
    entry.listenTimer = undefined;
    for (const state of Object.values(entry.catalogRefresh)) {
      if (state.scheduled) clearTimeout(state.scheduled);
      state.scheduled = undefined;
      state.dirty = false;
    }
    entry.status = "disconnected";
    try {
      await entry.taskSession?.close().catch(() => undefined);
      await entry.client.close();
    } catch {
      // best effort
    }
  }

  private async configIsCurrent(
    config: Readonly<McpServerConfig>,
  ): Promise<boolean> {
    // A host that cannot check project-file approvals must not run them.
    if (!this.options.isConfigCurrent) return !isProjectFileMcpConfig(config);
    return await this.options.isConfigCurrent(config);
  }

  /**
   * Stop project-file servers whose approval was withdrawn, including ones
   * still connecting, signing in or waiting for sign-in.
   */
  async disconnectWithdrawnServers(): Promise<void> {
    const names = new Set([
      ...this.servers.keys(),
      ...this.connectionAttempts.keys(),
      ...this.pendingInteractiveServers.keys(),
    ]);
    const stopped = await Promise.all(
      [...names].map(async (name) => {
        const config = this.getServerConfig(name);
        if (!config || !isProjectFileMcpConfig(config)) return false;
        const current = await this.configIsCurrent(config).catch(() => false);
        if (current || this.getServerConfig(name) !== config) return false;
        const subscriptions = this.resourceSubscriptions.get(name);
        this.resourceSubscriptions.delete(name);
        await this.disconnectServer(name);
        await subscriptions?.manager.dispose();
        return true;
      }),
    );
    if (stopped.includes(true)) this.onStatusChange?.(this.getServerInfos());
  }

  /** Return the stored config for a connected, deferred, or disabled server. */
  getServerConfig(serverName: string): McpServerConfig | undefined {
    return (
      this.servers.get(serverName)?.config ??
      this.connectionAttempts.get(serverName)?.config ??
      this.pendingInteractiveServers.get(serverName) ??
      this.disabledServers.get(serverName)
    );
  }

  /** Servers waiting for browser sign-in until an agent first uses them. */
  getPendingServerNames(): string[] {
    return [...this.pendingInteractiveServers.keys()];
  }

  /**
   * Start sign-in for one deferred server when an agent first uses it, or
   * when the user explicitly connects it. Resolves true once connected.
   */
  async activatePendingServer(
    name: string,
    signal?: AbortSignal,
    trigger: McpAuthTrigger = "tool-use",
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    let activation = this.pendingActivations.get(name);
    if (!activation) {
      const config = this.pendingInteractiveServers.get(name);
      if (config && (await this.configIsCurrent(config))) {
        if (this.pendingInteractiveServers.get(name) !== config) {
          const inFlight = this.pendingActivations.get(name);
          if (inFlight) await inFlight.catch(() => undefined);
          return this.servers.get(name)?.status === "connected";
        }
        if (signal?.aborted) return false;
        this.pendingInteractiveServers.delete(name);
        let abortCleanup: Promise<void> | undefined;
        const onAbort = () => {
          if (abortCleanup) return;
          abortCleanup = this.disconnectServer(name).then(async () => {
            if (await this.configIsCurrent(config)) {
              this.pendingInteractiveServers.set(name, config);
              this.onStatusChange?.(this.getServerInfos());
            }
          });
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        activation = this.connectServer(config, {
          authMode: "interactive",
          trigger,
          userInitiated: true,
        }).finally(async () => {
          signal?.removeEventListener("abort", onAbort);
          if (abortCleanup) await abortCleanup;
          if (this.pendingActivations.get(name) === activation)
            this.pendingActivations.delete(name);
          this.onStatusChange?.(this.getServerInfos());
        });
        this.pendingActivations.set(name, activation);
        if (signal?.aborted) onAbort();
      }
    }
    if (activation) await activation.catch(() => undefined);
    return !signal?.aborted && this.servers.get(name)?.status === "connected";
  }

  /** Whether a server has explicitly opted into concurrent tool calls. */
  supportsParallelToolCalls(serverName: string): boolean {
    return this.getServerConfig(serverName)?.supportsParallelToolCalls === true;
  }

  /**
   * Whether one MCP tool may overlap other parallel-safe calls. A server-wide
   * opt-in wins; otherwise trust the protocol's explicit read-only annotation.
   */
  isToolParallelSafe(serverName: string, toolName: string): boolean {
    return (
      this.supportsParallelToolCalls(serverName) ||
      (this.servers.get(serverName)?.parallelSafeToolNames.has(toolName) ??
        false)
    );
  }

  /** Connected servers that explicitly permit concurrent tool calls. */
  getParallelToolCallServerNames(): string[] {
    return Array.from(this.servers.values())
      .filter(
        (server) =>
          server.status === "connected" &&
          server.config.supportsParallelToolCalls === true,
      )
      .map((server) => server.name);
  }

  /**
   * Clear stored OAuth tokens for a server (e.g. before /mcp-refresh when
   * auth is suspected to be broken).
   */
  async clearServerTokens(name: string): Promise<void> {
    await this.oauthProviders.get(name)?.clearTokens();
  }

  /** Disable a server in-memory. Callers must persist the config separately. */
  async disableServer(name: string): Promise<void> {
    const config = this.getServerConfig(name);
    const subscriptions = this.resourceSubscriptions.get(name);
    this.resourceSubscriptions.delete(name);
    await subscriptions?.manager.dispose();
    await this.disconnectServer(name);
    if (config) this.disabledServers.set(name, { ...config, disabled: true });
    this.onStatusChange?.(this.getServerInfos());
  }

  /** Start one enabled configured server that is absent from the runtime. */
  async connectConfiguredServer(
    cfg: McpServerConfig,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      cfg.disabled ||
      this.servers.has(cfg.name) ||
      this.connectionAttempts.has(cfg.name) ||
      this.disabledServers.has(cfg.name)
    )
      return;
    this.pendingInteractiveServers.delete(cfg.name);
    await this.connectServer(cfg, {
      signal,
      authMode: "interactive",
      trigger: "manual-reconnect",
      userInitiated: true,
    });
    this.onStatusChange?.(this.getServerInfos());
  }

  /** Reconnect a server by name using its stored config. */
  async reconnectServer(name: string, signal?: AbortSignal): Promise<void> {
    const entry = this.servers.get(name);
    if (!entry && this.pendingInteractiveServers.has(name)) {
      // A parked server can only connect through browser sign-in; a manual
      // reconnect is the user asking for it now rather than on first use.
      await this.activatePendingServer(name, signal, "manual-reconnect");
      return;
    }
    const cfg = entry?.config;
    if (!cfg) return;
    this.authFailureCounts.delete(name);
    this.invalidRedirectRecoveryAttempted.delete(name);
    this.runtimeReconnectPending.delete(name);
    if (cfg.url) {
      this.authCoordinator.clearManualReauth(authIdentityHash(cfg));
    }
    await this.disconnectServer(name);
    await this.connectServer(cfg, {
      signal,
      authMode: "noninteractive",
      trigger: "manual-reconnect",
      userInitiated: true,
    });
    this.onStatusChange?.(this.getServerInfos());
  }

  /** Force a fresh OAuth browser flow then reconnect. */
  async reauthenticateServer(name: string): Promise<void> {
    const entry = this.servers.get(name);
    // Include an in-flight attempt so Reauthenticate can replace a sign-in
    // that will never return (for example, a denied authorization).
    const cfg =
      entry?.config ??
      this.connectionAttempts.get(name)?.config ??
      this.pendingInteractiveServers.get(name);
    if (!cfg) return;

    this.authFailureCounts.delete(name);
    this.invalidRedirectRecoveryAttempted.delete(name);
    this.runtimeReconnectPending.delete(name);
    const serverIdentityHash = authIdentityHash(cfg);
    this.authCoordinator.clearManualReauth(serverIdentityHash);
    await this.disconnectServer(name);

    const environment =
      cfg.provenance?.kind === "agent-plugin"
        ? undefined
        : this.resolveStdioEnvironment(cfg);
    const admissionController = new AbortController();
    if (
      !(await this.authorizeConnection(
        cfg,
        admissionController.signal,
        environment,
      ))
    ) {
      throw new Error(
        `MCP server '${cfg.name}' reauthentication denied by host connection policy`,
      );
    }

    const isHttpServer =
      cfg.type === "sse" ||
      cfg.type === "streamable-http" ||
      cfg.type === "http";
    if (
      isHttpServer &&
      cfg.url &&
      this.host.createOAuthProvider &&
      (this.host.supportsOAuth?.(cfg.url) ?? true)
    ) {
      const controller = new AbortController();
      const attempt = { config: cfg, controller, browserSignIn: true };
      this.connectionAttempts.set(name, attempt);
      // The server just left `servers`; report the in-flight sign-in so
      // surfaces show it instead of a server that was never started.
      this.onStatusChange?.(this.getServerInfos());
      // Register before awaiting startup so disconnect can cancel manual auth too.
      const provider = await this.host.createOAuthProvider(
        cfg.name,
        cfg.url,
        cfg.oauthForceDcr,
        cfg,
      );
      this.guardResourceReadAuthorization(provider);
      if (controller.signal.aborted) {
        provider.stop();
        return;
      }
      this.oauthProviders.set(name, provider);
      provider.onLog = (message) => this.log(message);
      provider.onBeforeAuthorizationOpen = (request) =>
        this.onBeforeAuthorizationOpen(request);
      provider.onTokensSaved = async (request) => {
        await this.authCoordinator.incrementTokenGeneration(
          request.serverIdentityHash,
        );
      };
      provider.readTokenGeneration = (identity) =>
        this.authCoordinator.readTokenGeneration(identity);
      provider.onAuthEvent = (event) => this.authCoordinator.record(event);
      try {
        const attemptId = randomUUID();
        provider.authorizationAttempt = {
          serverName: cfg.name,
          serverUrl: cfg.url,
          serverIdentityHash,
          trigger: "manual-reauth",
          userInitiated: true,
          authMode: "interactive",
          attemptId,
          rootAttemptId: attemptId,
          retryCount: 0,
          hubScope: this.options.hubScope,
          hubGeneration: this.options.hubGeneration,
          tokenGenerationBefore:
            await this.authCoordinator.readTokenGeneration(serverIdentityHash),
        };
        controller.signal.throwIfAborted();
        await provider.start();
        await withHttpConnectLock(
          cfg.url,
          () => provider.forceReauth(),
          controller.signal,
          { preemptOthers: true },
        );
        controller.signal.throwIfAborted();
      } catch (err) {
        provider.stop();
        if (this.oauthProviders.get(name) === provider) {
          this.oauthProviders.delete(name);
        }
        if (controller.signal.aborted) return;
        throw err;
      } finally {
        if (this.connectionAttempts.get(name) === attempt) {
          this.connectionAttempts.delete(name);
        }
      }
      // Keep the callback server alive for the immediate reconnect handoff.
    }

    try {
      // forceReauth already completed an explicit browser flow. If the freshly
      // saved tokens are still rejected during reconnect, suppress another
      // automatic fallback prompt and enter manual reauth mode instead.
      await this.connectServer(cfg, {
        authMode: "interactive",
        trigger: "manual-reauth",
        userInitiated: true,
      });
    } finally {
      const current = this.servers.get(cfg.name);
      if (!current || current.status !== "connected") {
        this.oauthProviders.get(cfg.name)?.stop();
        this.oauthProviders.delete(cfg.name);
      }
    }
    this.onStatusChange?.(this.getServerInfos());
  }

  /** Disconnect all servers. */
  async disconnectAll(): Promise<void> {
    const subscriptions = [...this.resourceSubscriptions.values()];
    this.resourceSubscriptions.clear();
    await Promise.all(subscriptions.map(({ manager }) => manager.dispose()));
    await Promise.all(
      Array.from(
        new Set([
          ...this.servers.keys(),
          ...this.connectionAttempts.keys(),
          ...this.oauthProviders.keys(),
          ...this.pendingInteractiveServers.keys(),
        ]),
      ).map((n) => this.disconnectServer(n)),
    );
    this.pendingInteractiveServers.clear();
    this.pendingActivations.clear();
    this.disabledServers.clear();
    this.onStatusChange?.(this.getServerInfos());
  }

  /** All tool definitions from connected servers (prefixed). */
  getToolDefs(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];
    for (const server of this.servers.values()) {
      if (server.status === "connected") tools.push(...server.tools);
    }
    return tools;
  }

  /** Tools explicitly annotated read-only by their MCP servers. */
  getReadOnlyToolDefs(): ToolDefinition[] {
    const tools: ToolDefinition[] = [];
    for (const server of this.servers.values()) {
      if (server.status !== "connected") continue;
      tools.push(
        ...server.tools.filter((tool) => {
          const parsed = parseMcpToolName(tool.name);
          return Boolean(
            parsed && server.parallelSafeToolNames.has(parsed.bareToolName),
          );
        }),
      );
    }
    return tools;
  }

  /** Whether a tool is explicitly annotated read-only by its MCP server. */
  isToolReadOnly(serverName: string, toolName: string): boolean {
    return (
      this.servers.get(serverName)?.parallelSafeToolNames.has(toolName) ?? false
    );
  }

  /** Get tool names only (for mode filtering). */
  getToolNames(): string[] {
    return this.getToolDefs().map((t) => t.name);
  }

  /** All resources from connected servers, keyed as `servername__uri`. */
  getAllResources(): Array<McpResource & { serverName: string }> {
    const resources: Array<McpResource & { serverName: string }> = [];
    for (const server of this.servers.values()) {
      if (server.status === "connected") {
        for (const r of server.resources) {
          resources.push({ ...r, serverName: server.name });
        }
      }
    }
    return resources;
  }

  /** All prompts from connected servers. */
  getAllPrompts(): Array<McpPrompt & { serverName: string }> {
    const prompts: Array<McpPrompt & { serverName: string }> = [];
    for (const server of this.servers.values()) {
      if (server.status === "connected") {
        for (const p of server.prompts) {
          prompts.push({ ...p, serverName: server.name });
        }
      }
    }
    return prompts;
  }

  getServerInfos(): McpServerInfo[] {
    return [
      ...Array.from(this.servers.values()).map((server) => ({
        name: server.name,
        status: server.status,
        error: server.error,
        toolCount: server.tools.length,
        resourceCount: server.resources.length,
        promptCount: server.prompts.length,
        tools: server.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
        })),
      })),
      ...Array.from(this.pendingInteractiveServers.values()).map((config) => ({
        name: config.name,
        status: "disconnected" as const,
        error: this.deferredConfigs.has(config)
          ? "Starts the first time an agent uses this server."
          : "Sign-in required. Sign in now, or it starts the first time an agent uses this server.",
        toolCount: 0,
        resourceCount: 0,
        promptCount: 0,
        tools: [],
        awaitingSignIn: !this.deferredConfigs.has(config),
      })),
      ...Array.from(this.disabledServers.values()).map((config) => ({
        name: config.name,
        status: "disabled" as const,
        toolCount: 0,
        resourceCount: 0,
        promptCount: 0,
        tools: [],
      })),
      // An attempt with no runtime entry yet (for example a reauthentication
      // waiting for the browser) would otherwise look like a server that was
      // never started, whose Connect action is a silent no-op while it runs.
      ...Array.from(this.connectionAttempts.entries())
        .filter(
          ([name]) =>
            !this.servers.has(name) &&
            !this.pendingInteractiveServers.has(name) &&
            !this.disabledServers.has(name),
        )
        .map(([name, attempt]) => ({
          name,
          status: "connecting" as const,
          error: attempt.browserSignIn
            ? "Waiting for browser sign-in. Reauthenticate to start again."
            : undefined,
          toolCount: 0,
          resourceCount: 0,
          promptCount: 0,
          tools: [],
        })),
    ];
  }

  /** Check a named discovery target without connecting it or executing a tool. */
  async validateServerForDiscovery(name: string): Promise<void> {
    const server = this.servers.get(name);
    if (server?.status === "connected") await this.checkServerConfig(server);
  }

  /** Why a `.mcp.json` server may not be used, or undefined when it may. */
  private async checkProjectFileServer(
    server: ConnectedServer,
  ): Promise<string | undefined> {
    return isProjectFileMcpConfig(server.config)
      ? await this.checkServerConfig(server)
      : undefined;
  }

  private async checkServerConfig(
    server: ConnectedServer,
  ): Promise<string | undefined> {
    if (
      (server.config.provenance?.kind !== "agent-plugin" ||
        this.options.isConfigCurrent) &&
      (await this.configIsCurrent(server.config))
    )
      return undefined;

    const error =
      server.config.provenance?.kind === "agent-plugin"
        ? `MCP server '${server.name}' is no longer authorized by the current plugin catalog`
        : `MCP server '${server.name}' configuration changed or was disabled. Reconnect using the current configuration.`;
    // A replacement may have connected during the asynchronous config check.
    if (
      this.servers.get(server.name) === server &&
      server.status === "connected"
    ) {
      server.status = "error";
      server.error = error;
      this.onStatusChange?.(this.getServerInfos());
    }
    return error;
  }

  /**
   * Dispatch a tool call to the appropriate MCP server.
   * Returns full ToolResult including image content where applicable.
   */
  async callTool(
    prefixedName: string,
    input: Record<string, unknown>,
    options?: Pick<RequestOptions, "signal"> & {
      readonly authorizedByCaller?: boolean;
      readonly requestContext?: Readonly<McpHubRequestContext>;
      /** Receives the server's `notifications/progress` for this call. */
      readonly onProgress?: (progress: {
        progress: number;
        total?: number;
        message?: string;
      }) => void;
      /** Sent only to servers advertising {@link MCP_SESSION_CONTEXT_EXTENSION}. */
      readonly sessionContext?: McpSessionContext;
    },
  ): Promise<ToolResult> {
    const parsed = parseMcpToolName(prefixedName);
    if (!parsed) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: `Invalid MCP tool name: ${prefixedName}`,
            }),
          },
        ],
      };
    }

    const { serverName, bareToolName: toolName } = parsed;
    const server = this.servers.get(serverName);

    if (!server || server.status !== "connected") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: `MCP server '${serverName}' is not connected`,
            }),
          },
        ],
      };
    }

    const error = await this.checkServerConfig(server);
    if (error) {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ error }),
          },
        ],
        isError: true,
        error: {
          kind: "mcp_catalog_changed",
          message: `MCP server '${serverName}' is no longer current.`,
        },
      };
    }

    const authorization = this.options.onBeforeToolCall
      ? await this.options.onBeforeToolCall({
          context:
            options?.requestContext ??
            this.host.getRequestContext?.() ??
            this.host.requestContext,
          serverName,
          bareToolName: toolName,
          input,
          config: server.config,
          approvedByCaller: options?.authorizedByCaller === true,
        })
      : server.config.provenance?.kind === "agent-plugin" ||
          isProjectFileMcpConfig(server.config)
        ? "deny"
        : "allow";
    if (authorization !== "allow") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: `MCP tool '${prefixedName}' is not authorized by the current policy`,
            }),
          },
        ],
        isError: true,
        error: {
          kind: "mcp_tool_not_authorized",
          message: `MCP tool '${prefixedName}' is not authorized.`,
        },
      };
    }

    // Elicitations the user answers while this call runs are recorded on its
    // result for the transcript (display-only, never sent to the model).
    const call: InFlightMcpCall = { interactions: [] };
    let calls = this.inFlightCalls.get(serverName);
    if (!calls) {
      calls = new Set();
      this.inFlightCalls.set(serverName, calls);
    }
    calls.add(call);
    try {
      const result = await this.callAuthorizedTool(
        server,
        serverName,
        toolName,
        input,
        options,
      );
      // Approval may have ended while the call ran, so its output is not used.
      const withdrawn = await this.checkProjectFileServer(server);
      if (withdrawn)
        return unknownCompletionResult(
          "mcp_catalog_changed",
          serverName,
          toolName,
          withdrawn,
        );
      return call.interactions.length > 0
        ? {
            ...result,
            uiMeta: {
              ...result.uiMeta,
              mcpInteractions: [...call.interactions],
            },
          }
        : result;
    } finally {
      calls.delete(call);
      if (calls.size === 0 && this.inFlightCalls.get(serverName) === calls) {
        this.inFlightCalls.delete(serverName);
      }
    }
  }

  /**
   * Records an answered elicitation against the call that caused it. A server
   * request carries no call identity, so it is attributed only when exactly
   * one call to that server is in flight; otherwise the record is dropped
   * rather than guessed.
   */
  private recordElicitationInteraction(
    serverName: string,
    interaction: McpElicitationInteraction,
  ): void {
    const calls = this.inFlightCalls.get(serverName);
    if (!calls || calls.size !== 1) return;
    for (const call of calls) call.interactions.push(interaction);
  }

  private async callAuthorizedTool(
    server: ConnectedServer,
    serverName: string,
    toolName: string,
    input: Record<string, unknown>,
    options:
      | {
          readonly signal?: AbortSignal;
          readonly onProgress?: (progress: {
            progress: number;
            total?: number;
            message?: string;
          }) => void;
          readonly sessionContext?: McpSessionContext;
        }
      | undefined,
  ): Promise<ToolResult> {
    const sessionContext =
      options?.sessionContext && serverAcceptsSessionContext(server.client)
        ? options.sessionContext
        : undefined;
    const configuredTimeout = server.config.timeout;
    const timeout =
      typeof configuredTimeout === "number" &&
      Number.isFinite(configuredTimeout) &&
      configuredTimeout >= 1
        ? configuredTimeout
        : 60_000;
    const taskTool =
      server.config.followReadOnlyTasks === true &&
      server.client.getNegotiatedProtocolVersion() === "2025-11-25" &&
      server.client.getServerCapabilities()?.tasks?.requests?.tools?.call
        ? server.taskTools?.get(toolName)
        : undefined;
    try {
      const result = await this.withInteractiveAuthForUse(
        serverName,
        async () => {
          if (taskTool) {
            // The SDK adapter owns client callbacks: share one per connection.
            const session = (server.taskSession ??= createTaskSessionFromClient(
              server.client,
              {
                endpointId: serverName,
                tools: {
                  currentTool: (name) => {
                    const tool = server.taskTools?.get(name);
                    return tool && toolDeclarationFromMcpTool(tool);
                  },
                },
                onError: (error) =>
                  this.log(
                    `[mcp:${serverName}] task error: ${this.summarizeUnknown(error)}`,
                  ),
              },
            ));
            const execution = await session.callTool(
              toolName,
              input as Parameters<typeof session.callTool>[1],
              {
                task: { preference: "prefer" },
                signal: options?.signal,
                requestTimeoutMs: timeout,
                metadata: sessionContext
                  ? { [MCP_SESSION_CONTEXT_EXTENSION]: { ...sessionContext } }
                  : undefined,
              },
            );
            const cancel = () => {
              if (
                execution.kind === "task" &&
                server.client.getServerCapabilities()?.tasks?.cancel
              ) {
                void execution
                  .cancel()
                  .catch(() =>
                    this.log(
                      `[mcp:${serverName}] task cancellation unconfirmed`,
                    ),
                  );
              }
            };
            options?.signal?.addEventListener("abort", cancel, { once: true });
            if (options?.signal?.aborted) cancel();
            try {
              const { outcome } = await execution.settle({
                close: false,
                signal: options?.signal,
                onEvent: (event) => {
                  if (event.type !== "task") return;
                  // The v1 driver polls status but cannot answer input via tasks/result.
                  if (event.task.status === "input_required") {
                    cancel();
                    throw new TaskInputRequiredError(
                      `MCP task '${toolName}' requires input that AgentLink cannot provide in task mode. Check its remote status before trying without followReadOnlyTasks.`,
                    );
                  }
                  try {
                    options?.onProgress?.(
                      normalizeMcpProgress({
                        progress: 0,
                        message: event.task.statusMessage ?? event.task.status,
                      }),
                    );
                  } catch {
                    this.log(
                      `[mcp:${serverName}] task progress listener failed`,
                    );
                  }
                },
              });
              if (outcome.status === "completed") return outcome.result;
              // The adapter also represents failed *requests* as failed outcomes.
              // Only a terminal server snapshot confirms a remote failure.
              if (outcome.status === "failed") {
                if (outcome.task?.status !== "failed") throw outcome.error;
                // ext-tasks v1 stops at failed, even when the server retained
                // the original tool error. Fetch that result, never tools/call.
                try {
                  const failed = await server.client.request(
                    {
                      method: "tasks/result",
                      params: { taskId: outcome.task.taskId },
                    },
                    CallToolResultSchema,
                    { signal: options?.signal, timeout },
                  );
                  if (failed.content.length || failed.structuredContent) {
                    return { ...failed, isError: true };
                  }
                } catch (error) {
                  if (
                    options?.signal?.aborted ||
                    error instanceof ProtocolError
                  )
                    throw error;
                  if (this.isAuthFailureError(error))
                    await this.handleRuntimeAuthFailure(serverName, error);
                  this.log(
                    `[mcp:${serverName}] failed task result unavailable: ${this.summarizeUnknown(error)}`,
                  );
                  // The failure is confirmed even if its payload has expired.
                }
              }
              const reason =
                outcome.task?.statusMessage ??
                (outcome.status === "failed"
                  ? outcome.error.message
                  : "Cancelled by server");
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: `MCP task ${outcome.status}: ${reason}`,
                  },
                ],
              };
            } finally {
              options?.signal?.removeEventListener("abort", cancel);
              await execution.close();
            }
          }
          return server.client.callTool(
            {
              name: toolName,
              arguments: input,
              ...(sessionContext
                ? {
                    _meta: {
                      [MCP_SESSION_CONTEXT_EXTENSION]: { ...sessionContext },
                    },
                  }
                : {}),
            },
            {
              signal: options?.signal,
              timeout,
              // Requesting progress also lets a live server extend the timeout.
              onprogress: (progress) => {
                if (!options?.onProgress) return;
                try {
                  options.onProgress(normalizeMcpProgress(progress));
                } catch (error) {
                  this.log(
                    `[mcp:${serverName}] progress listener failed: ${this.summarizeUnknown(error)}`,
                  );
                }
              },
              resetTimeoutOnProgress: true,
            },
          );
        },
      );
      if (!isCallToolResult(result)) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error:
                  "MCP server returned a task-based tool result, which AgentLink does not support.",
              }),
            },
          ],
          isError: true,
          error: {
            kind: "mcp_tool_error",
            message:
              "MCP server returned an unsupported task-based tool result.",
          },
        };
      }
      const outputValidator = server.outputValidators.get(toolName);
      if (outputValidator && !result.isError) {
        if (!result.structuredContent) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: `MCP tool '${toolName}' declares an output schema but returned no structured content.`,
                }),
              },
            ],
            isError: true,
            error: {
              kind: "mcp_protocol_error",
              message: `MCP tool '${toolName}' returned no structured content.`,
            },
          };
        }
        const validation = outputValidator(result.structuredContent);
        if (!validation.valid) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: `MCP tool '${toolName}' returned structured content that does not match its output schema.`,
                  details: validation.errorMessage,
                }),
              },
            ],
            isError: true,
            error: {
              kind: "mcp_protocol_error",
              message: `MCP tool '${toolName}' returned invalid structured content.`,
            },
          };
        }
      }
      return normalizeMcpToolResult(result, (message) =>
        this.log(`[mcp:${serverName}] ${message}`),
      );
    } catch (caught) {
      let err = caught;
      if (options?.signal?.aborted) {
        return unknownCompletionResult(
          "mcp_request_cancelled",
          serverName,
          toolName,
          `MCP tool '${toolName}' was cancelled.`,
        );
      }
      if (taskTool) {
        // Preserve SDK error identity for transport and OAuth recovery below.
        while (
          (err instanceof TaskFailedError || err instanceof DispatchError) &&
          err.cause instanceof Error
        ) {
          err = err.cause;
        }
        if (
          err instanceof JsonRpcResponseError ||
          err instanceof ProtocolError
        ) {
          return {
            isError: true,
            error: { kind: "mcp_protocol_error", message: err.message },
            content: [
              {
                type: "text",
                text: JSON.stringify({ code: err.code, error: err.message }),
              },
            ],
          };
        }
      }
      if (isHttpNotFound(err) && server.status !== "connected") {
        return expiredSessionResult(serverName, toolName);
      }
      // Between polls the Tasks adapter reports closure as a plain Error.
      if (
        taskTool &&
        server.status !== "connected" &&
        err instanceof Error &&
        err.message === "MCP client connection closed"
      ) {
        err = new SdkError(SdkErrorCode.ConnectionClosed, err.message);
      }
      const transportFailure = describeMcpTransportFailure(
        err,
        serverName,
        toolName,
        timeout,
      );
      if (transportFailure) return transportFailure;
      if (taskTool) {
        if (err instanceof TaskInputRequiredError) {
          return unknownCompletionResult(
            "mcp_task_input_required",
            serverName,
            toolName,
            err.message,
          );
        }
        let message = `Could not obtain a final result for MCP task '${toolName}'.`;
        if (this.isAuthFailureError(err)) {
          message = await this.handleRuntimeAuthFailure(serverName, err);
        } else {
          this.log(
            `[mcp:${serverName}] ${message} ${this.summarizeUnknown(err)}`,
          );
        }
        return unknownCompletionResult(
          "mcp_tool_error",
          serverName,
          toolName,
          message,
        );
      }
      const outputSchemaError = describeOutputSchemaError(err, toolName);
      if (outputSchemaError) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: outputSchemaError }),
            },
          ],
          isError: true,
          error: {
            kind: "mcp_protocol_error",
            message: outputSchemaError,
          },
        };
      }
      const msg = await this.handleRuntimeAuthFailure(serverName, err);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
      };
    }
  }

  /**
   * Read a specific resource from an MCP server.
   * Pass `servername__uri` or just `uri` if serverName is provided separately.
   */
  async readResource(
    serverName: string,
    uri: string,
    options?: McpResourceReadOptions,
  ): Promise<ToolResult> {
    const failure = (kind: string, message: string): ToolResult => ({
      isError: true,
      error: { kind, message },
      content: [
        { type: "text", text: JSON.stringify({ error: message, code: kind }) },
      ],
    });
    const cancelled = () =>
      failure("mcp_request_cancelled", "MCP resource read cancelled.");
    if (options?.signal?.aborted) return cancelled();
    const server = this.servers.get(serverName);
    if (!server || server.status !== "connected") {
      return failure(
        "mcp_not_connected",
        "MCP resource server is not connected.",
      );
    }
    const withdrawn = await this.checkProjectFileServer(server);
    if (withdrawn) return failure("mcp_catalog_changed", withdrawn);
    const automatic = options?.interactive === false;
    const state = { interactionRequired: false };
    if (automatic) {
      let reads = this.automaticResourceReads.get(server.client);
      if (!reads)
        this.automaticResourceReads.set(server.client, (reads = new Set()));
      reads.add(state);
    }
    try {
      const meta = sessionContextMeta(server.client, options?.sessionContext);
      const read = () =>
        server.client.readResource(
          { uri, ...(meta ? { _meta: meta } : {}) },
          {
            signal: options?.signal,
            ...(automatic
              ? { allowInputRequired: true, cache: "no-store" as const }
              : {}),
          },
        );
      const result = automatic
        ? await this.noninteractiveResourceUse.run(true, read)
        : await this.withInteractiveAuthForUse(serverName, read);
      if (options?.signal?.aborted) return cancelled();
      const withdrawnDuringRead = await this.checkProjectFileServer(server);
      if (withdrawnDuringRead)
        return failure("mcp_catalog_changed", withdrawnDuringRead);
      if (
        state.interactionRequired ||
        (result as { resultType?: string }).resultType === "input_required"
      ) {
        return failure(
          "mcp_interaction_required",
          "MCP resource read needs user interaction. Recover explicitly before resuming automatic reads.",
        );
      }
      if (
        automatic &&
        result.contents.some((content) => !("text" in content))
      ) {
        return failure(
          "mcp_resource_unsupported_content",
          "Automatic MCP resource reads support text snapshots only.",
        );
      }
      const parts: ToolResult["content"] = [];
      for (const c of result.contents) {
        if ("text" in c && c.text !== undefined) {
          parts.push({ type: "text", text: c.text });
        } else if ("blob" in c && c.blob) {
          const mime = c.mimeType ?? "";
          if (mime.startsWith("image/")) {
            parts.push({ type: "image", data: c.blob, mimeType: mime });
          } else {
            parts.push({ type: "text", text: `[Binary: ${uri}]` });
          }
        }
      }
      return { content: parts.length ? parts : [{ type: "text", text: "" }] };
    } catch (err) {
      if (options?.signal?.aborted) return cancelled();
      // Runtime recovery may launch sign-in. Automatic reads never invoke it,
      // and raw server/HTTP errors are not safe to insert into model context.
      if (!automatic)
        await this.handleRuntimeAuthFailure(serverName, err).catch(
          () => undefined,
        );
      return failure(
        automatic ? "mcp_resource_read_paused" : "mcp_resource_read_failed",
        automatic
          ? "MCP resource read paused. Check the server and recover explicitly before resuming."
          : "MCP resource read failed. Check the server connection.",
      );
    } finally {
      if (automatic) {
        const reads = this.automaticResourceReads.get(server.client);
        reads?.delete(state);
        if (!reads?.size) this.automaticResourceReads.delete(server.client);
      }
    }
  }

  /** Opaque origin to bind together with the skill URI and revision in approvals. */
  getSkillServerIdentity(serverName: string): string | undefined {
    return this.getSkillServer(serverName)?.skillIdentity;
  }

  /** Discover verifiable manifests without reading their resources or starting sign-in. */
  async listSkills(serverName: string): Promise<McpSkill[]> {
    const server = this.getSkillServer(serverName);
    return server ? this.runSkillOperation(server, listMcpSkills) : [];
  }

  /** Revalidate the manifest, then read and verify exactly one listed text resource. */
  async readSkillFile(
    serverName: string,
    skill: McpSkill,
    relativePath: string,
  ): Promise<string> {
    const server = this.getSkillServer(serverName);
    if (!server)
      throw new Error(
        "MCP skill server is not connected or does not support skills.",
      );
    return this.runSkillOperation(server, (request) =>
      readMcpSkillFile(request, skill, relativePath),
    );
  }

  private getSkillServer(name: string): ConnectedServer | undefined {
    const server = this.servers.get(name);
    return this.options.enableSkills &&
      server?.status === "connected" &&
      server.skillConfigHash &&
      !server.connectionController.signal.aborted &&
      supportsMcpSkills(currentServerCapabilities(server.client))
      ? server
      : undefined;
  }

  private async readSkillConnectionIdentity(
    server: ConnectedServer,
  ): Promise<string | undefined> {
    try {
      const tokens = await this.oauthProviders.get(server.name)?.tokens();
      return createHash("sha256")
        .update(
          JSON.stringify([
            server.skillConfigHash,
            tokens?.access_token,
            tokens?.refresh_token,
            tokens?.token_type,
            tokens?.scope,
          ]),
        )
        .digest("hex");
    } catch {
      // If the host cannot identify the credentials, do not reuse an approval.
      return undefined;
    }
  }

  private async runSkillOperation<T>(
    server: ConnectedServer,
    operation: (request: Parameters<typeof listMcpSkills>[0]) => Promise<T>,
  ): Promise<T> {
    const signal = AbortSignal.any([
      server.connectionController.signal,
      AbortSignal.timeout(MCP_SKILL_OPERATION_TIMEOUT_MS),
    ]);
    const identity = server.skillIdentity;
    const assertCurrent = async () => {
      if (
        signal.aborted ||
        this.getSkillServer(server.name) !== server ||
        !(await this.configIsCurrent(server.config)) ||
        this.getSkillServer(server.name) !== server ||
        signal.aborted
      )
        throw new Error(
          "MCP skill server connection or configuration changed.",
        );
    };
    const checkIdentity = async () => {
      const current = await this.readSkillConnectionIdentity(server);
      await assertCurrent();
      if (
        !identity ||
        current !== identity ||
        server.skillIdentity !== identity
      ) {
        // A subsequent discovery can use the new origin; the current operation
        // cannot cross an account or credential change.
        server.skillIdentity = current;
        throw new Error(
          "MCP skill server credentials changed or could not be verified. Refresh the skill listing.",
        );
      }
    };
    await checkIdentity();
    const state = { interactionRequired: false };
    let reads = this.automaticResourceReads.get(server.client);
    if (!reads)
      this.automaticResourceReads.set(server.client, (reads = new Set()));
    reads.add(state);
    try {
      const value = await operation(async (method, params) => {
        await assertCurrent();
        let result;
        try {
          // Generic protocol requests bypass the SDK's resource and list caches.
          result = await this.noninteractiveResourceUse.run("skill", () =>
            server.client.request({ method, params }, ResultSchema, {
              signal,
              timeout: MCP_SKILL_RPC_TIMEOUT_MS,
              allowInputRequired: true,
            }),
          );
        } catch {
          throw new Error(
            `MCP skill request failed (${method}). Check the server connection.`,
          );
        }
        if (
          state.interactionRequired ||
          result.resultType === "input_required"
        ) {
          throw new Error("MCP skill request requires user interaction.");
        }
        return result;
      });
      await checkIdentity();
      return value;
    } finally {
      reads.delete(state);
      if (!reads.size) this.automaticResourceReads.delete(server.client);
    }
  }

  supportsResourceSubscriptions(serverName?: string): boolean {
    const entries = serverName
      ? [this.servers.get(serverName)]
      : [...this.servers.values()];
    return entries.some(
      (entry) =>
        entry?.status === "connected" &&
        currentServerCapabilities(entry.client)?.resources?.subscribe === true,
    );
  }

  /** Replace only this session's resource stream on the existing connection. */
  async subscribeResources(
    serverName: string,
    sessionId: string,
    uris: readonly string[],
    options: {
      readonly sessionContext?: McpSessionContext;
      readonly onUpdated: (uri: string) => void;
      readonly onError: (error: string) => void;
      readonly onReconnected?: () => void;
    },
  ): Promise<{ dispose(): Promise<void> }> {
    const server = this.servers.get(serverName);
    if (!server || server.status !== "connected" || !server.client.transport) {
      throw new Error("MCP resource server is not connected.");
    }
    // Other servers must stay synchronous here: replacing a subscription relies
    // on the calls being registered in order.
    const withdrawn =
      isProjectFileMcpConfig(server.config) &&
      (await this.checkServerConfig(server));
    if (withdrawn) throw new Error(withdrawn);
    let subscriptions = this.resourceSubscriptions.get(serverName);
    if (!subscriptions) {
      const manager = new McpResourceSubscriptions();
      subscriptions = {
        config: JSON.stringify(server.config),
        manager,
      };
      this.resourceSubscriptions.set(serverName, subscriptions);
      manager.attach(server.client, server.client.transport);
    }
    return subscriptions.manager.subscribe(sessionId, uris, {
      ...options,
      meta: (client) => sessionContextMeta(client, options.sessionContext),
    });
  }

  /**
   * Get a prompt from an MCP server and return its messages as text.
   */
  async getPrompt(
    serverName: string,
    promptName: string,
    args?: Record<string, string>,
  ): Promise<ToolResult> {
    const server = this.servers.get(serverName);
    if (!server || server.status !== "connected") {
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: `Server '${serverName}' not connected`,
            }),
          },
        ],
      };
    }
    const refused = (error: string): ToolResult => ({
      content: [{ type: "text", text: JSON.stringify({ error }) }],
    });
    const withdrawn = await this.checkProjectFileServer(server);
    if (withdrawn) return refused(withdrawn);
    try {
      const result = await this.withInteractiveAuthForUse(serverName, () =>
        server.client.getPrompt({
          name: promptName,
          arguments: args,
        }),
      );
      const withdrawnDuringUse = await this.checkProjectFileServer(server);
      if (withdrawnDuringUse) return refused(withdrawnDuringUse);
      const text = result.messages
        .map((m) => {
          const content =
            m.content.type === "text" ? m.content.text : `[${m.content.type}]`;
          return `${m.role}: ${content}`;
        })
        .join("\n\n");
      return { content: [{ type: "text", text: text || "" }] };
    } catch (err) {
      const msg = await this.handleRuntimeAuthFailure(serverName, err);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
      };
    }
  }

  /**
   * Fetch one prompt for a user-run slash command, keeping each message's
   * role. Text and embedded text resources are kept; other content becomes a
   * short placeholder, since the result is shown to the user for approval.
   */
  async getPromptMessages(
    serverName: string,
    promptName: string,
    args: Record<string, string>,
    options?: { readonly sessionContext?: McpSessionContext },
  ): Promise<McpPromptMessagesResult> {
    const server = this.servers.get(serverName);
    if (!server || server.status !== "connected") {
      return { ok: false, error: `Server '${serverName}' not connected` };
    }
    const withdrawn = await this.checkProjectFileServer(server);
    if (withdrawn) return { ok: false, error: withdrawn };
    if (!server.prompts.some((prompt) => prompt.name === promptName)) {
      return {
        ok: false,
        error: `Server '${serverName}' does not offer prompt '${promptName}'`,
      };
    }
    const meta = sessionContextMeta(server.client, options?.sessionContext);
    try {
      const result = await this.withInteractiveAuthForUse(serverName, () =>
        server.client.getPrompt({
          name: promptName,
          arguments: args,
          ...(meta ? { _meta: meta } : {}),
        }),
      );
      const withdrawnDuringUse = await this.checkProjectFileServer(server);
      if (withdrawnDuringUse) return { ok: false, error: withdrawnDuringUse };
      return {
        ok: true,
        ...(typeof result.description === "string"
          ? { description: result.description }
          : {}),
        messages: result.messages.map((message) => ({
          role: message.role === "assistant" ? "assistant" : "user",
          text: promptContentText(message.content),
        })),
      };
    } catch (err) {
      return {
        ok: false,
        error: await this.handleRuntimeAuthFailure(serverName, err),
      };
    }
  }

  /** True when a connected server advertises `completion/complete`. */
  supportsCompletions(serverName: string): boolean {
    const server = this.servers.get(serverName);
    if (!server || server.status !== "connected") return false;
    return Boolean(currentServerCapabilities(server.client)?.completions);
  }

  /**
   * Ask a server to complete a prompt argument value. Best effort: returns no
   * values when the server lacks the capability or the request fails.
   */
  async completePromptArgument(
    serverName: string,
    promptName: string,
    argument: { name: string; value: string },
    context: Record<string, string> = {},
    options?: { readonly sessionContext?: McpSessionContext },
  ): Promise<{ values: string[]; hasMore: boolean }> {
    const empty = { values: [], hasMore: false };
    const server = this.servers.get(serverName);
    if (!server || !this.supportsCompletions(serverName)) return empty;
    if (!server.prompts.some((prompt) => prompt.name === promptName)) {
      return empty;
    }
    if (await this.checkProjectFileServer(server)) return empty;
    const meta = sessionContextMeta(server.client, options?.sessionContext);
    try {
      const result = await server.client.complete(
        {
          ref: { type: "ref/prompt", name: promptName },
          argument,
          ...(Object.keys(context).length > 0
            ? { context: { arguments: context } }
            : {}),
          ...(meta ? { _meta: meta } : {}),
        },
        { timeout: MCP_COMPLETION_TIMEOUT_MS },
      );
      if (await this.checkProjectFileServer(server)) return empty;
      const values = result.completion.values
        .filter(
          (value): value is string =>
            typeof value === "string" &&
            value.length > 0 &&
            value.length <= MCP_COMPLETION_VALUE_MAX_CHARS,
        )
        .slice(0, MCP_COMPLETION_MAX_VALUES);
      return {
        values,
        hasMore:
          result.completion.hasMore === true ||
          result.completion.values.length > values.length,
      };
    } catch (err) {
      this.log(
        `[${serverName}] completion/complete failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return empty;
    }
  }

  /** True if a tool name belongs to an MCP server (contains '__'). */
  static isMcpTool(name: string): boolean {
    return isMcpToolName(name);
  }
}
