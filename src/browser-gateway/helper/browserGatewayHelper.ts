import * as fsSync from "fs";
import {
  CodexTurnState,
  ResponsesConversationState,
} from "@agentlink/core/codex";
import {
  createNodeHostAgentInstructions,
  createResponsesWebSocketConnector,
  isAgentInstructionToolName,
  type AgentInstructionToolName,
  type NodeHostAgentInstructions,
  type NodeHostAgentInstructionsSnapshot,
} from "@agentlink/node-host";
import * as fs from "fs/promises";
import * as http from "http";
import * as https from "https";
import * as os from "os";
import * as path from "path";
import { PassThrough, Writable } from "stream";
import { createHash, randomUUID } from "crypto";
import { execFile } from "child_process";
import { z } from "zod";
import type { AgentRuntimeErrorPresentation } from "@agentlink/protocol/agent-error-presentation";
import {
  buildAgentErrorMessage,
  getAgentErrorActions,
  getAgentErrorCode,
  hasAgentRetryableErrorFlag,
  isAgentAuthErrorMessage,
  isAgentRetryableErrorMessage,
} from "../../shared/agentErrors.js";

import {
  resolveRegisteredBrowserGatewayDataPlaneModes,
  type BrowserGatewayDataPlaneMode,
} from "../browserGatewayDataPlaneMode.js";
import {
  getBrowserGatewayRegistryPath,
  invalidateBrowserGatewayInstanceHealth,
  isBrowserGatewayInstanceProcessAlive,
  listBrowserGatewayInstances,
  listCheckedBrowserGatewayInstances,
  listHealthyBrowserGatewayInstances,
  listRegisteredBrowserGatewayInstances,
  setBrowserGatewayRegistryLogger,
  type BrowserGatewayInstanceRecord,
} from "../browserGatewayRegistry.js";
import {
  BAKED_BROWSER_GATEWAY_THEME,
  readBrowserGatewayThemeCache,
} from "../browserGatewayThemeCache.js";
import {
  applyBrowserGatewayMcpClientCapabilities,
  buildBrowserGatewayHelperTrustHeaders,
  classifyBrowserGatewayClientOrigin,
  hasBrowserGatewayMcpSecretWrite,
  hasBrowserGatewayMcpCredentialRedirect,
} from "../browserGatewayRequestTrust.js";
import {
  AskAgentController,
  type AskAgentControllerPublication,
  type AskAgentControllerSnapshot,
  type AskAgentControllerState,
  type AskAgentControllerTurn,
} from "./AskAgentController.js";
import {
  AskAgentOwnerAdapter,
  askAgentOwnerCommandCapabilities,
  askAgentOwnerGenerationId,
  type AskAgentOwnerResolvedDetail,
} from "./AskAgentOwnerAdapter.js";
import { ASK_AGENT_QUEUE_INTERJECT_CAPABILITY } from "../askAgentCapabilities.js";
import {
  BROWSER_GATEWAY_DATA_PLANE_FEATURES,
  BROWSER_GATEWAY_HELPER_PROTOCOL_VERSION,
  type BrowserGatewayClientLeaseRequest,
  type BrowserGatewayClientReleaseRequest,
  type BrowserGatewayCoreOwnerHeartbeatRequest,
  type BrowserGatewayCoreOwnerLeaseRegistration,
  type BrowserGatewayDeviceRevokeRequest,
  type BrowserGatewayModelAuthLeaseRequest,
  type BrowserGatewayModelAuthLeaseRevokeRequest,
  type BrowserGatewayModelAuthLeaseValidationRequest,
  type BrowserGatewayModelCatalogPublishRequest,
  type BrowserGatewayModelCredentialClearRequest,
  type BrowserGatewayModelCredentialClearResponse,
  type BrowserGatewayOpenAiCompatibleRuntimeProfiles,
  type BrowserGatewayPromptProfileResolutions,
  type BrowserGatewayModelCredentialGrantRequest,
  type BrowserGatewayMemoryRuntimeDescriptor,
  type BrowserGatewayDevicesListResponse,
  type BrowserGatewayHelperDiscoveryRecord,
  type BrowserGatewayHelperHealthResponse,
  type BrowserGatewayInstanceStatusSummary,
  type BrowserGatewayMdnsState,
  type BrowserGatewayPairingCancelRequest,
  type BrowserGatewayPairingCreateRequest,
  type BrowserGatewayPairingCreateResponse,
  type BrowserGatewayPairingStatusResponse,
} from "../protocol.js";
import type { BrowserGatewayThemeSnapshot } from "@agentlink/protocol/browser-gateway-theme";
import type {
  ImageAttribution,
  ToolResult,
} from "@agentlink/protocol/tool-result";
import type {
  McpConfigBatchMutation,
  McpConfigMutationResult,
  McpConfigSnapshot,
} from "@agentlink/protocol/mcp-manager";
import type {
  McpFormElicitationInput,
  McpFormElicitationResponse,
} from "@agentlink/protocol/mcp-elicitation";
import {
  buildMcpConfigEntries,
  buildMcpConfigRevision,
  getMcpConfigSources,
  getAskAgentMcpConfigPaths,
  inspectAskAgentMcpConfigs,
  mutateMcpConfigBatch,
} from "../../agent/mcpConfig.js";
import { persistStandaloneMcpGlobalApproval } from "./standaloneMcpApprovalPolicy.js";
import {
  AskAgentCommandPolicy,
  isAskAgentCardRuleEntry,
} from "./AskAgentCommandPolicy.js";
import {
  getStructuredSecretRedactionMetadata,
  isStructuredConfigPath,
  redactStructuredSecrets,
} from "../../shared/structuredSecretRedaction.js";
import {
  getConfirmationOptions,
  isConfirmationOptions,
} from "@agentlink/protocol/question-confirmation";
import {
  clearBrowserGatewayHelperDiscovery,
  writeBrowserGatewayHelperDiscovery,
} from "../browserGatewayHelperDiscovery.js";
import { BrowserGatewayModelAuthLeaseStore } from "../browserGatewayModelAuthLeaseStore.js";
import { ProductUpdateStatusStore } from "./productUpdateStatus.js";
import {
  askAgentMediaToDisplayMedia,
  BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE,
  BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
  BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
  BrowserGatewayAskAgentSessionStore,
  type BrowserGatewayAskAgentMediaItem,
  type BrowserGatewayAskAgentPersistedSession,
  type BrowserGatewayAskAgentQueuedMessage,
  type BrowserGatewayAskAgentProjectHandoff,
} from "../browserGatewayAskAgentSessionStore.js";
import { isBrowserGatewayAskAgentSessionId } from "../browserGatewayAskAgentIdentity.js";
import { validateTaskStatusContinuation } from "@agentlink/core/interaction-tools";
import {
  isRecapOnlyFinalSummary,
  isTeaserOnlyFinalSummary,
} from "../../shared/finalSummaryHeuristics.js";
import {
  BrowserGatewayAskAgentPreferencesStore,
  type BrowserGatewayAskAgentWebPolicyCache,
} from "../browserGatewayAskAgentPreferences.js";
import { BrowserGatewayAskAgentHistoryStore } from "../browserGatewayAskAgentHistory.js";
import {
  AGENTLINK_ICON_PATH,
  AGENTLINK_ICON_SIZES,
  AGENTLINK_ICON_SVG_PATH,
  renderBrowserGatewayIndexHtml,
  renderBrowserGatewayPairingHtml,
} from "../browserGatewayPages.js";
import {
  COMPRESSION_MIN_BYTES,
  compressBuffer,
  ifNoneMatchMatches,
  isCompressibleContentType,
  negotiateContentEncoding,
  writeCompressedResponse,
} from "../httpCompression.js";
import type { UserQuestion as Question } from "@agentlink/protocol/structured-question";
import type { ChatMessage } from "@agentlink/protocol/chat-transcript";
import type {
  ApprovalRequest,
  DecisionMessage,
} from "@agentlink/protocol/approval-transport";
import {
  BrowserGatewayModelCredentialCache,
  type BrowserGatewayModelCredentialRecord,
} from "../browserGatewayModelCredentialCache.js";
import {
  BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID,
  normalizeBrowserGatewayModelCredentialProviderId,
} from "../browserGatewayModelProviderIds.js";
import {
  assertCodexImageGenerationOptionsSupported,
  assertCodexMaskCompositeSupported,
  CODEX_IMAGE_GENERATION_ACTIONS,
  CODEX_IMAGE_GENERATION_BACKGROUNDS,
  CODEX_IMAGE_GENERATION_COMPLEXITIES,
  CODEX_IMAGE_GENERATION_DEFAULT_TIMEOUT_MS,
  CODEX_IMAGE_GENERATION_INPUT_FIDELITIES,
  CODEX_IMAGE_GENERATION_MAX_COUNT,
  CODEX_IMAGE_GENERATION_MAX_REFERENCE_IMAGES,
  CODEX_IMAGE_GENERATION_OUTPUT_FORMATS,
  CODEX_IMAGE_GENERATION_QUALITIES,
  CodexImageGenerationError,
  codexGeneratedImageMetadata,
  codexImageGenerationErrorMetadata,
  codexImageGenerationRequiresPerCallApproval,
  generateCodexImages,
  normalizeCodexImageGenerationModel,
  validateCodexMaskedEdit,
  type CodexGeneratedImage,
  type CodexImageGenerationAction,
  type CodexImageGenerationBackground,
  type CodexImageGenerationComplexity,
  type CodexImageGenerationInputFidelity,
  type CodexImageGenerationModel,
  type CodexImageGenerationOptions,
  type CodexImageGenerationOutputFormat,
  type CodexImageGenerationQuality,
  type CodexImageReferenceImage,
} from "../../core/model/providers/codex/imageGeneration.js";
import { imageGenerationOptionMismatchFields } from "../../core/model/providers/codex/imageGenerationOptionMismatch.js";
import {
  toCoreModelDocumentMediaType,
  toCoreModelImageMediaType,
  type CoreModelContentBlock,
  type CoreModelMessage,
  type CoreModelToolDefinition,
  type CoreModelUsage,
} from "@agentlink/core/model-runtime";
import type { OpenAiCompatibleRuntimeProfile } from "../../core/model/providers/openaiCompatible/types.js";
import {
  PROMPT_PROFILE_POLICY_REVISION,
  isCurrentPromptProfileResolution,
  isPromptProfile,
  type PromptProfileResolution,
} from "@agentlink/protocol/prompt-profile";
import { resolvePromptProfile } from "@agentlink/core/prompt-profile";
import {
  CODEX_DEFAULT_MODEL,
  CODEX_TRANSCRIPTION_CREDENTIAL_MODEL_ID,
  getCodexModelCapabilities,
  transcribeCodexAudio,
  type CodexCredentialProvider,
  type CodexResolvedAuth,
} from "@agentlink/core/codex";
import { decodeVoiceTranscribeBody } from "../voiceInputHttp.js";
import { agentLinkTranscriptionFetch } from "../../util/httpDispatcher.js";
import {
  DEFAULT_VOICE_INPUT_PREFERENCES,
  type VoiceInputAvailabilityResponse,
  type VoiceTranscribeResponse,
} from "../../shared/voiceInputProtocol.js";
import { normalizeUserQuestionAttachments } from "@agentlink/protocol/structured-question";

import {
  effectiveCoreWebImageRetrievalMode,
  normalizeCoreWebAccessSettings,
  resolveCoreWebAccessPolicy,
  type CoreResolvedWebAccessPolicy,
  type CoreWebAccessSettings,
  type CoreWebActivity,
  type CoreWebCitation,
} from "../../core/webAccess.js";
import {
  buildNativeWebDelegationPrompt,
  CORE_NATIVE_WEB_MAX_PAUSE_TURNS,
  CORE_NATIVE_WEB_TOOL_DEFINITIONS,
  mergeNativeWebUsage,
  withoutActivityCitations,
  type CoreNativeWebToolResult,
} from "../../core/nativeWebTools.js";
import { runAgentToolLoop } from "@agentlink/core/agent-tool-loop";
import {
  createNativeToolDisclosureSnapshot,
  discoverNativeTools,
  getDeferredNativeTool,
  type NativeToolDisclosureSnapshot,
} from "../../core/tools/nativeToolDisclosure.js";
import type {
  FinalMessageMarker,
  FinalMessageStatus,
} from "@agentlink/protocol/final-status";
import { handleTodoWrite, type TodoToolInput } from "../../agent/todoTool.js";
import { discoverModels } from "@agentlink/core/model-discovery";
import { getBundledSkillDirs } from "../../agent/skillLoader.js";
import { presentImages } from "../../tools/presentImages.js";
import { resolveMarkdownImage } from "../../tools/markdownImageResolver.js";
import type { MarkdownImageResolution } from "../../shared/markdownImageSource.js";
import {
  isWebImageToolName,
  WebImageToolRuntime,
  type WebImageApprovalRequest,
  type WebImageApprovalResponse,
  type WebImageToolName,
} from "@agentlink/node-host";
import {
  handleManageMemory,
  handleRecallMemory,
} from "../../tools/autonomousMemory.js";
import type {
  ManageMemoryToolInput,
  MemoryArchiveV1,
  RecallMemoryToolInput,
  MemoryHealthSnapshot,
} from "@agentlink/protocol/autonomous-memory";
import {
  callNativeToolSchema,
  findNativeToolsSchema,
  manageMemorySchema,
} from "../../shared/toolSchemas.js";
import { MCP_TOOL_BRIDGE_TOOL_NAMES } from "../../shared/mcpToolDefinitions.js";
import {
  ASK_AGENT_FOLDER_ACCESS_TOOL,
  ASK_AGENT_FOLDER_ACCESS_TOOL_NAME,
  ASK_AGENT_GRANTED_FOLDER_TOOL_NAMES,
  ASK_AGENT_SANDBOX_PROMPT,
  ASK_AGENT_SANDBOX_TOOLS,
  AskAgentSandboxWorkspace,
  isAskAgentSandboxToolName,
  type AskAgentSandboxToolName,
  askAgentCommandFoldersPrompt,
  findNestedRepository,
  type AskAgentCommandApprovalDecision,
  type AskAgentCommandApprovalProposal,
  type AskAgentEditApprovalProposal,
  type AskAgentNetworkApprovalProposal,
} from "./askAgentSandboxWorkspace.js";
import { isProviderSafeToolName } from "../../core/tools/providerToolNames.js";
import {
  ASK_AGENT_NATIVE_DISCLOSURE_BRIDGE_TOOLS,
  ASK_AGENT_SAFE_PROJECTLESS_TOOLS,
  ASK_AGENT_SAFE_PROJECTLESS_TOOL_NAMES,
  ASK_AGENT_SEARCH_IMAGES_TOOL,
  BrowserGatewayAskAgentModelClient,
  findAskAgentMemoryAnchor,
  parseAskAgentDeferredNativeToolInput,
  type AskAgentThinkingEvent,
  type BrowserGatewayAskAgentToolCall,
} from "./askAgentModelClient.js";
import {
  BrowserGatewayAskAgentMemoryStore,
  getAskAgentMemorySourceRevision,
  hasAskAgentMemoryPastIntent,
  type BrowserGatewayAskAgentMemorySearchResult,
  type BrowserGatewayAskAgentSessionMemory,
} from "../browserGatewayAskAgentMemory.js";
import type {
  DerivedSessionChunk,
  DerivedSessionSummary,
} from "../../core/session/DerivedSessionRetrievalService.js";
import {
  ASK_AGENT_TRANSCRIPT_EXCERPT_MAX_MESSAGES,
  formatAskAgentMemoryContext,
  formatAskAgentMemoryIndexContext,
  formatAskAgentTranscriptExcerptContext,
  type AskAgentTranscriptExcerpt,
} from "./browserGatewayAskAgentMemoryContext.js";
import {
  BrowserGatewayAskAgentModelSummarizer,
  findAskAgentSummarySecretLikeContent,
  type BrowserGatewayAskAgentSummarizer,
} from "./browserGatewayAskAgentSummarizer.js";
import {
  BrowserGatewayAskAgentMemoryProposalBridge,
  type BrowserGatewayAskAgentMemoryProposalRequest,
} from "./browserGatewayAskAgentMemoryProposal.js";
import { loadAskAgentSlashCommands } from "../../agent/SlashCommandRegistry.js";
import { McpFormElicitationCoordinator } from "../../agent/McpFormElicitationCoordinator.js";
import {
  BrowserGatewayCoreOwnerRegistry,
  filterInstancesForVisibleCoreOwners,
} from "../coreOwnerRegistry.js";
import { DeviceStore } from "./deviceStore.js";
import { PairingBroker } from "./pairingBroker.js";
import { MdnsAdvertiser, listLanIpv4UrlsForPort } from "./mdnsAdvertiser.js";
import { ensureBrowserGatewayLocalCertificateAuthority } from "./localCertificateAuthority.js";
import type {
  CoreCapabilityStatusDto,
  CoreHostKind,
  CoreSessionScopeDto,
} from "@agentlink/protocol/session" with { "resolution-mode": "import" };
import {
  isCoreReasoningEffort,
  type CoreModelCatalogEntry,
  type CoreModelCatalogSnapshot,
} from "@agentlink/protocol/model-catalog";
import { projectCoreModelCatalogToChatModels } from "@agentlink/protocol/chat-catalog";
import { readBoundedBody, readJsonBody } from "../nodeHttpPrimitives.js";
import {
  SseHub,
  type SseClientRemovalReason,
  type SsePublication,
} from "../SseHub.js";
import {
  MAX_MEMORY_NUDGES_PER_SESSION,
  detectMemoryCandidates,
} from "../../shared/memoryCandidates.js";
import {
  getDevelopmentStreamingBaselineMetrics,
  type StreamingBaselineMetrics,
  utf8ByteLength,
} from "../../shared/streamingBaselineMetrics.js";
import type {
  AskAgentRouteHandler,
  BrowserRelayRouteHandler,
  InternalCoreRouteHandler,
  InternalDataPlaneRouteHandler,
  InternalDeviceRouteHandler,
  PairedBrowserRouteHandler,
  PublicHelperRouteHandler,
} from "./helperRouteFamilies.js";
import { HelperHttpRouter } from "./HelperHttpRouter.js";
import { BrowserGatewayDataPlaneRoutes } from "./dataPlaneRoutes.js";
import { BrowserGatewayCommandRoutes } from "./commandRoutes.js";
import { OwnerRelayStore } from "./OwnerRelayStore.js";
import {
  BrowserGatewayRelayRoutes,
  type BrowserRelayAuthIdentity,
} from "./relayRoutes.js";
import { BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION } from "../dataPlane/protocol.js";
import type { BrowserGatewayChatWorkspaceSummary } from "@agentlink/protocol/browser-gateway-chat-workspace-summary";
import {
  HelperLifecycleCoordinator,
  type HelperLivenessReason,
} from "./HelperLifecycleCoordinator.js";
import { BrowserGatewayAutonomousMemoryRuntime } from "./BrowserGatewayAutonomousMemoryRuntime.js";
import { BrowserGatewayDerivedSessionRuntime } from "./BrowserGatewayDerivedSessionRuntime.js";
import {
  createSharedCodexOAuthRuntime,
  type SharedCodexOAuthContext,
  type SharedCodexOAuthRuntime,
} from "./sharedCodexOAuth.js";
import {
  StandaloneAskAgentMcpRuntime,
  type StandaloneAskAgentMcpTurn,
} from "./StandaloneAskAgentMcpRuntime.js";
import { StandaloneMcpOAuthRuntime } from "./StandaloneMcpOAuthRuntime.js";
import { StandaloneMcpManagerOperations } from "./StandaloneMcpManagerOperations.js";
import { renderMcpOAuthCallbackPage } from "../../shared/mcpOAuthCallbackPage.js";

export interface PreparedAskAgentWebAccess {
  codexUseWebSocket: boolean;
  target: BrowserGatewayInstanceRecord | null;
  standaloneMcpTurn?: StandaloneAskAgentMcpTurn;
  policy: Readonly<CoreResolvedWebAccessPolicy>;
  /**
   * Codex OAuth credential lent to native web tools when the session's own
   * provider has no hosted web. Lent routes never delegate to hosted tools.
   */
  lentWebCredential?: BrowserGatewayModelCredentialRecord;
  tools: readonly CoreModelToolDefinition[];
  parallelSafeMcpToolNames: readonly string[];
  parallelSafeMcpServerNames: readonly string[];
}

const ASK_AGENT_PARALLEL_SAFE_TOOL_NAMES = new Set([
  "web_search",
  "web_fetch",
  "search_images",
  "read_file",
  "list_files",
  "search_files",
  "recall_memory",
  "find_mcp_tools",
  "list_mcp_resources",
  "read_mcp_resource",
  "list_mcp_prompts",
  "get_mcp_prompt",
]);

function freezeAskAgentValue<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      freezeAskAgentValue(nested);
    }
    Object.freeze(value);
  }
  return value;
}

export interface HelperRuntimeOptions {
  port: number;
  helperVersion: string;
  idleShutdownMs: number;
  extensionRootPath: string;
  /** Override persistent Ask Agent diagnostics log path. Defaults under `~/.agentlink/`. */
  askAgentLogPath?: string;
  /** Maximum graceful helper drain before active streams/sockets are destroyed. */
  shutdownTimeoutMs?: number;
  /** Bind to 0.0.0.0 and advertise via mDNS when true. Default false. */
  lanAccess?: boolean;
  /** mDNS hostname (without `.local`). Default "agentlink". */
  mdnsName?: string;
  /** Serve LAN browser requests over HTTPS with AgentLink's local CA. */
  secureLanAccess?: boolean;
  /** Use helper-local global/Ask-Agent MCP config instead of a VS Code bridge. */
  standaloneMcp?: boolean;
}

/** Approval ids for Ask Agent commands in folders granted for commands. */
const ASK_AGENT_COMMAND_APPROVAL_PREFIX = "ask-agent-command-";
/** Approval ids for public destinations those commands connect to. */
const ASK_AGENT_NETWORK_APPROVAL_PREFIX = "ask-agent-network-";
/** Approval ids for file changes in folders granted for commands. */
const ASK_AGENT_EDIT_APPROVAL_PREFIX = "ask-agent-edit-";
/** Approval ids for request_folder_access cards. */
const ASK_AGENT_ACCESS_APPROVAL_PREFIX = "ask-agent-access-";

/** `~` means this user's home folder, like a shell. */
function expandHomePath(value: string): string {
  const trimmed = value.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith(`~${path.sep}`)) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}
/**
 * Longest diff an edit card shows, in characters. Longer edits are refused
 * rather than approved from a partial diff.
 */
const ASK_AGENT_EDIT_DIFF_MAX_CHARS = 100_000;

/**
 * Whether an HTTP request came from this computer. In-process calls (relay
 * and data-plane commands) have no socket and never count.
 */
function isFromThisMachine(req: http.IncomingMessage): boolean {
  const socket = req.socket as http.IncomingMessage["socket"] | undefined;
  return (
    classifyBrowserGatewayClientOrigin(socket?.remoteAddress) === "loopback"
  );
}
const DEFAULT_IDLE_SHUTDOWN_MS = 60_000;
const DEFAULT_HELPER_VERSION = "dev";
const DEFAULT_MDNS_NAME = "agentlink";
const DEFAULT_ASK_AGENT_LOG_FILE = "browser-gateway-ask-agent.log";
const DEFAULT_CORE_OWNER_HEARTBEAT_TTL_MS = 45_000;
const ASK_AGENT_AUTONOMOUS_MEMORY_MANAGE_SCHEMA = z.object({
  ...manageMemorySchema,
  scope: z.literal("global").optional(),
  nudgeId: z.string().min(1).max(200).optional(),
});
const ASK_AGENT_AUTONOMOUS_MEMORY_QUERY_SCHEMA = z.object({
  query: z.string().max(1_000).optional(),
  kinds: z
    .array(
      z.enum([
        "preference",
        "project_fact",
        "gotcha",
        "decision",
        "workflow_hint",
        "correction",
      ]),
    )
    .max(6)
    .optional(),
  statuses: z
    .array(
      z.enum(["active", "superseded", "contested", "forgotten", "expired"]),
    )
    .max(5)
    .optional(),
  sources: z
    .array(
      z.enum([
        "current_user",
        "repository",
        "foreground_agent",
        "background_agent",
        "import",
      ]),
    )
    .max(5)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
const ASK_AGENT_AUTONOMOUS_MEMORY_DETAIL_SCHEMA = z.object({
  recordId: z.string().min(1).max(200),
});
const ASK_AGENT_AUTONOMOUS_MEMORY_CLEAR_SCHEMA = z.object({
  confirm: z.literal(true),
});
const PUBLIC_AUTONOMOUS_MEMORY_REASONS = new Set([
  "disabled",
  "config_invalid",
  "config_unreadable",
  "migration_pending",
  "migration_blocked",
]);

function sanitizeAutonomousMemoryHealth(
  health: MemoryHealthSnapshot,
): MemoryHealthSnapshot {
  const reason =
    health.reason && PUBLIC_AUTONOMOUS_MEMORY_REASONS.has(health.reason)
      ? health.reason
      : undefined;
  return { ...health, reason };
}

function sanitizeAutonomousMemoryResult<
  T extends { health: MemoryHealthSnapshot },
>(result: T): T {
  return { ...result, health: sanitizeAutonomousMemoryHealth(result.health) };
}

const ASK_AGENT_AUTONOMOUS_MEMORY_IMPORT_SCHEMA = z.object({
  archive: z.object({
    schema: z.literal("agentlink-memory"),
    version: z.literal(1),
    archiveId: z.string().min(1).max(200),
    exportedAt: z.string().min(1).max(100),
    scope: z.object({
      kind: z.enum(["global", "workspace"]),
      id: z.string().min(1).max(500),
    }),
    records: z.array(z.unknown()).max(10_000),
    warning: z.string().min(1).max(2_000),
  }),
});
const ASK_AGENT_LOG_FIELD_LIMIT = 32;
const ASK_AGENT_MEMORY_SUMMARY_DEBOUNCE_MS = 750;
const ASK_AGENT_MEMORY_DISCLOSURE_SOURCE_LIMIT = 5;
const ASK_AGENT_MEMORY_DISCLOSURE_SUMMARY_SOURCE_LIMIT = 3;
const ASK_AGENT_MEMORY_DISCLOSURE_TRANSCRIPT_SOURCE_LIMIT = 2;
const ASK_AGENT_MEMORY_INDEX_SESSION_LIMIT = 12;
const ASK_AGENT_MCP_APPROVAL_DETAIL_MAX_CHARS = 20_000;
const CORE_HOST_KINDS = new Set<CoreHostKind>([
  "vscode",
  "browser-gateway",
  "cli",
  "desktop",
  "server",
  "test",
]);

function logHelper(message: string): void {
  process.stderr.write(`[browser-gateway-helper] ${message}\n`);
}

function getDefaultAskAgentLogPath(): string {
  return path.join(os.homedir(), ".agentlink", DEFAULT_ASK_AGENT_LOG_FILE);
}

function parsePort(value: string | undefined): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`invalid_port:${value ?? ""}`);
  }
  return parsed;
}

function parseIdleShutdownMs(value: string | undefined): number {
  if (!value) return DEFAULT_IDLE_SHUTDOWN_MS;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1_000) {
    return DEFAULT_IDLE_SHUTDOWN_MS;
  }
  return Math.floor(parsed);
}

function parseBoolFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  );
}

function parseArgs(argv: string[]): HelperRuntimeOptions {
  const byKey = new Map<string, string>();
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const [key, ...rest] = arg.slice(2).split("=");
    if (!key) continue;
    byKey.set(key, rest.join("="));
  }

  const port = parsePort(
    byKey.get("port") ?? process.env.AGENTLINK_BROWSER_GATEWAY_PORT,
  );
  const helperVersion =
    byKey.get("helperVersion") ??
    process.env.AGENTLINK_BROWSER_GATEWAY_HELPER_VERSION ??
    DEFAULT_HELPER_VERSION;
  const idleShutdownMs = parseIdleShutdownMs(
    byKey.get("idleShutdownMs") ??
      process.env.AGENTLINK_BROWSER_GATEWAY_IDLE_SHUTDOWN_MS,
  );
  const extensionRootPath =
    byKey.get("extensionRootPath") ??
    process.env.AGENTLINK_EXTENSION_ROOT_PATH ??
    process.cwd();
  const lanAccess = parseBoolFlag(
    byKey.get("lanAccess") ?? process.env.AGENTLINK_BROWSER_GATEWAY_LAN_ACCESS,
  );
  const secureLanAccess = parseBoolFlag(
    byKey.get("secureLanAccess") ??
      process.env.AGENTLINK_BROWSER_GATEWAY_SECURE_LAN_ACCESS,
  );
  const mdnsName = (
    byKey.get("mdnsName") ??
    process.env.AGENTLINK_BROWSER_GATEWAY_MDNS_NAME ??
    DEFAULT_MDNS_NAME
  ).trim();
  const askAgentLogPath = (
    byKey.get("askAgentLogPath") ??
    process.env.AGENTLINK_BROWSER_GATEWAY_ASK_AGENT_LOG_PATH ??
    getDefaultAskAgentLogPath()
  ).trim();
  const standaloneMcp = parseBoolFlag(
    byKey.get("standaloneMcp") ??
      process.env.AGENTLINK_BROWSER_GATEWAY_STANDALONE_MCP,
  );

  return {
    port,
    helperVersion,
    idleShutdownMs,
    extensionRootPath,
    askAgentLogPath: askAgentLogPath || getDefaultAskAgentLogPath(),
    lanAccess,
    mdnsName: mdnsName || DEFAULT_MDNS_NAME,
    secureLanAccess: lanAccess && secureLanAccess,
    standaloneMcp,
  };
}

async function readFormBody(
  req: http.IncomingMessage,
): Promise<Record<string, string>> {
  const raw = (await readBoundedBody(req)).toString("utf-8");
  const params = new URLSearchParams(raw);
  const result: Record<string, string> = {};
  for (const [key, value] of params.entries()) {
    result[key] = value;
  }
  return result;
}

type InProcessAskAgentResponse = {
  readonly status: number;
  readonly payload: unknown;
};

function writeJson(
  res: http.ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders: http.OutgoingHttpHeaders = {},
): void {
  const body = JSON.stringify(payload);
  writeCompressedResponse(res, status, body, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
}

function assertSuccessfulAskAgentCommand(
  result: InProcessAskAgentResponse,
): void {
  if (result.status >= 200 && result.status < 300) return;
  const error =
    result.payload && typeof result.payload === "object"
      ? (result.payload as { error?: unknown }).error
      : undefined;
  throw new Error(
    typeof error === "string" ? error : "ask_agent_command_failed",
  );
}

// This bridge is intentionally limited to handlers that produce one terminal JSON
// response. It is not compatible with streaming handlers or header-dependent logic.
async function invokeJsonHandlerInProcess(
  payload: unknown,
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) => Promise<void>,
): Promise<InProcessAskAgentResponse> {
  const body = Buffer.from(JSON.stringify(payload));
  const request = new PassThrough() as PassThrough & http.IncomingMessage;
  request.headers = { "content-length": String(body.byteLength) };
  request.end(body);
  let status = 200;
  const chunks: Buffer[] = [];
  const response = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback();
    },
  }) as Writable & http.ServerResponse;
  response.writeHead = ((statusCode: number) => {
    status = statusCode;
    return response;
  }) as http.ServerResponse["writeHead"];
  await handler(request, response);
  const raw = Buffer.concat(chunks).toString("utf-8");
  if (!raw) throw new Error("ask_agent_command_empty_response");
  return {
    status,
    payload: JSON.parse(raw) as unknown,
  };
}

const BROWSER_SESSION_COOKIE_NAME = "agentlink_bg_session";

type BrowserGatewayInstanceListItem = Omit<
  BrowserGatewayInstanceRecord,
  "authToken" | "theme"
> & {
  status?: BrowserGatewayInstanceStatusSummary;
  chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
};

type AskAgentProjectHandoffTarget = {
  instanceId: string;
  workspaceName: string;
  workspacePath: string;
  url: string;
  status?: BrowserGatewayInstanceStatusSummary;
};

function writeHtml(
  res: http.ServerResponse,
  status: number,
  body: string,
  headers: http.OutgoingHttpHeaders = {},
): void {
  writeCompressedResponse(res, status, body, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
}

function isLoopbackAddress(addr: string | undefined): boolean {
  return classifyBrowserGatewayClientOrigin(addr) === "loopback";
}

function parseAskAgentMediaItems(
  value: unknown,
): BrowserGatewayAskAgentMediaItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return null;
      const candidate = item as {
        name?: unknown;
        mimeType?: unknown;
        base64?: unknown;
      };
      const name =
        typeof candidate.name === "string" ? candidate.name.trim() : "";
      const mimeType =
        typeof candidate.mimeType === "string" ? candidate.mimeType.trim() : "";
      const base64 =
        typeof candidate.base64 === "string" ? candidate.base64.trim() : "";
      if (!name || !mimeType || !base64) return null;
      return { name, mimeType, base64 };
    })
    .filter((item): item is BrowserGatewayAskAgentMediaItem => item !== null);
}

const ASK_AGENT_GENERIC_MODEL_ERROR =
  "I tried to call the model, but the request failed before a response was available. Please try again.";
const ASK_AGENT_AUTH_MODEL_ERROR =
  "I tried to call the model, but the cached browser-gateway credentials were rejected or expired. Open a VS Code AgentLink window to refresh them.";
const ASK_AGENT_STOPPED_MODEL_ERROR = "Response stopped.";
const ASK_AGENT_EMPTY_MODEL_ERROR =
  "The model finished without returning a response. Please try again.";

function getSanitizedModelErrorFields(
  error: unknown,
): Record<string, string | number | boolean | null> {
  if (!error || typeof error !== "object") {
    return { errorType: typeof error, errorMessage: String(error) };
  }

  const candidate = error as {
    name?: unknown;
    message?: unknown;
    status?: unknown;
    code?: unknown;
    type?: unknown;
    error?: unknown;
  };
  const fields: Record<string, string | number | boolean | null> = {
    errorType: typeof candidate.name === "string" ? candidate.name : "Error",
  };
  if (typeof candidate.message === "string") {
    fields.errorMessage = candidate.message;
  }
  if (typeof candidate.status === "number") {
    fields.errorStatus = candidate.status;
  }
  if (typeof candidate.code === "string") {
    fields.errorCode = candidate.code;
  }
  if (typeof candidate.type === "string") {
    fields.errorApiType = candidate.type;
  }

  if (candidate.error && typeof candidate.error === "object") {
    const apiError = candidate.error as {
      message?: unknown;
      code?: unknown;
      type?: unknown;
    };
    if (typeof apiError.message === "string") {
      fields.errorApiMessage = apiError.message;
    }
    if (typeof apiError.code === "string") {
      fields.errorApiCode = apiError.code;
    }
    if (typeof apiError.type === "string") {
      fields.errorApiErrorType = apiError.type;
    }
  }

  return fields;
}

function getAskAgentModelErrorText(error: unknown): string {
  const message = buildAgentErrorMessage(error).trim();
  return message || ASK_AGENT_GENERIC_MODEL_ERROR;
}

function buildAskAgentModelErrorPresentation(params: {
  error: unknown;
  authFailed: boolean;
  stopped: boolean;
}): AgentRuntimeErrorPresentation {
  if (params.stopped) {
    return {
      message: ASK_AGENT_STOPPED_MODEL_ERROR,
      retryable: false,
      code: "model_stopped",
    };
  }
  if (params.authFailed) {
    return {
      message: ASK_AGENT_AUTH_MODEL_ERROR,
      retryable: true,
      code: "model_auth_failed",
      actions: { signIn: true },
    };
  }

  const message = getAskAgentModelErrorText(params.error);
  const retryable =
    isAgentAuthErrorMessage(message) ||
    isAgentRetryableErrorMessage(message) ||
    hasAgentRetryableErrorFlag(params.error);
  const actions = getAgentErrorActions(params.error);
  const code = getAgentErrorCode(params.error) ?? "model_error";
  return {
    message,
    retryable,
    code,
    ...(actions ? { actions } : {}),
  };
}

type AuthResult =
  | { kind: "bootstrap" }
  | { kind: "device"; deviceId: string; deviceLabel: string }
  | { kind: "none" };

type AskAgentMemoryDisclosure = NonNullable<ChatMessage["memoryDisclosure"]>;

type AskAgentMemoryContextResult = {
  context: string;
  disclosure: AskAgentMemoryDisclosure;
};

type AskAgentDerivedMemoryStatus = {
  sessionSummaryCount: number;
  chunkSummaryCount: number;
  totalSummaryCount: number;
  lastUpdatedAt: number | null;
  recentSessions: Array<{
    sessionId: string;
    title: string;
    messageCount: number;
    updatedAt: number;
  }>;
};

type AskAgentToolLoopOutcome =
  | "model_success"
  | "model_empty"
  | "model_question"
  | "model_final";

type AskAgentToolLoopResult = {
  outcome: AskAgentToolLoopOutcome;
  assistantText: string;
};

type AskAgentToolExecutionResult = {
  content: string;
  modelContent?: string | CoreModelContentBlock[];
  resultImages?: Array<{
    mimeType: string;
    data: string;
    attribution?: ImageAttribution;
  }>;
  resultDocuments?: Array<{ name: string; mimeType: string; data: string }>;
  stop: boolean;
  outcome?: AskAgentToolLoopOutcome;
  toolMessage?: CoreModelMessage;
  modelResult?: string;
};

type AskAgentToolTurnContext = {
  /** Assistant text the user has been (or will be) shown for this turn. */
  getVisibleAssistantText(): string;
};

type ResolvedAskAgentToolCall = {
  providerCall: BrowserGatewayAskAgentToolCall;
  canonicalCall: BrowserGatewayAskAgentToolCall;
  resolutionError?: {
    message: string;
    status: string;
    issues?: readonly z.core.$ZodIssue[];
  };
};

function askAgentMediaFromToolResult(result: ToolResult | undefined): {
  content: string;
  modelContent: string | CoreModelContentBlock[];
  resultImages: Array<{
    mimeType: string;
    data: string;
    attribution?: ImageAttribution;
  }>;
} {
  if (!result) {
    return { content: "", modelContent: "", resultImages: [] };
  }
  const text = result.content
    .filter(
      (
        item,
      ): item is Extract<ToolResult["content"][number], { type: "text" }> =>
        item.type === "text",
    )
    .map((item) => item.text)
    .join("\n");
  const modelBlocks: CoreModelContentBlock[] = text
    ? [{ type: "text", text }]
    : [];
  const resultImages: Array<{
    mimeType: string;
    data: string;
    attribution?: ImageAttribution;
  }> = [];
  for (const item of result.content) {
    if (item.type !== "image") continue;
    const mediaType = toCoreModelImageMediaType(item.mimeType);
    if (!mediaType) continue;
    const attribution = item.attribution
      ? { attribution: item.attribution }
      : {};
    modelBlocks.push({
      type: "image",
      source: { type: "base64", media_type: mediaType, data: item.data },
      ...attribution,
    });
    resultImages.push({ mimeType: mediaType, data: item.data, ...attribution });
  }
  return {
    content: text,
    modelContent: modelBlocks.length > 0 ? modelBlocks : text,
    resultImages,
  };
}

type AskAgentSessionResponse = { readonly ok: true } & AskAgentControllerState;

type BrowserGatewayPrivateModelCatalogSnapshot = CoreModelCatalogSnapshot & {
  publishedByOwnerGenerationId: string;
  openAiCompatibleRuntimeProfiles: BrowserGatewayOpenAiCompatibleRuntimeProfiles;
  promptProfileResolutions: BrowserGatewayPromptProfileResolutions;
};

type AskAgentModelExecutionContext = {
  modelOwnerId: string;
  ownerId: string;
  ownerGenerationId: string;
  providerId: string;
  model: string;
  promptProfile: Readonly<PromptProfileResolution>;
  credential?: BrowserGatewayModelCredentialRecord;
  openAiCompatibleRuntimeProfile?: OpenAiCompatibleRuntimeProfile;
};

type AskAgentAcknowledgement = {
  readonly status: number;
  readonly payload: unknown;
};

type CachedStaticAsset = {
  readonly mtimeMs: number;
  readonly size: number;
  readonly raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
};

type InstanceStatusSnapshot = {
  status: BrowserGatewayInstanceStatusSummary;
  chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
};

type InstancesCatalogSnapshot = {
  readonly registeredInstances: BrowserGatewayInstanceRecord[];
  readonly visibleRegisteredInstances: BrowserGatewayInstanceRecord[];
  readonly visibleHealthyInstances: BrowserGatewayInstanceRecord[];
  readonly healthyInstances: BrowserGatewayInstanceRecord[];
  readonly enrichedInstances: BrowserGatewayInstanceListItem[];
  readonly dataPlaneMode: BrowserGatewayDataPlaneMode;
};

const INSTANCES_CATALOG_CACHE_TTL_MS = 1_000;

export class BrowserGatewayHelper {
  private readonly startedAt = new Date();
  private readonly staticAssetCache = new Map<string, CachedStaticAsset>();
  private readonly instancesCatalogCacheTtlMs: number;
  private instancesCatalogGeneration = 0;
  private instancesCatalogInFlight: Promise<InstancesCatalogSnapshot> | null =
    null;
  private instancesCatalogCache: {
    snapshot: InstancesCatalogSnapshot;
    cachedAt: number;
  } | null = null;
  private readonly instanceStatusInFlight = new Map<
    string,
    Promise<InstanceStatusSnapshot | undefined>
  >();
  private readonly startedAtMs = this.startedAt.getTime();
  private readonly browserBootstrapToken = randomUUID();
  private readonly clientSharedSecret = randomUUID();
  private readonly helperGenerationId = randomUUID();
  private readonly activeClientLeases = new Map<string, number>();
  private readonly coreOwnerRegistry = new BrowserGatewayCoreOwnerRegistry({
    heartbeatTtlMs: DEFAULT_CORE_OWNER_HEARTBEAT_TTL_MS,
  });
  private readonly productUpdateStatus = new ProductUpdateStatusStore();
  private readonly modelAuthLeaseStore = new BrowserGatewayModelAuthLeaseStore({
    helperGenerationId: this.helperGenerationId,
    ownerRegistry: this.coreOwnerRegistry,
  });
  private readonly modelCredentialCache =
    new BrowserGatewayModelCredentialCache();
  private readonly modelCatalogSnapshots = new Map<
    string,
    BrowserGatewayPrivateModelCatalogSnapshot
  >();
  private askAgentModelOwnerId: string | undefined;
  private latestModelCatalogOwnerId: string | undefined;
  private readonly askAgentController: AskAgentController;
  /** Helper-owned web image retrieval; never delegated to a VS Code window. */
  private readonly askAgentWebImageRuntime = new WebImageToolRuntime();
  private readonly standaloneMcpFormElicitation: McpFormElicitationCoordinator;
  private readonly askAgentOwnerAdapter: AskAgentOwnerAdapter;
  private readonly askAgentSseHub: SseHub<AskAgentControllerSnapshot>;
  private readonly streamingMetrics: StreamingBaselineMetrics;
  private readonly sharedCodexOAuth: SharedCodexOAuthRuntime | undefined;
  private readonly standaloneMcpOAuthRuntime:
    | StandaloneMcpOAuthRuntime
    | undefined;
  private readonly standaloneMcpRuntime:
    | StandaloneAskAgentMcpRuntime
    | undefined;
  private readonly standaloneMcpManagerOperations =
    new StandaloneMcpManagerOperations({
      canStart: () =>
        !this.shuttingDown &&
        !this.hasAskAgentWork() &&
        !this.askAgentController.getPendingApproval(),
      connect: (serverName, signal, reconnect) => {
        if (!this.standaloneMcpRuntime)
          throw new Error("standalone_mcp_unavailable");
        return this.standaloneMcpRuntime.connectServer(
          serverName,
          signal,
          reconnect,
        );
      },
      reauthenticate: (serverName, confirm, signal) => {
        if (!this.standaloneMcpRuntime)
          throw new Error("standalone_mcp_unavailable");
        return this.standaloneMcpRuntime.reauthenticateServer(
          serverName,
          confirm,
          signal,
        );
      },
      onSettled: () => {
        if (!this.shuttingDown) void this.drainAskAgentMessageQueue();
      },
    });
  private readonly standaloneMcpWatchedPaths = new Set<string>();
  private standaloneMcpConfigDebounce: NodeJS.Timeout | undefined;
  private standaloneMcpConfigMutationQueue: Promise<void> = Promise.resolve();
  private standaloneMcpTurnOwner:
    | { sessionId: string; turnId: string }
    | undefined;
  private standaloneMcpLegacyReauth: AbortController | undefined;

  private readonly askAgentConversationStates = new Map<
    string,
    ResponsesConversationState
  >();
  /** VS Code's instructions, rules and skills, projectless (global and built-in). */
  private readonly askAgentInstructions: NodeHostAgentInstructions;
  private readonly askAgentModelClient: Pick<
    BrowserGatewayAskAgentModelClient,
    "complete"
  > &
    Partial<
      Pick<
        BrowserGatewayAskAgentModelClient,
        | "completeWithToolCalls"
        | "executeNativeWebTool"
        | "searchImages"
        | "supportsHostedTools"
      >
    >;

  private readonly askAgentLogPath: string;
  private readonly askAgentPreferencesStore: BrowserGatewayAskAgentPreferencesStore;
  private readonly askAgentHistoryStore: BrowserGatewayAskAgentHistoryStore;
  /** Per-chat sandboxed scratch folders; null when disabled. */
  private readonly askAgentSandbox: AskAgentSandboxWorkspace | null;
  /** Rules and Approve for Me for commands in folders granted for commands. */
  private readonly askAgentCommandPolicy: AskAgentCommandPolicy;
  /** Network destination cards, shown one at a time. */
  private askAgentNetworkApprovals: Promise<unknown> = Promise.resolve();
  /**
   * Pending cards only this computer can approve (edits to agent
   * instruction or configuration files, access to existing folders), with
   * the error other clients get when they try.
   */
  private readonly askAgentThisMachineOnlyApprovals = new Map<
    string,
    { readonly error: string; readonly message: string }
  >();
  /**
   * Open command and edit cards that Approve for Me can answer when it is
   * turned on: each returns the card's approve decision, or null when the
   * card still needs the user (a Prompt rule, full terminal access).
   */
  private readonly askAgentApproveForMeRechecks = new Map<
    string,
    () => Promise<"run-once" | "accept" | null>
  >();
  /** Test compatibility seam; production uses askAgentDerivedSessionRuntime. */
  private readonly askAgentMemoryStore:
    | BrowserGatewayAskAgentMemoryStore
    | undefined;
  private readonly askAgentDerivedSessionRuntime: BrowserGatewayDerivedSessionRuntime;
  private readonly askAgentAutonomousMemoryRuntime: BrowserGatewayAutonomousMemoryRuntime;
  private readonly askAgentMemoryProposalBridge: BrowserGatewayAskAgentMemoryProposalBridge;
  private readonly askAgentSummarizer: BrowserGatewayAskAgentSummarizer;
  private readonly askAgentMemorySummaryDebounceMs: number;
  private readonly askAgentMemorySummaryTimers = new Map<
    string,
    NodeJS.Timeout
  >();
  private readonly askAgentMemorySummaryControllers = new Map<
    string,
    AbortController
  >();

  private readonly askAgentMemorySecretSkippedRevisions = new Map<
    string,
    string
  >();
  private readonly standaloneMcpPolicyApprovalsInFlight = new Set<string>();
  private readonly standaloneMcpApprovedToolsBySession = new Map<
    string,
    Set<string>
  >();
  private readonly standaloneMcpApprovedServersBySession = new Map<
    string,
    Set<string>
  >();
  private readonly standaloneMcpDeniedToolsByTurn = new WeakMap<
    StandaloneAskAgentMcpTurn,
    Set<string>
  >();
  private readonly httpRouter: HelperHttpRouter<AuthResult>;
  private readonly lifecycle: HelperLifecycleCoordinator;
  private readonly relayStore: OwnerRelayStore;
  private readonly relayRoutes: BrowserGatewayRelayRoutes;
  private readonly commandRoutes: BrowserGatewayCommandRoutes;
  private readonly dataPlaneRoutes: BrowserGatewayDataPlaneRoutes;
  private readonly deviceStore: DeviceStore;
  private readonly pairingBroker: PairingBroker;
  private mdnsAdvertiser: MdnsAdvertiser | null = null;
  private mdnsState: BrowserGatewayMdnsState = { enabled: false };
  private mdnsStartPromise: Promise<void> | null = null;
  private httpsServer: https.Server | null = null;
  private localCaCertificatePath: string | undefined;
  private readonly secureLanPort: number | undefined;
  private idleCheckTimer: NodeJS.Timeout | undefined;
  private discoveryHeartbeatTimer: NodeJS.Timeout | undefined;
  private shuttingDown = false;
  private stopPromise: Promise<void> | undefined;
  private askAgentQueueDrainPromise: Promise<void> | undefined;
  private readonly askAgentQueueDrainToken = randomUUID();
  private readonly drainingAskAgentMessageIds = new Set<string>();
  private readonly askAgentSendAcknowledgements = new Map<
    string,
    {
      readonly promise: Promise<AskAgentAcknowledgement>;
      readonly resolve: (acknowledgement: AskAgentAcknowledgement) => void;
    }
  >();
  private lastLeaseActivityAtMs = Date.now();
  private dataPlaneModeFallbackFingerprint: string | undefined;
  private releaseAskAgentTurnLiveness: (() => void) | undefined;
  private readonly bindHost: string;

  private get askAgentSessionStore(): BrowserGatewayAskAgentSessionStore {
    return this.askAgentController.sessionStore;
  }

  constructor(
    private readonly options: HelperRuntimeOptions,
    private readonly server: http.Server,
    injectables: {
      deviceStore?: DeviceStore;
      pairingBroker?: PairingBroker;
      mdnsAdvertiser?: MdnsAdvertiser;
      askAgentModelClient?: Pick<
        BrowserGatewayAskAgentModelClient,
        "complete"
      > &
        Partial<
          Pick<
            BrowserGatewayAskAgentModelClient,
            | "completeWithToolCalls"
            | "executeNativeWebTool"
            | "searchImages"
            | "supportsHostedTools"
          >
        >;
      askAgentSummarizer?: BrowserGatewayAskAgentSummarizer;
      askAgentMemoryStore?: BrowserGatewayAskAgentMemoryStore;
      askAgentDerivedSessionRuntime?: BrowserGatewayDerivedSessionRuntime;
      askAgentAutonomousMemoryRuntime?: BrowserGatewayAutonomousMemoryRuntime;
      askAgentMemorySummaryDebounceMs?: number;
      askAgentPreferencesStore?: BrowserGatewayAskAgentPreferencesStore;
      askAgentHistoryStore?: BrowserGatewayAskAgentHistoryStore;
      /** Null disables the per-chat sandbox tools. */
      askAgentSandbox?: AskAgentSandboxWorkspace | null;
      askAgentCommandPolicy?: AskAgentCommandPolicy;
      standaloneMcpRuntime?: StandaloneAskAgentMcpRuntime;
      standaloneMcpOAuthRuntime?: StandaloneMcpOAuthRuntime;
      createStandaloneMcpRuntime?: (
        options: ConstructorParameters<typeof StandaloneAskAgentMcpRuntime>[0],
      ) => StandaloneAskAgentMcpRuntime;
      createStandaloneMcpOAuthRuntime?: (
        options: ConstructorParameters<typeof StandaloneMcpOAuthRuntime>[0],
      ) => StandaloneMcpOAuthRuntime;
      streamingMetrics?: StreamingBaselineMetrics;
      /** Home folder for Ask Agent's global instructions and skills; null skips them. */
      askAgentInstructionsHomeDir?: string | null;
      beforeAskAgentSnapshotPublish?: (
        publication: AskAgentControllerPublication,
      ) => void | Promise<void>;
      instancesCatalogCacheTtlMs?: number;
    } = {},
  ) {
    this.instancesCatalogCacheTtlMs =
      injectables.instancesCatalogCacheTtlMs ?? INSTANCES_CATALOG_CACHE_TTL_MS;
    this.lifecycle = new HelperLifecycleCoordinator({
      server,
      shutdownTimeoutMs: options.shutdownTimeoutMs,
      onLivenessChanged: (reasons) => this.handleLivenessChanged(reasons),
    });
    this.relayStore = new OwnerRelayStore({
      helperGenerationId: this.helperGenerationId,
    });
    this.relayRoutes = new BrowserGatewayRelayRoutes({
      helperGenerationId: this.helperGenerationId,
      ownerRegistry: this.coreOwnerRegistry,
      store: this.relayStore,
      lifecycle: this.lifecycle,
      isAllowedHost: (host) => this.isAllowedRelayHost(host),
      onSubscriberCountChanged: (
        ownerId,
        ownerGenerationId,
        subscriberCount,
      ) => {
        if (
          ownerId === BROWSER_GATEWAY_ASK_AGENT_OWNER_ID &&
          ownerGenerationId === this.askAgentOwnerAdapter.ownerGenerationId
        ) {
          try {
            this.askAgentOwnerAdapter.setDemanded(subscriberCount > 0);
          } catch (error) {
            logHelper(`ask-agent relay demand update failed: ${String(error)}`);
          }
          return;
        }
        try {
          this.dataPlaneRoutes.publishControl({
            protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
            helperGenerationId: this.helperGenerationId,
            ownerId,
            ownerGenerationId,
            kind: "demand.changed",
            emittedAt: Date.now(),
            payload: { subscriberCount },
          });
        } catch {
          // Owner expiry can race browser stream cleanup.
        }
      },
      onCheckpointRequested: (ownerId, ownerGenerationId, latestSequence) => {
        if (
          ownerId === BROWSER_GATEWAY_ASK_AGENT_OWNER_ID &&
          ownerGenerationId === this.askAgentOwnerAdapter.ownerGenerationId
        ) {
          try {
            this.askAgentOwnerAdapter.publishRecoveryCheckpoint();
          } catch (error) {
            logHelper(
              `ask-agent relay checkpoint request failed: ${String(error)}`,
            );
          }
          return;
        }
        try {
          this.dataPlaneRoutes.publishControl({
            protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
            helperGenerationId: this.helperGenerationId,
            ownerId,
            ownerGenerationId,
            kind: "checkpoint.requested",
            emittedAt: Date.now(),
            payload: { reason: "checkpoint_required", latestSequence },
          });
        } catch {
          // Owner expiry can race relay replay/compaction.
        }
      },
      onCommand: (context, value) => this.commandRoutes.handle(context, value),
      onOperationStatus: (context, operationId) =>
        this.commandRoutes.lookupOperation(context, operationId),
      onConnectionClosed: (browserConnectionId) =>
        this.commandRoutes.closeBrowserConnection(browserConnectionId),
    });
    this.commandRoutes = new BrowserGatewayCommandRoutes({
      helperGenerationId: this.helperGenerationId,
      ownerRegistry: this.coreOwnerRegistry,
      publishCommand: (command) =>
        command.ownerId === BROWSER_GATEWAY_ASK_AGENT_OWNER_ID
          ? this.askAgentOwnerAdapter.publishCommand(command)
          : this.dataPlaneRoutes.publishCommand(command),
      cancelCommand: (command) =>
        command.ownerId === BROWSER_GATEWAY_ASK_AGENT_OWNER_ID
          ? this.askAgentOwnerAdapter.cancelCommand(command)
          : this.dataPlaneRoutes.cancelCommand(command),
      emitOperation: (
        browserConnectionId,
        ownerId,
        ownerGenerationId,
        operation,
      ) => {
        this.relayRoutes.emitOperation(
          browserConnectionId,
          ownerId,
          ownerGenerationId,
          operation,
        );
      },
    });
    this.dataPlaneRoutes = new BrowserGatewayDataPlaneRoutes({
      helperGenerationId: this.helperGenerationId,
      ownerRegistry: this.coreOwnerRegistry,
      lifecycle: this.lifecycle,
      onPublication: (batch) => {
        this.relayStore.ingestPublication(batch);
      },
      onAcknowledgement: (acknowledgement) =>
        this.commandRoutes.onAcknowledgement(acknowledgement),
      onDetail: (handle, content) => {
        this.relayStore.putDetail(handle, content);
      },
    });
    this.standaloneMcpOAuthRuntime =
      options.standaloneMcp && process.platform === "darwin"
        ? (injectables.standaloneMcpOAuthRuntime ??
          (
            injectables.createStandaloneMcpOAuthRuntime ??
            ((request) => new StandaloneMcpOAuthRuntime(request))
          )({
            port: options.port,
            confirmAuthorization: (request) =>
              this.confirmStandaloneMcpOAuthAuthorization(request),
          }))
        : undefined;
    this.standaloneMcpRuntime = options.standaloneMcp
      ? (injectables.standaloneMcpRuntime ??
        (
          injectables.createStandaloneMcpRuntime ??
          ((request) => new StandaloneAskAgentMcpRuntime(request))
        )({
          clientVersion: options.helperVersion,
          ...(this.standaloneMcpOAuthRuntime
            ? {
                resolveOAuthProvider: (request) =>
                  this.standaloneMcpOAuthRuntime!.resolveOAuthProvider(request),
                resolveConnectionOAuthProvider: (request) =>
                  this.standaloneMcpOAuthRuntime!.resolveConnectionOAuthProvider(
                    request,
                  ),
              }
            : {}),
        }))
      : undefined;
    this.streamingMetrics =
      injectables.streamingMetrics ??
      getDevelopmentStreamingBaselineMetrics("ask-agent-helper", __DEV_BUILD__);
    this.askAgentSseHub = new SseHub({
      serialize: (snapshot: AskAgentControllerSnapshot) =>
        this.serializeAskAgentSnapshot(snapshot),
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
      flushHeaders: false,
      onClientCountChanged: (clientCount) =>
        this.recordAskAgentClientCount(clientCount),
      onClientRemoved: (reason) => this.recordAskAgentClientRemoval(reason),
      onFirstDelivery: (sample) => this.recordAskAgentFirstDelivery(sample),
    });
    this.askAgentController = new AskAgentController({
      ownerRegistry: this.coreOwnerRegistry,
      ownerGenerationId: askAgentOwnerGenerationId(this.helperGenerationId),
      additionalOwnerCapabilities: [
        ...askAgentOwnerCommandCapabilities(),
        // Queued messages can be taken into the running turn at its next
        // break; the browser offers "Interject at next break" only then.
        {
          capabilityId: ASK_AGENT_QUEUE_INTERJECT_CAPABILITY,
          state: "enabled",
        },
      ],
      coalesceMs: 20,
      byteLength: utf8ByteLength,
      publish: async (publication) => {
        await injectables.beforeAskAgentSnapshotPublish?.(publication);
        this.broadcastAskAgentPublication(publication);
        this.askAgentOwnerAdapter.publishControllerPublication(publication);
      },
      serialize: (snapshot) => this.serializeAskAgentSnapshot(snapshot),
      onSnapshotBuilt: (snapshot, durationMs) =>
        this.recordAskAgentSnapshotBuild(snapshot, durationMs),
      memoryNudgeLimit: MAX_MEMORY_NUDGES_PER_SESSION,
      createMemoryNudgeId: () => `ask-agent-memory-nudge-${randomUUID()}`,
      onMemoryNudgeDetected: (nudge) => {
        this.logAskAgentEvent("ask-agent.memory.nudge.detected", {
          ok: true,
          sessionId: nudge.sessionId,
          kind: nudge.kind,
        });
      },
      onCompletedTurn: (sessionId) =>
        this.scheduleAskAgentMemorySummary(sessionId),
      onActiveTurnChanged: (active) => this.handleAskAgentTurnChanged(active),
    });
    this.standaloneMcpFormElicitation = new McpFormElicitationCoordinator({
      createId: () => `ask-agent-mcp-form-${randomUUID()}`,
      publishRequest: (sessionId, request) => {
        if (sessionId !== this.askAgentSessionStore.getActiveSessionId()) {
          this.standaloneMcpFormElicitation.cancelRequest(request.id);
          return;
        }
        this.askAgentSessionStore.setFormElicitation(request);
        void this.publishCurrentAskAgentSnapshot("form-request");
      },
      publishCleared: (sessionId, id) => {
        if (sessionId !== this.askAgentSessionStore.getActiveSessionId())
          return;
        const current = this.askAgentSessionStore.getFormElicitation();
        if (current?.id === id) {
          this.askAgentSessionStore.setFormElicitation(null);
          void this.publishCurrentAskAgentSnapshot("form-cleared");
        }
      },
    });
    this.askAgentOwnerAdapter = new AskAgentOwnerAdapter({
      helperGenerationId: this.helperGenerationId,
      ownerRegistry: this.coreOwnerRegistry,
      ingestPublication: async (batch) => {
        await this.dataPlaneRoutes.ingestPublication(batch);
      },
      putDetail: (handle, content) =>
        this.relayStore.putDetail(handle, content),
      getDetail: (params) => this.relayStore.getDetail(params),
      acknowledge: (acknowledgement) =>
        this.commandRoutes.onAcknowledgement(acknowledgement),
      onPublicationError: (error) =>
        logHelper(`ask-agent relay publication failed: ${String(error)}`),
      executor: {
        selectSession: (sessionId) =>
          this.executeAskAgentSelectSessionCommand(sessionId),
        send: (params) => this.executeAskAgentSendCommand(params),
        stopSession: (sessionId) => this.executeAskAgentStopCommand(sessionId),
        respondToApproval: (params) =>
          this.executeAskAgentApprovalCommand(params),
        respondToQuestion: (params) =>
          this.executeAskAgentQuestionCommand(params),
        loadHistory: (params) => this.loadAskAgentHistoryCommand(params),
      },
    });
    this.deviceStore = injectables.deviceStore ?? new DeviceStore();
    this.pairingBroker = injectables.pairingBroker ?? new PairingBroker();
    this.mdnsAdvertiser = injectables.mdnsAdvertiser ?? null;
    this.askAgentPreferencesStore =
      injectables.askAgentPreferencesStore ??
      new BrowserGatewayAskAgentPreferencesStore();
    this.askAgentHistoryStore =
      injectables.askAgentHistoryStore ??
      new BrowserGatewayAskAgentHistoryStore();
    this.askAgentCommandPolicy =
      injectables.askAgentCommandPolicy ?? new AskAgentCommandPolicy();
    this.askAgentSandbox =
      injectables.askAgentSandbox !== undefined
        ? injectables.askAgentSandbox
        : new AskAgentSandboxWorkspace({
            rootDirectory: path.join(
              os.homedir(),
              ".agentlink",
              "ask-agent-sandboxes",
            ),
            extensionRoot: options.extensionRootPath,
            // Linux: a host can point the sandbox at its own ripgrep, the
            // same variable the sandbox helper reads; else /usr/bin/rg.
            ...(process.env.AGENTLINK_SANDBOX_RIPGREP_PATH
              ? { ripgrepPath: process.env.AGENTLINK_SANDBOX_RIPGREP_PATH }
              : {}),
            log: (message) => logHelper(message),
          });

    this.sharedCodexOAuth =
      process.platform === "darwin" && !injectables.askAgentModelClient
        ? createSharedCodexOAuthRuntime((message) => logHelper(message))
        : undefined;
    this.askAgentInstructions = createNodeHostAgentInstructions({
      homeDir: injectables.askAgentInstructionsHomeDir,
      builtinSkillDirs: getBundledSkillDirs(),
    });
    this.askAgentModelClient =
      injectables.askAgentModelClient ??
      new BrowserGatewayAskAgentModelClient({
        sessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
        responsesWebSocketConnector:
          injectables.askAgentModelClient === undefined
            ? createResponsesWebSocketConnector()
            : undefined,
        codexCredentialProvider: this.sharedCodexOAuth?.provider,
        onCodexRequestIdentity: (diagnostics) =>
          logHelper(
            `[codex] request-identity source=browser-gateway-helper ${JSON.stringify(diagnostics)}`,
          ),
      });
    this.askAgentMemoryStore = injectables.askAgentMemoryStore;
    this.askAgentDerivedSessionRuntime =
      injectables.askAgentDerivedSessionRuntime ??
      new BrowserGatewayDerivedSessionRuntime();
    this.askAgentAutonomousMemoryRuntime =
      injectables.askAgentAutonomousMemoryRuntime ??
      new BrowserGatewayAutonomousMemoryRuntime();
    this.askAgentMemoryProposalBridge =
      new BrowserGatewayAskAgentMemoryProposalBridge();
    this.askAgentSummarizer =
      injectables.askAgentSummarizer ??
      new BrowserGatewayAskAgentModelSummarizer({
        sessionId: BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
      });
    this.askAgentMemorySummaryDebounceMs =
      injectables.askAgentMemorySummaryDebounceMs ??
      ASK_AGENT_MEMORY_SUMMARY_DEBOUNCE_MS;
    this.askAgentLogPath =
      options.askAgentLogPath ?? getDefaultAskAgentLogPath();
    this.bindHost = options.lanAccess ? "0.0.0.0" : "127.0.0.1";
    if (options.secureLanAccess && options.port >= 65_535) {
      throw new Error("secure_lan_port_requires_port_below_65535");
    }
    this.secureLanPort = options.secureLanAccess ? options.port + 1 : undefined;
    this.httpRouter = new HelperHttpRouter(options.port, {
      isInternalAuthorized: (req) => this.isInternalClientAuthorized(req),
      isOwnerPlaneLoopback: (req) =>
        classifyBrowserGatewayClientOrigin(req.socket.remoteAddress) ===
        "loopback",
      authenticate: async (req) => {
        const auth = await this.authenticateRequest(req);
        return auth.kind === "none" ? null : auth;
      },
      recordAuthenticatedActivity: (auth) => this.recordDeviceActivity(auth),
      handleAskAgent: (handler, req, res) =>
        this.handleAskAgentRoute(handler, req, res),
      handleInternalCore: (handler, req, res) =>
        this.handleInternalCoreRoute(handler, req, res),
      handleInternalDataPlane: (handler, req, res, requestUrl) =>
        this.handleInternalDataPlaneRoute(handler, req, res, requestUrl),
      handleInternalDevice: (handler, req, res, requestUrl) =>
        this.handleInternalDeviceRoute(handler, req, res, requestUrl),
      handlePairedBrowser: (handler, req, res) =>
        this.handlePairedBrowserRoute(handler, req, res),
      handleBrowserRelay: (handler, auth, req, res, requestUrl) =>
        this.handleBrowserRelayRoute(handler, auth, req, res, requestUrl),
      handlePublic: (handler, pathname, req, res, requestUrl) =>
        this.handlePublicRoute(handler, pathname, req, res, requestUrl),
      handleInstances: (requestUrl, res) =>
        this.handleInstancesRequest(requestUrl, res),
      handleProxy: (req, res, requestUrl) =>
        this.handleProxyRequest(req, res, requestUrl),
      handleShutdown: (res) => {
        writeJson(res, 202, { ok: true });
        setImmediate(() => {
          void this.stop("admin_shutdown");
        });
      },
      writeJson,
    });
    setBrowserGatewayRegistryLogger(logHelper);
    logHelper(
      `constructed pid=${process.pid} port=${options.port} bindHost=${this.bindHost} registry=${getBrowserGatewayRegistryPath()} askAgentLog=${JSON.stringify(this.askAgentLogPath)} extensionRoot=${JSON.stringify(options.extensionRootPath)}`,
    );
    this.logAskAgentEvent("helper.constructed", {
      port: options.port,
      bindHost: this.bindHost,
      helperGenerationId: this.helperGenerationId,
      lanAccess: Boolean(options.lanAccess),
    });
    this.server.timeout = 0;
    this.server.keepAliveTimeout = 0;
    this.server.headersTimeout = 0;
  }

  /** Exposed for tests — the shared secret used for `/internal/*` auth. */
  getClientSharedSecret(): string {
    return this.clientSharedSecret;
  }

  /** Exposed for lifecycle integration tests. */
  getLifecycleStateForTest(): {
    acceptedSocketCount: number;
    activeStreamCount: number;
    livenessReasons: readonly HelperLivenessReason[];
  } {
    return {
      acceptedSocketCount: this.lifecycle.acceptedSocketCount,
      activeStreamCount: this.lifecycle.activeStreamCount,
      livenessReasons: this.lifecycle.getLivenessReasons(),
    };
  }

  /** Exposed for deterministic idle-liveness integration tests. */
  isIdleShutdownEligibleForTest(nowMs: number): boolean {
    return this.shouldShutdownForIdle(nowMs);
  }

  async start(): Promise<void> {
    const [preferences, history] = await Promise.all([
      this.askAgentPreferencesStore.read(),
      this.askAgentHistoryStore.read(),
    ]);
    this.restoreState(preferences, history);
    await this.publishAskAgentCommandPolicy({ publish: false });
    const askAgentState = await this.buildAskAgentResponse();
    this.askAgentOwnerAdapter.initialize(askAgentState.snapshot);
    this.dataPlaneRoutes.ownerRegistered(
      BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
      this.askAgentOwnerAdapter.ownerGenerationId,
    );
    this.relayStore.ownerRegistered(
      BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
      this.askAgentOwnerAdapter.ownerGenerationId,
    );
    this.relayRoutes.ownerRegistered(
      BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
      this.askAgentOwnerAdapter.ownerGenerationId,
    );
    this.logAskAgentEvent("helper.starting", {
      port: this.options.port,
      bindHost: this.bindHost,
      helperGenerationId: this.helperGenerationId,
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(
        this.options.port,
        this.options.secureLanAccess ? "127.0.0.1" : this.bindHost,
      );
    });

    try {
      if (this.options.secureLanAccess) {
        await this.startSecureLanServer();
      }

      await this.writeDiscovery();
    } catch (error) {
      await this.closeStartupServers();
      throw error;
    }
    this.startStandaloneMcp();
    this.discoveryHeartbeatTimer = setInterval(() => {
      void this.writeDiscovery().catch((error) => {
        logHelper(`discovery heartbeat failed: ${String(error)}`);
      });
    }, 5_000);

    this.lastLeaseActivityAtMs = Date.now();
    this.idleCheckTimer = setInterval(() => {
      void this.maybeShutdownForIdle();
    }, 1_000);

    this.logAskAgentEvent("helper.ready", {
      port: this.options.port,
      bindHost: this.bindHost,
      helperGenerationId: this.helperGenerationId,
      lanAccess: Boolean(this.options.lanAccess),
      mdnsEnabled: Boolean(this.mdnsState.enabled),
    });

    process.stdout.write(
      JSON.stringify({
        type: "helper_ready",
        port: this.options.port,
        protocolVersion: BROWSER_GATEWAY_HELPER_PROTOCOL_VERSION,
        startedAt: this.startedAt.toISOString(),
        lanAccess: Boolean(this.options.lanAccess),
        mdns: this.mdnsState,
      }) + "\n",
    );
    if (this.options.lanAccess && !this.shuttingDown) {
      this.mdnsStartPromise = this.startMdnsAdvertiser().then(async () => {
        if (this.shuttingDown) {
          if (this.mdnsAdvertiser) {
            await this.mdnsAdvertiser.stop().catch(() => undefined);
            this.mdnsAdvertiser = null;
          }
          return;
        }
        if (this.mdnsState.enabled) {
          await this.writeDiscovery().catch((error) => {
            logHelper(`mDNS discovery update failed: ${String(error)}`);
          });
        }
      });
    }
    void this.drainAskAgentMessageQueue();
  }

  stop(reason = "shutdown"): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.shuttingDown = true;
    this.stopPromise = this.performStop(reason);
    return this.stopPromise;
  }

  private async performStop(reason: string): Promise<void> {
    if (this.idleCheckTimer) {
      clearInterval(this.idleCheckTimer);
      this.idleCheckTimer = undefined;
    }
    if (this.discoveryHeartbeatTimer) {
      clearInterval(this.discoveryHeartbeatTimer);
      this.discoveryHeartbeatTimer = undefined;
    }
    for (const timer of this.askAgentMemorySummaryTimers.values()) {
      clearTimeout(timer);
    }
    this.askAgentMemorySummaryTimers.clear();
    for (const controller of this.askAgentMemorySummaryControllers.values()) {
      controller.abort();
    }
    this.askAgentMemorySummaryControllers.clear();

    this.commandRoutes.beginDrain();
    this.dataPlaneRoutes.beginDrain();
    const result = await this.lifecycle.shutdown({
      drain: async () => {
        await this.dispose();
        await this.askAgentQueueDrainPromise;
        this.askAgentSseHub.dispose();
        this.relayRoutes.close();
        this.relayStore.close();
      },
      cleanup: async () => {
        if (this.mdnsAdvertiser) {
          try {
            await this.mdnsAdvertiser.stop();
          } catch {
            // ignore
          }
          this.mdnsAdvertiser = null;
        }
        if (this.mdnsStartPromise) {
          await this.mdnsStartPromise.catch(() => undefined);
          this.mdnsStartPromise = null;
        }
        if (this.httpsServer?.listening) {
          this.httpsServer.closeAllConnections?.();
          await new Promise<void>((resolve) =>
            this.httpsServer?.close(() => resolve()),
          );
        }
        this.httpsServer = null;
        await clearBrowserGatewayHelperDiscovery(this.helperGenerationId);
      },
    });

    this.commandRoutes.close();
    this.dataPlaneRoutes.close();
    this.logAskAgentEvent("helper.stopped", {
      reason,
      helperGenerationId: this.helperGenerationId,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      destroyedSockets: result.destroyedSockets,
      destroyedStreams: result.destroyedStreams,
      drainError:
        result.drainError === undefined ? undefined : String(result.drainError),
      cleanupError:
        result.cleanupError === undefined
          ? undefined
          : String(result.cleanupError),
    });

    process.stdout.write(
      JSON.stringify({
        type: "helper_stopped",
        reason,
        timedOut: result.timedOut,
      }) + "\n",
    );
  }

  handleRequest = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void => {
    this.httpRouter.handle(req, res);
  };

  private async handleAskAgentRoute(
    handler: AskAgentRouteHandler,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    switch (handler) {
      case "session":
        return this.handleAskAgentSessionRequest(res);
      case "sessions":
        this.handleAskAgentSessionsRequest(res);
        return;
      case "sessionNew":
        return this.handleAskAgentNewSessionRequest(req, res);
      case "sessionLoad":
        return this.handleAskAgentLoadSessionRequest(req, res);
      case "sessionDelete":
        return this.handleAskAgentDeleteSessionRequest(req, res);
      case "sessionRename":
        return this.handleAskAgentRenameSessionRequest(req, res);
      case "sessionCopyFirstPrompt":
        return this.handleAskAgentCopyFirstPromptRequest(req, res);
      case "events":
        return this.handleAskAgentEventsRequest(req, res);
      case "models":
        this.handleAskAgentModelsRequest(req, res);
        return;
      case "productUpdates":
      case "productUpdateCheck":
        this.handleAskAgentProductUpdatesRequest(
          req,
          res,
          handler === "productUpdateCheck",
        );
        return;
      case "slashCommands":
        return this.handleAskAgentSlashCommandsRequest(res);
      case "mcpConfig":
        return this.handleAskAgentMcpConfigRequest(req, res);
      case "mcpConfigServer":
        return this.handleAskAgentMcpConfigServerRequest(req, res);
      case "mcpConfigOpenRaw":
        return this.handleAskAgentMcpConfigOpenRawRequest(req, res);
      case "mcpStatus":
        return this.handleAskAgentMcpStatusRequest(req, res);
      case "mcpRefresh":
        return this.handleAskAgentMcpRefreshRequest(req, res);
      case "mcpReauthenticate":
        return this.handleAskAgentMcpReauthenticateRequest(req, res);
      case "mcpManagerOperation":
        return this.handleStandaloneMcpManagerOperation(req, res);
      case "question":
        return this.handleAskAgentQuestionResponseRequest(req, res);
      case "questionProgress":
        return this.handleAskAgentQuestionProgressRequest(req, res);
      case "formElicitation":
        return this.handleAskAgentFormElicitationRequest(req, res);
      case "memory":
        return this.handleAskAgentMemoryStatusRequest(res);
      case "memoryClear":
        return this.handleAskAgentMemoryClearRequest(req, res);
      case "autonomousMemoryHealth":
        return this.handleAskAgentAutonomousMemoryHealthRequest(res);
      case "autonomousMemoryActivity":
        return this.handleAskAgentAutonomousMemoryActivityRequest(res);
      case "autonomousMemoryQuery":
        return this.handleAskAgentAutonomousMemoryQueryRequest(req, res);
      case "autonomousMemoryDetail":
        return this.handleAskAgentAutonomousMemoryDetailRequest(req, res);
      case "autonomousMemoryManage":
        return this.handleAskAgentAutonomousMemoryManageRequest(req, res);
      case "autonomousMemoryClear":
        return this.handleAskAgentAutonomousMemoryClearRequest(req, res);
      case "autonomousMemoryExport":
        return this.handleAskAgentAutonomousMemoryExportRequest(res);
      case "autonomousMemoryImport":
        return this.handleAskAgentAutonomousMemoryImportRequest(req, res);
      case "log":
        return this.handleAskAgentUiLogRequest(req, res);
      case "model":
        return this.handleAskAgentModelRequest(req, res);
      case "memoryProposal":
        return this.handleAskAgentMemoryProposalRequest(req, res);
      case "memoryNudgeDismiss":
        return this.handleAskAgentMemoryCandidateNudgeDismissRequest(req, res);
      case "memoryApproval":
        return this.handleAskAgentMemoryApprovalRequest(req, res);
      case "approval":
        return this.handleAskAgentApprovalRequest(req, res);
      case "readGrants":
        return this.handleAskAgentReadGrantsRequest(res);
      case "readGrantAdd":
        return this.handleAskAgentReadGrantAddRequest(req, res);
      case "readGrantRevoke":
        return this.handleAskAgentReadGrantRevokeRequest(req, res);
      case "readGrantEdits":
        return this.handleAskAgentReadGrantEditsRequest(req, res);
      case "scratchFolderOpen":
        return this.handleAskAgentScratchFolderOpenRequest(req, res);
      case "commandPolicy":
        return this.handleAskAgentCommandPolicyRequest(req, res);
      case "commandRuleRemove":
        return this.handleAskAgentCommandRuleRemoveRequest(req, res);
      case "projectHandoffTargets":
        return this.handleAskAgentProjectHandoffTargetsRequest(res);
      case "projectHandoffPropose":
        return this.handleAskAgentProjectHandoffProposeRequest(req, res);
      case "projectHandoffCancel":
        return this.handleAskAgentProjectHandoffCancelRequest(req, res);
      case "projectHandoffApprove":
        return this.handleAskAgentProjectHandoffApproveRequest(req, res);
      case "thinking":
        return this.handleAskAgentThinkingRequest(req, res);
      case "voiceInput":
        return this.handleAskAgentVoiceInputRequest(res);
      case "transcribe":
        return this.handleAskAgentTranscribeRequest(req, res);
      case "send":
        return this.handleAskAgentSendRequest(req, res);
      case "retry":
        return this.handleAskAgentRetryRequest(req, res);
      case "markdownImage":
        return this.handleAskAgentMarkdownImageRequest(req, res);
      case "stop":
        return this.handleAskAgentStopRequest(res);
      case "queue":
        return this.handleAskAgentQueueRequest(req, res);
    }
  }

  private async handlePublicRoute(
    handler: PublicHelperRouteHandler,
    pathname: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestUrl: URL,
  ): Promise<void> {
    switch (handler) {
      case "health": {
        const dataPlaneMode = await this.resolveEffectiveDataPlaneMode();
        const payload: BrowserGatewayHelperHealthResponse = {
          status: "ok",
          protocolVersion: BROWSER_GATEWAY_HELPER_PROTOCOL_VERSION,
          helperVersion: this.options.helperVersion,
          startedAt: this.startedAt.toISOString(),
          now: new Date().toISOString(),
          uptimeMs: Date.now() - this.startedAtMs,
          activeClientLeases: this.getActiveLeaseCount(),
          activeLivenessReasons: this.lifecycle.getLivenessReasons(),
          promptProfilePolicyRevisions: [
            "prompt-profile-policy-v1",
            PROMPT_PROFILE_POLICY_REVISION,
          ],
          helperGenerationId: this.helperGenerationId,
          dataPlaneMode,
          dataPlaneFeatures: [...BROWSER_GATEWAY_DATA_PLANE_FEATURES],
          coreOwners: this.coreOwnerRegistry.list(Date.now()).length,
        };
        writeJson(res, 200, payload);
        return;
      }
      case "root":
        return this.handleRootRequest(req, requestUrl, res);
      case "browserGatewayJs":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/browser-gateway.js",
          "text/javascript; charset=utf-8",
          res,
        );
      case "browserGatewayCss":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/browser-gateway.css",
          "text/css; charset=utf-8",
          res,
        );
      case "browserGatewayMonacoJs":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/browser-gateway-monaco.js",
          "text/javascript; charset=utf-8",
          res,
        );
      case "browserGatewayMonacoCss":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/browser-gateway-monaco.css",
          "text/css; charset=utf-8",
          res,
        );
      case "browserGatewayNotificationsWorker":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/browser-gateway-notifications.js",
          "text/javascript; charset=utf-8",
          res,
          "no-cache",
        );
      case "browserGatewayChunk":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          `dist${pathname}`,
          "text/javascript; charset=utf-8",
          res,
          "public, max-age=31536000, immutable",
        );
      case "monacoWorker":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          `dist/${pathname.slice(1)}`,
          "text/javascript; charset=utf-8",
          res,
        );
      case "monacoWorkerMap":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          `dist/${pathname.slice(1)}`,
          "application/json; charset=utf-8",
          res,
        );
      case "codiconCss":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/codicon.css",
          "text/css; charset=utf-8",
          res,
        );
      case "codiconFont":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "dist/codicon.ttf",
          "font/ttf",
          res,
        );
      case "appIcon":
        return this.handleAppIconRequest(req, requestUrl, res);
      case "appIconSvg":
        return this.handleStaticAssetRequest(
          req,
          requestUrl,
          "media/agentlink-terminal.svg",
          "image/svg+xml; charset=utf-8",
          res,
        );
      case "webManifest":
        this.handleWebManifestRequest(res);
        return;
      case "mcpOAuthCallback": {
        if (
          classifyBrowserGatewayClientOrigin(req.socket.remoteAddress) !==
            "loopback" ||
          !this.standaloneMcpOAuthRuntime
        ) {
          writeJson(res, 404, { error: "not_found" });
          return;
        }
        const result = this.standaloneMcpOAuthRuntime.handleCallback(
          pathname,
          requestUrl,
        );
        const failed = !result.ok || Boolean(result.oauthError);
        writeHtml(
          res,
          failed ? 400 : 200,
          renderMcpOAuthCallbackPage({
            serverName: result.serverName ?? "the MCP server",
            oauthError: failed ? "authorization_failed" : undefined,
            returnTarget: "desktop",
            pendingSetup: true,
          }),
          {
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
          },
        );
        return;
      }
    }
  }

  private async handleBrowserRelayRoute(
    handler: BrowserRelayRouteHandler,
    auth: AuthResult,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestUrl: URL,
  ): Promise<void> {
    if (auth.kind === "none") {
      writeJson(res, 401, { error: "unauthorized" });
      return;
    }
    const identity: BrowserRelayAuthIdentity =
      auth.kind === "device"
        ? { sessionKey: `device:${auth.deviceId}`, deviceId: auth.deviceId }
        : { sessionKey: "bootstrap" };
    await this.relayRoutes.handle(handler, identity, req, res, requestUrl);
  }

  private async handlePairedBrowserRoute(
    handler: PairedBrowserRouteHandler,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    switch (handler) {
      case "pairGet":
        return this.handlePairingPageGet(res, null);
      case "pairPost":
        return this.handlePairingPagePost(req, res);
    }
  }

  private async handleInternalDeviceRoute(
    handler: InternalDeviceRouteHandler,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestUrl: URL,
  ): Promise<void> {
    switch (handler) {
      case "pairingCreate":
        return this.handlePairingCreate(req, res);
      case "pairingCancel":
        return this.handlePairingCancel(req, res);
      case "pairingStatus":
        return this.handlePairingStatus(requestUrl, res);
      case "devices":
        return this.handleDevicesList(res);
      case "deviceRevoke":
        return this.handleDevicesRevoke(req, res);
    }
  }

  private async handleInternalDataPlaneRoute(
    handler: InternalDataPlaneRouteHandler,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestUrl: URL,
  ): Promise<void> {
    await this.dataPlaneRoutes.handle(handler, req, res, requestUrl);
  }

  private async handleInternalCoreRoute(
    handler: InternalCoreRouteHandler,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    switch (handler) {
      case "desktopMcpManagerCancel":
        return this.handleStandaloneMcpManagerCancel(req, res);
      case "clientLease":
        return this.handleLeaseRequest(req, res);
      case "clientRelease":
        return this.handleReleaseRequest(req, res);
      case "coreOwnerRegister":
        return this.handleCoreOwnerRegisterRequest(req, res);
      case "coreOwnerHeartbeat":
        return this.handleCoreOwnerHeartbeatRequest(req, res);
      case "coreOwners":
        this.handleCoreOwnersListRequest(res);
        return;
      case "modelCatalog":
        return this.handleModelCatalogPublishRequest(req, res);
      case "modelCredentialGrant":
        return this.handleModelCredentialGrantRequest(req, res);
      case "modelCredentialClear":
        return this.handleModelCredentialClearRequest(req, res);
      case "modelAuthLease":
        return this.handleModelAuthLeaseRequest(req, res);
      case "modelAuthLeaseValidate":
        return this.handleModelAuthLeaseValidateRequest(req, res);
      case "modelAuthLeaseRevoke":
        return this.handleModelAuthLeaseRevokeRequest(req, res);
    }
  }

  private async handleRootRequest(
    req: http.IncomingMessage,
    requestUrl: URL,
    res: http.ServerResponse,
  ): Promise<void> {
    const loopback = isLoopbackAddress(req.socket.remoteAddress);
    const auth = await this.authenticateRequest(req);

    // Loopback: trusted, auto-issue bootstrap cookie (unchanged behavior).
    if (loopback) {
      const instances = await listHealthyBrowserGatewayInstances();
      const requestedInstanceId = requestUrl.searchParams
        .get("instanceId")
        ?.trim();
      const selectedInstance = this.selectInstance(
        instances,
        requestedInstanceId,
      );
      writeHtml(
        res,
        200,
        this.renderIndexHtml(
          selectedInstance?.instanceId ?? "",
          selectedInstance?.workspaceName ?? "No Workspace",
          await this.resolveInitialTheme(selectedInstance),
          await this.resolveEffectiveDataPlaneMode(),
          requestUrl.searchParams.get("surface") === "desktop",
        ),
        { "Set-Cookie": this.buildBootstrapCookie(req) },
      );
      return;
    }

    // LAN: require prior pairing. If not authed, show the pairing page.
    if (auth.kind === "none") {
      await this.handlePairingPageGet(res, null);
      return;
    }

    const instances = await listHealthyBrowserGatewayInstances();
    const requestedInstanceId = requestUrl.searchParams
      .get("instanceId")
      ?.trim();
    const selectedInstance = this.selectInstance(
      instances,
      requestedInstanceId,
    );
    writeHtml(
      res,
      200,
      this.renderIndexHtml(
        selectedInstance?.instanceId ?? "",
        selectedInstance?.workspaceName ?? "No Workspace",
        await this.resolveInitialTheme(selectedInstance),
        await this.resolveEffectiveDataPlaneMode(),
        requestUrl.searchParams.get("surface") === "desktop",
      ),
    );
    void this.recordDeviceActivity(auth);
  }

  private invalidateInstancesCatalogCache(): void {
    this.instancesCatalogGeneration += 1;
    this.instancesCatalogCache = null;
    this.instancesCatalogInFlight = null;
  }

  private async loadInstancesCatalog(): Promise<InstancesCatalogSnapshot> {
    const { registered: registeredInstances, healthy: healthyInstances } =
      await listCheckedBrowserGatewayInstances();
    const coreOwners = this.coreOwnerRegistry.list(Date.now());
    const visibleRegisteredInstances = filterInstancesForVisibleCoreOwners(
      registeredInstances,
      coreOwners,
    );
    const visibleInstanceIds = new Set(
      visibleRegisteredInstances.map((instance) => instance.instanceId),
    );
    const visibleHealthyInstances = healthyInstances.filter((instance) =>
      visibleInstanceIds.has(instance.instanceId),
    );
    const enrichedInstances = await this.buildInstanceListItems(
      visibleRegisteredInstances,
    );
    const dataPlaneMode = this.resolveEffectiveDataPlaneModeFromInstances(
      visibleRegisteredInstances,
    );
    return {
      registeredInstances,
      visibleRegisteredInstances,
      visibleHealthyInstances,
      healthyInstances,
      enrichedInstances,
      dataPlaneMode,
    };
  }

  private async getInstancesCatalog(): Promise<InstancesCatalogSnapshot> {
    if (
      this.instancesCatalogCache &&
      this.instancesCatalogCacheTtlMs > 0 &&
      Date.now() - this.instancesCatalogCache.cachedAt <
        this.instancesCatalogCacheTtlMs
    ) {
      return this.instancesCatalogCache.snapshot;
    }
    if (this.instancesCatalogInFlight) {
      return await this.instancesCatalogInFlight;
    }
    const generation = this.instancesCatalogGeneration;
    const inFlight = this.loadInstancesCatalog()
      .then((snapshot) => {
        if (
          this.instancesCatalogGeneration === generation &&
          this.instancesCatalogCacheTtlMs > 0
        ) {
          this.instancesCatalogCache = {
            snapshot,
            cachedAt: Date.now(),
          };
        }
        return snapshot;
      })
      .finally(() => {
        if (this.instancesCatalogInFlight === inFlight) {
          this.instancesCatalogInFlight = null;
        }
      });
    this.instancesCatalogInFlight = inFlight;
    return await inFlight;
  }

  private async handleInstancesRequest(
    requestUrl: URL,
    res: http.ServerResponse,
  ): Promise<void> {
    const {
      registeredInstances,
      visibleRegisteredInstances,
      visibleHealthyInstances,
      healthyInstances,
      enrichedInstances,
      dataPlaneMode,
    } = await this.getInstancesCatalog();
    const requestedInstanceId = requestUrl.searchParams
      .get("instanceId")
      ?.trim();
    const selectedInstance = this.selectInstance(
      visibleHealthyInstances,
      requestedInstanceId,
    );
    logHelper(
      `/api/instances requestedInstanceId=${requestedInstanceId || "none"} selected=${selectedInstance?.instanceId ?? "none"} registered=${registeredInstances.length} visible=${visibleRegisteredInstances.length} healthy=${healthyInstances.length} registeredIds=${registeredInstances.map((instance) => instance.instanceId).join(",") || "none"}`,
    );

    this.writeInstancesJson(
      res,
      selectedInstance?.instanceId ?? "",
      enrichedInstances,
      200,
      undefined,
      dataPlaneMode,
    );
  }

  private async executeAskAgentSelectSessionCommand(
    sessionId: string,
  ): Promise<void> {
    if (
      !this.askAgentSessionStore.loadSession(sessionId, {
        streaming: this.askAgentTurnRunsInSession(sessionId),
      })
    ) {
      throw new Error("ask_agent_session_not_found");
    }
    await this.persistAskAgentHistory();
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
  }

  private async executeAskAgentSendCommand(params: {
    operationId: string;
    sessionId: string;
    text: string;
    details: readonly AskAgentOwnerResolvedDetail[];
    signal: AbortSignal;
  }): Promise<void> {
    if (params.signal.aborted) throw new Error("ask_agent_command_cancelled");
    const cancel = (): void => {
      void this.cancelActiveTurn();
    };
    params.signal.addEventListener("abort", cancel, { once: true });
    const images: BrowserGatewayAskAgentMediaItem[] = [];
    const documents: BrowserGatewayAskAgentMediaItem[] = [];
    for (const detail of params.details) {
      const mimeType = detail.handle.mediaType?.trim();
      if (!mimeType) throw new Error("ask_agent_media_type_required");
      const media = {
        name: detail.handle.handleId,
        mimeType,
        base64: Buffer.from(detail.content).toString("base64"),
      };
      if (mimeType.startsWith("image/")) images.push(media);
      else documents.push(media);
    }
    try {
      const result = await invokeJsonHandlerInProcess(
        {
          id: params.operationId,
          sessionId: params.sessionId,
          text: params.text,
          images,
          documents,
        },
        (req, res) => this.handleAskAgentSendRequest(req, res),
      );
      assertSuccessfulAskAgentCommand(result);
    } finally {
      params.signal.removeEventListener("abort", cancel);
    }
  }

  private async executeAskAgentStopCommand(sessionId: string): Promise<void> {
    if (this.askAgentSessionStore.getActiveSessionId() !== sessionId) {
      throw new Error("ask_agent_session_not_found");
    }
    await this.cancelActiveTurn();
  }

  private async executeAskAgentApprovalCommand(params: {
    requestId: string;
    decision: "approve" | "reject";
  }): Promise<void> {
    const pending = this.askAgentController.getPendingApproval();
    const current = pending?.id === params.requestId ? pending : undefined;
    if (
      params.decision === "approve" &&
      current?.commandSandbox?.unsandboxed === true
    ) {
      throw new Error("unsandboxed_command_requires_this_machine");
    }
    const thisMachineOnly = current
      ? this.askAgentThisMachineOnlyApprovals.get(current.id)
      : undefined;
    if (params.decision === "approve" && thisMachineOnly) {
      throw new Error(thisMachineOnly.error);
    }
    // Ask Agent's own cards read their usual decision names; approving
    // from here never saves a rule.
    const approve =
      current?.kind === "network" &&
      current.id.startsWith(ASK_AGENT_NETWORK_APPROVAL_PREFIX)
        ? "allow-once"
        : current?.kind === "command" &&
            current.id.startsWith(ASK_AGENT_COMMAND_APPROVAL_PREFIX)
          ? "run-once"
          : "accept";
    const request = this.askAgentController.submitApproval({
      type: "decision",
      id: params.requestId,
      decision: params.decision === "approve" ? approve : "reject",
    });
    if (!request) throw new Error("approval_not_found");
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
    this.logAskAgentEvent("ask-agent.approval", {
      ok: true,
      approvalId: params.requestId,
      kind: request.kind,
      decision: params.decision,
    });
  }

  private async executeAskAgentQuestionCommand(params: {
    requestId: string;
    response: unknown;
    signal: AbortSignal;
  }): Promise<void> {
    if (params.signal.aborted) throw new Error("ask_agent_command_cancelled");
    if (!params.response || typeof params.response !== "object") {
      throw new Error("ask_agent_question_detail_invalid");
    }
    const cancel = (): void => {
      void this.cancelActiveTurn();
    };
    params.signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await invokeJsonHandlerInProcess(
        {
          ...(params.response as Record<string, unknown>),
          id: params.requestId,
        },
        (req, res) => this.handleAskAgentQuestionResponseRequest(req, res),
      );
      assertSuccessfulAskAgentCommand(result);
    } finally {
      params.signal.removeEventListener("abort", cancel);
    }
  }

  private loadAskAgentHistoryCommand(params: {
    cursor: string;
    count: number;
  }): {
    messages: ChatMessage[];
    earlierCursor: string | null;
    hasEarlier: boolean;
  } {
    const activeSessionId = this.askAgentSessionStore.getActiveSessionId();
    const prefix = `${activeSessionId}:`;
    if (!params.cursor.startsWith(prefix)) {
      throw new Error("ask_agent_history_cursor_invalid");
    }
    const end = Number(params.cursor.slice(prefix.length));
    const messages = this.askAgentSessionStore.getProjectedMessages();
    if (!Number.isSafeInteger(end) || end < 0 || end > messages.length) {
      throw new Error("ask_agent_history_cursor_invalid");
    }
    const start = Math.max(0, end - params.count);
    return {
      messages: messages.slice(start, end),
      earlierCursor: start > 0 ? `${activeSessionId}:${start}` : null,
      hasEarlier: start > 0,
    };
  }

  private async handleAskAgentSessionRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    writeJson(res, 200, await this.buildAskAgentResponse());
  }

  private handleAskAgentSessionsRequest(res: http.ServerResponse): void {
    writeJson(res, 200, { sessions: this.askAgentSessionStore.listSessions() });
  }

  /**
   * Resolves a Markdown image in the active Ask Agent transcript. Runs in the
   * helper with its own web image runtime; never delegated to VS Code.
   */
  private async handleAskAgentMarkdownImageRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const body = (await readJsonBody(req).catch(() => null)) as {
      src?: unknown;
      sessionId?: unknown;
      userConfirmed?: unknown;
    } | null;
    if (typeof body?.src !== "string" || body.src.length > 8192) {
      writeJson(res, 400, { error: "invalid_request" });
      return;
    }
    const sessionId = this.askAgentSessionStore.getActiveSessionId();
    if (typeof body.sessionId === "string" && body.sessionId !== sessionId) {
      writeJson(res, 200, {
        status: "unavailable",
        message: "This chat is no longer active.",
      } satisfies MarkdownImageResolution);
      return;
    }
    const preferences = await this.askAgentPreferencesStore.read();
    const settings = normalizeCoreWebAccessSettings(
      preferences.webPolicy?.settings,
    );
    const result = await resolveMarkdownImage(
      { src: body.src, userConfirmed: body.userConfirmed === true },
      {
        sessionId,
        getSessionImages: () => this.askAgentSessionStore.getSessionImages(),
        getMessages: () =>
          this.askAgentSessionStore.getModelTranscriptMessages(),
        web: {
          runtime: this.askAgentWebImageRuntime,
          policy: {
            mode: effectiveCoreWebImageRetrievalMode(settings),
            allowedDomains: settings.allowedDomains,
            blockedDomains: settings.blockedDomains,
          },
        },
      },
    );
    writeJson(res, 200, result);
  }

  private async handleAskAgentNewSessionRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let requestedSessionId = "";
    try {
      const body = (await readJsonBody(req)) as { sessionId?: unknown } | null;
      requestedSessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
    } catch {
      // A missing/invalid body keeps the server-generated session id.
    }
    if (
      requestedSessionId &&
      !isBrowserGatewayAskAgentSessionId(requestedSessionId)
    ) {
      this.logAskAgentEvent("ask-agent.session.new", {
        sessionId: requestedSessionId,
        ok: false,
        error: "ask_agent_session_id_invalid",
      });
      writeJson(res, 400, { error: "ask_agent_session_id_invalid" });
      return;
    }
    const previousSessionId = this.askAgentSessionStore.getActiveSessionId();
    this.askAgentSessionStore.createSession(
      Date.now(),
      undefined,
      requestedSessionId || undefined,
    );
    if (this.askAgentSessionStore.getActiveSessionId() !== previousSessionId) {
      this.standaloneMcpFormElicitation.cancelSession(previousSessionId);
    }
    await this.persistAskAgentHistory();
    const response = await this.buildAskAgentResponse();
    this.logAskAgentEvent("ask-agent.session.new", {
      sessionId: requestedSessionId || "none",
      activeSessionId: this.askAgentSessionStore.getActiveSessionId(),
      ok: true,
    });
    await this.publishAskAgentSnapshot(response.snapshot);
    writeJson(res, 200, { ok: true, snapshot: response.snapshot });
  }

  private async handleAskAgentLoadSessionRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { sessionId?: unknown } | null;
      const sessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      const previousSessionId = this.askAgentSessionStore.getActiveSessionId();
      if (
        !sessionId ||
        !this.askAgentSessionStore.loadSession(sessionId, {
          streaming: this.askAgentTurnRunsInSession(sessionId),
        })
      ) {
        this.logAskAgentEvent("ask-agent.session.load", {
          sessionId: sessionId || "none",
          ok: false,
          error: "ask_agent_session_not_found",
        });
        writeJson(res, 404, { error: "ask_agent_session_not_found" });
        return;
      }
      if (sessionId !== previousSessionId) {
        this.standaloneMcpFormElicitation.cancelSession(previousSessionId);
      }
      await this.persistAskAgentHistory();
      const response = await this.buildAskAgentResponse();
      this.logAskAgentEvent("ask-agent.session.load", { sessionId, ok: true });
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentDeleteSessionRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { sessionId?: unknown } | null;
      const sessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (
        !sessionId ||
        !this.askAgentSessionStore
          .getHistorySnapshot()
          .sessions.some((session) => session.id === sessionId)
      ) {
        writeJson(res, 404, {
          ok: false,
          error: "ask_agent_session_not_found",
          message: "Ask Agent session not found.",
        });
        return;
      }
      this.cancelAskAgentMemorySummary(sessionId);
      await this.deleteAskAgentDerivedSession(sessionId);
      this.standaloneMcpApprovedToolsBySession.delete(sessionId);
      this.standaloneMcpApprovedServersBySession.delete(sessionId);
      this.standaloneMcpFormElicitation.cancelSession(sessionId);
      this.disposeAskAgentConversationState(sessionId);
      if (!this.askAgentSessionStore.deleteSession(sessionId)) {
        throw new Error("ask_agent_session_delete_race");
      }
      this.askAgentCommandPolicy.clearSession(sessionId);
      await this.askAgentSandbox
        ?.deleteChat(sessionId)
        .catch((error: unknown) =>
          logHelper(`ask-agent sandbox delete failed: ${String(error)}`),
        );
      await this.standaloneMcpRuntime?.retireSession?.(sessionId);
      await this.persistAskAgentHistory();
      this.askAgentController.clearMemoryCandidateNudgeForSession(sessionId);
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentRenameSessionRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        sessionId?: unknown;
        title?: unknown;
      } | null;
      const sessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      const title = typeof body?.title === "string" ? body.title.trim() : "";
      if (
        !sessionId ||
        !title ||
        !this.askAgentSessionStore.renameSession(sessionId, title)
      ) {
        writeJson(res, 400, {
          ok: false,
          error: "invalid_request",
          message: "Unable to rename Ask Agent session.",
        });
        return;
      }
      await this.persistAskAgentHistory();
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentQuestionResponseRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let activeTurn: AskAgentControllerTurn | null = null;
    try {
      const body = (await readJsonBody(req)) as {
        id?: unknown;
        answers?: unknown;
        notes?: unknown;
        attachments?: unknown;
      } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      const answers =
        body?.answers &&
        typeof body.answers === "object" &&
        !Array.isArray(body.answers)
          ? (body.answers as Record<
              string,
              string | string[] | number | boolean | undefined
            >)
          : {};
      const notes: Record<string, string> = {};
      if (
        body?.notes &&
        typeof body.notes === "object" &&
        !Array.isArray(body.notes)
      ) {
        for (const [key, value] of Object.entries(body.notes)) {
          notes[key] = typeof value === "string" ? value : String(value ?? "");
        }
      }
      const attachments = normalizeUserQuestionAttachments(body?.attachments);
      const now = Date.now();
      const theme = await this.resolveInitialTheme(null);
      const modelContext = await this.resolveAskAgentModelExecutionContext(now);
      if (!modelContext) {
        this.logAskAgentEvent("ask-agent.question.response", {
          id,
          ok: false,
          error: "credential_missing",
        });
        writeJson(res, 409, { error: "credential_missing" });
        return;
      }
      if (this.hasAskAgentWork()) {
        this.logAskAgentEvent("ask-agent.question.response", {
          id,
          ok: false,
          error: "ask_agent_turn_in_progress",
        });
        writeJson(res, 409, { error: "ask_agent_turn_in_progress" });
        return;
      }

      const answerResult = id
        ? this.askAgentSessionStore.answerQuestion(
            id,
            answers,
            notes,
            attachments,
          )
        : null;
      if (!answerResult) {
        writeJson(res, 404, {
          ok: false,
          error: "ask_agent_question_not_found",
        });
        return;
      }

      const responseContent = JSON.stringify({
        ok: true,
        responses: answerResult.responses,
      });
      const modelMedia: CoreModelContentBlock[] = [];
      for (const attachment of answerResult.media) {
        if (!attachment.base64 || !attachment.mimeType) continue;
        if (attachment.kind === "image") {
          const mediaType = toCoreModelImageMediaType(attachment.mimeType);
          if (!mediaType) continue;
          modelMedia.push({
            type: "image",
            source: {
              type: "base64",
              media_type: mediaType,
              data: attachment.base64,
            },
          });
        } else if (attachment.kind === "document") {
          const mediaType = toCoreModelDocumentMediaType(attachment.mimeType);
          if (!mediaType) continue;
          modelMedia.push({
            type: "document",
            title: attachment.name,
            source: {
              type: "base64",
              media_type: mediaType,
              data: attachment.base64,
            },
          });
        }
      }
      const resultImages = answerResult.media.flatMap((attachment) =>
        attachment.kind === "image" && attachment.base64 && attachment.mimeType
          ? [{ mimeType: attachment.mimeType, data: attachment.base64 }]
          : [],
      );
      const resultDocuments = answerResult.media.flatMap((attachment) =>
        attachment.kind === "document" &&
        attachment.base64 &&
        attachment.mimeType
          ? [
              {
                name: attachment.name,
                mimeType: attachment.mimeType,
                data: attachment.base64,
              },
            ]
          : [],
      );
      this.askAgentController.completeAssistantToolCall({
        messageId: answerResult.messageId,
        toolCallId: answerResult.toolCallId,
        toolName: "ask_user",
        input: {},
        result: responseContent,
        ...(resultImages.length > 0 ? { resultImages } : {}),
        ...(resultDocuments.length > 0 ? { resultDocuments } : {}),
        durationMs: 0,
      });
      const answerToolMessage = this.buildAskAgentToolResultMessage(
        { id: answerResult.toolCallId, name: "ask_user", input: {} },
        responseContent,
        false,
        modelMedia.length > 0
          ? [{ type: "text", text: responseContent }, ...modelMedia]
          : responseContent,
      );
      this.logAskAgentEvent("ask-agent.question.response", {
        id,
        ok: true,
        phase: "received",
      });

      let response: ReturnType<typeof this.buildAskAgentSnapshotResponse>;
      let sendOutcome = "model_success";
      activeTurn = this.beginAskAgentTurn(answerResult.messageId);
      if (!activeTurn) throw new Error("ask_agent_turn_in_progress");
      // The turn continues in the same reply, so mark it streaming again; only
      // starting a new reply would otherwise turn the working state on.
      this.askAgentSessionStore.resumeAssistantMessage(
        answerResult.messageId,
        now,
      );
      // Publish the answered card and resumed streaming state before the model
      // turn starts, as send and retry do; otherwise the browser keeps the
      // stale question until the first model delta or the turn finishes.
      const streamSnapshot = this.askAgentController.projectState({
        now,
        theme,
        modelCredentialStatus: this.getAskAgentModelCredentialStatus(
          now,
          modelContext.ownerId,
        ),
        approval: this.askAgentController.getPendingApproval(),
        memoryCandidateNudge: this.askAgentController.getMemoryCandidateNudge(),
      });
      await this.publishAskAgentSnapshot(streamSnapshot.snapshot);
      try {
        const transcriptMessages =
          this.askAgentSessionStore.getTranscriptMessages();
        const turnResult = await this.runAskAgentModelTurn({
          modelContext,
          assistantMessageId: answerResult.messageId,
          transcriptMessages,
          initialToolMessages: [answerToolMessage],
          theme,
          signal: activeTurn.signal,
          turn: activeTurn,
        });
        sendOutcome = turnResult.outcome;
      } catch (err) {
        const authFailed =
          err instanceof Error &&
          err.message === "browser_gateway_ask_agent_model_auth_failed";
        const stopped =
          err instanceof Error &&
          err.message === "browser_gateway_ask_agent_model_aborted";
        const alreadyStopped =
          stopped && this.askAgentController.isTurnStopped(activeTurn);
        const errorPresentation = buildAskAgentModelErrorPresentation({
          error: err,
          authFailed,
          stopped,
        });
        if (authFailed) {
          this.clearAskAgentModelCredential();
        }
        sendOutcome = stopped
          ? "model_stopped"
          : authFailed
            ? "model_auth_failed"
            : "model_error";
        this.logAskAgentEvent("ask-agent.question.response.model_error", {
          id,
          ...getSanitizedModelErrorFields(err),
          ok: false,
          error: sendOutcome,
        });
        if (!alreadyStopped) {
          this.askAgentController.finishAssistantError({
            // An interjection may have moved the reply into a newer message.
            messageId:
              this.askAgentController.getActiveTurnMessageId() ??
              answerResult.messageId,
            text: errorPresentation.message,
            code: errorPresentation.code ?? sendOutcome,
            retryable: errorPresentation.retryable,
            actions: errorPresentation.actions,
            preserveCompletedAskUserBlocks: true,
          });
        }
      }
      this.askAgentController.recordTurnOutcome(
        this.askAgentSessionStore.getActiveSessionId(),
        sendOutcome,
      );
      response = this.buildAskAgentSnapshotResponse(Date.now(), theme);
      this.logAskAgentEvent("ask-agent.question.response.complete", {
        id,
        ok: true,
        outcome: sendOutcome,
        messageCount:
          response.snapshot.session.foreground.projectedMessages.length,
      });

      await this.persistAskAgentHistory();
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.question.response", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    } finally {
      if (activeTurn) {
        this.askAgentController.completeTurn(activeTurn);
        // Messages queued while the continued turn ran are sent next.
        void this.drainAskAgentMessageQueue();
      }
    }
  }

  private async handleAskAgentFormElicitationRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        id?: unknown;
        action?: unknown;
        values?: unknown;
      } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      const action = body?.action;
      if (
        !id ||
        (action !== "accept" && action !== "cancel" && action !== "decline") ||
        (action === "accept" &&
          (!body?.values ||
            typeof body.values !== "object" ||
            Array.isArray(body.values)))
      ) {
        writeJson(res, 400, { ok: false, error: "invalid_request" });
        return;
      }
      const response: McpFormElicitationResponse =
        action === "accept"
          ? {
              id,
              action,
              values: body!.values as Record<string, unknown>,
            }
          : { id, action };
      const result = this.standaloneMcpFormElicitation.submit(response);
      if (result.ok) {
        writeJson(res, 200, { ok: true });
      } else if (result.reason === "invalid_values") {
        writeJson(res, 400, { ok: false, errors: result.errors });
      } else {
        writeJson(res, 404, { ok: false, error: "stale_request" });
      }
    } catch (error) {
      const invalidJson =
        error instanceof Error && error.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentQuestionProgressRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        id?: unknown;
        step?: unknown;
        answers?: unknown;
        notes?: unknown;
        origin?: unknown;
      } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      const step = Number(body?.step ?? 0);
      const answers =
        body?.answers &&
        typeof body.answers === "object" &&
        !Array.isArray(body.answers)
          ? (body.answers as Record<
              string,
              string | string[] | number | boolean | undefined
            >)
          : {};
      const notes: Record<string, string> = {};
      if (
        body?.notes &&
        typeof body.notes === "object" &&
        !Array.isArray(body.notes)
      ) {
        for (const [key, value] of Object.entries(body.notes)) {
          notes[key] = typeof value === "string" ? value : String(value ?? "");
        }
      }
      const origin = typeof body?.origin === "string" ? body.origin.trim() : "";
      if (
        !id ||
        !Number.isInteger(step) ||
        step < 0 ||
        !this.askAgentSessionStore.setQuestionProgress({
          id,
          step,
          answers,
          notes,
          origin,
        })
      ) {
        writeJson(res, 404, {
          ok: false,
          error: "ask_agent_question_not_found",
        });
        return;
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.question.progress", {
        id,
        step,
        ok: true,
      });
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.question.progress", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentCopyFirstPromptRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { sessionId?: unknown } | null;
      const sessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      const prompt = sessionId
        ? this.askAgentSessionStore.getFirstPrompt(sessionId)
        : null;
      if (!prompt) {
        writeJson(res, 404, { error: "ask_agent_prompt_not_found" });
        return;
      }
      writeJson(res, 200, { ok: true, prompt });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private restoreState(
    preferences: Parameters<
      BrowserGatewayAskAgentSessionStore["applyPreferences"]
    >[0],
    history: Parameters<BrowserGatewayAskAgentSessionStore["loadHistory"]>[0],
  ): void {
    this.askAgentModelOwnerId = preferences.modelOwnerId;
    this.askAgentController.restoreState(preferences, history);
  }

  private async publishCurrentAskAgentSnapshot(reason: string): Promise<void> {
    try {
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
    } catch (error) {
      logHelper(`ask-agent ${reason} snapshot failed: ${String(error)}`);
    }
  }

  private requestStandaloneMcpFormElicitation(
    request: McpFormElicitationInput & {
      readonly sessionId: string;
      readonly signal?: AbortSignal;
    },
  ): Promise<
    | { readonly action: "accept"; readonly content: Record<string, unknown> }
    | { readonly action: "cancel" }
    | { readonly action: "decline" }
  > {
    return new Promise((resolve) => {
      let settled = false;
      let elicitationId: string | undefined;
      const finish = (
        response:
          | {
              readonly action: "accept";
              readonly content: Record<string, unknown>;
            }
          | { readonly action: "cancel" }
          | { readonly action: "decline" },
      ) => {
        if (settled) return;
        settled = true;
        request.signal?.removeEventListener("abort", abort);
        resolve(response);
      };
      const abort = () => {
        if (
          elicitationId &&
          this.standaloneMcpFormElicitation.cancelRequest(elicitationId)
        ) {
          return;
        }
        finish({ action: "cancel" });
      };
      if (request.signal?.aborted) {
        finish({ action: "cancel" });
        return;
      }
      const elicitation = this.standaloneMcpFormElicitation.enqueue(
        {
          serverName: request.serverName,
          message: request.message,
          fields: request.fields,
        },
        {
          sessionId: request.sessionId,
          resolve: (values) => finish({ action: "accept", content: values }),
          cancel: () => finish({ action: "cancel" }),
          decline: () => finish({ action: "decline" }),
        },
      );
      elicitationId = elicitation.id;
      if (settled) return;
      request.signal?.addEventListener("abort", abort, { once: true });
      if (request.signal?.aborted) abort();
    });
  }

  private async buildAskAgentResponse(): Promise<AskAgentSessionResponse> {
    const now = Date.now();
    return this.buildAskAgentSnapshotResponse(
      now,
      await this.resolveInitialTheme(null),
    );
  }

  private maybeCreateAskAgentMemoryCandidateNudge(params: {
    text: string;
    priorUserTexts: string[];
    sessionId: string;
    now: number;
  }): void {
    const candidate =
      detectMemoryCandidates(params.text, params.priorUserTexts).find(
        (item) => item.suggestedScope === "global",
      ) ?? null;
    this.askAgentController.considerMemoryCandidate({
      sessionId: params.sessionId,
      now: params.now,
      candidate,
      approvalPending: Boolean(
        this.askAgentMemoryProposalBridge.getPendingApproval(),
      ),
    });
  }

  private buildAskAgentSnapshotResponse(
    now: number,
    theme: BrowserGatewayThemeSnapshot,
  ): AskAgentSessionResponse {
    const state = this.askAgentController.projectState({
      now,
      theme,
      modelCredentialStatus: this.getAskAgentModelCredentialStatus(now),
      approval:
        this.askAgentMemoryProposalBridge.getPendingApproval() ??
        this.askAgentController.getPendingApproval(),
      memoryCandidateNudge: this.askAgentController.getMemoryCandidateNudge(),
    });
    return { ok: true, ...state };
  }

  private async persistAskAgentHistory(): Promise<void> {
    await this.askAgentHistoryStore.write(
      this.askAgentSessionStore.getHistorySnapshot(),
    );
  }

  private async getAskAgentDerivedSession(
    sessionId: string,
  ): Promise<DerivedSessionSummary | undefined> {
    if (this.askAgentMemoryStore) {
      const session = (await this.askAgentMemoryStore.read()).sessions.find(
        (candidate) => candidate.sessionId === sessionId,
      );
      return session
        ? {
            ...session,
            surface: "browser-ask-agent",
            scope: { kind: "global", id: "agentlink-user" },
          }
        : undefined;
    }
    return (
      await this.askAgentDerivedSessionRuntime.inspect({
        scopes: [{ kind: "global", id: "agentlink-user" }],
        surfaces: ["browser-ask-agent"],
      })
    ).sessions.find((session) => session.sessionId === sessionId);
  }

  private async upsertAskAgentDerivedSession(
    session: DerivedSessionSummary,
    chunk: DerivedSessionChunk,
  ): Promise<void> {
    if (this.askAgentMemoryStore) {
      await this.askAgentMemoryStore.update((snapshot) => {
        const sessions = snapshot.sessions.filter(
          (candidate) => candidate.sessionId !== session.sessionId,
        );
        const chunks = snapshot.chunks.filter(
          (candidate) => candidate.id !== chunk.id,
        );
        sessions.push(session);
        chunks.push(chunk);
        return {
          ...snapshot,
          updatedAt: Math.max(snapshot.updatedAt, session.updatedAt),
          sessions,
          chunks,
        };
      });
      return;
    }
    await this.askAgentDerivedSessionRuntime.publish({
      session,
      chunks: [chunk],
    });
  }

  private async searchAskAgentDerivedSessions(params: {
    query: string;
    activeSessionId: string;
    recentMessageIds: readonly string[];
    limit: number;
  }): Promise<BrowserGatewayAskAgentMemorySearchResult[]> {
    if (this.askAgentMemoryStore) {
      return await this.askAgentMemoryStore.search(params.query, {
        activeSessionId: params.activeSessionId,
        recentMessageIds: params.recentMessageIds,
        limit: params.limit,
      });
    }
    return await this.askAgentDerivedSessionRuntime.recall({
      query: params.query,
      scopes: [{ kind: "global", id: "agentlink-user" }],
      surfaces: ["browser-ask-agent"],
      activeSessionId: params.activeSessionId,
      visibleMessageIds: params.recentMessageIds,
      limit: params.limit,
    });
  }

  private async listAskAgentDerivedSessions(): Promise<{
    sessions: BrowserGatewayAskAgentSessionMemory[];
    chunkCount: number;
  }> {
    if (this.askAgentMemoryStore) {
      const snapshot = await this.askAgentMemoryStore.read();
      return {
        sessions: snapshot.sessions,
        chunkCount: snapshot.chunks.length,
      };
    }
    const inspection = await this.askAgentDerivedSessionRuntime.inspect({
      scopes: [{ kind: "global", id: "agentlink-user" }],
      surfaces: ["browser-ask-agent"],
    });
    return {
      sessions: inspection.sessions.map(
        ({ surface: _surface, scope: _scope, ...session }) => session,
      ),
      chunkCount: inspection.chunkCount,
    };
  }

  private async deleteAskAgentDerivedSession(sessionId: string): Promise<void> {
    if (this.askAgentMemoryStore) {
      await this.askAgentMemoryStore.deleteSessionMemory(sessionId);
      return;
    }
    await this.askAgentDerivedSessionRuntime.deleteSession({
      sessionId,
      surface: "browser-ask-agent",
      scope: { kind: "global", id: "agentlink-user" },
    });
  }

  private async clearAskAgentDerivedSessions(): Promise<void> {
    if (this.askAgentMemoryStore) {
      await this.askAgentMemoryStore.clear();
      return;
    }
    await this.askAgentDerivedSessionRuntime.clearScope({
      scope: { kind: "global", id: "agentlink-user" },
      surface: "browser-ask-agent",
    });
  }

  private scheduleAskAgentMemorySummary(sessionId: string): void {
    const session = this.askAgentSessionStore
      .getHistorySnapshot()
      .sessions.find((candidate) => candidate.id === sessionId);
    if (!session || session.messages.length < 2) return;

    const existingTimer = this.askAgentMemorySummaryTimers.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const existingController =
      this.askAgentMemorySummaryControllers.get(sessionId);
    if (existingController) {
      existingController.abort();
      this.askAgentMemorySummaryControllers.delete(sessionId);
    }

    const messages = session.messages.map((message) => ({ ...message }));
    const revision = getAskAgentMemorySourceRevision(messages);
    if (this.askAgentMemorySecretSkippedRevisions.get(sessionId) === revision) {
      this.logAskAgentEvent("ask-agent.memory.summary.skipped", {
        sessionId,
        reason: "secret_like_revision",
      });
      return;
    }
    const scheduledAt = Date.now();
    const timer = setTimeout(() => {
      this.askAgentMemorySummaryTimers.delete(sessionId);
      void this.runAskAgentMemorySummary({
        session: {
          ...session,
          messages,
        },
        revision,
        scheduledAt,
      });
    }, this.askAgentMemorySummaryDebounceMs);
    this.askAgentMemorySummaryTimers.set(sessionId, timer);
    this.logAskAgentEvent("ask-agent.memory.summary.scheduled", {
      sessionId,
      messageCount: messages.length,
      debounceMs: this.askAgentMemorySummaryDebounceMs,
    });
  }

  private cancelAskAgentMemorySummary(sessionId: string): void {
    const timer = this.askAgentMemorySummaryTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.askAgentMemorySummaryTimers.delete(sessionId);
    }
    const controller = this.askAgentMemorySummaryControllers.get(sessionId);
    if (controller) {
      controller.abort();
      this.askAgentMemorySummaryControllers.delete(sessionId);
    }
    this.askAgentMemorySecretSkippedRevisions.delete(sessionId);
  }

  private async runAskAgentMemorySummary(params: {
    session: BrowserGatewayAskAgentPersistedSession;
    revision: string;
    scheduledAt: number;
  }): Promise<void> {
    const { session, revision, scheduledAt } = params;
    const modelContext = await this.resolveAskAgentModelExecutionContext(
      Date.now(),
    );
    if (!modelContext) {
      this.logAskAgentEvent("ask-agent.memory.summary.skipped", {
        sessionId: session.id,
        reason: "credential_unavailable",
      });
      return;
    }
    const controller = new AbortController();
    this.askAgentMemorySummaryControllers.set(session.id, controller);
    try {
      const existingSession = await this.getAskAgentDerivedSession(session.id);
      if (existingSession?.sourceRevision === revision) {
        this.logAskAgentEvent("ask-agent.memory.summary.skipped", {
          sessionId: session.id,
          reason: "unchanged_revision",
        });
        return;
      }

      const summary = await this.askAgentSummarizer.summarize({
        credential: modelContext.credential,
        providerId: modelContext.providerId,
        openAiCompatibleRuntimeProfile:
          modelContext.openAiCompatibleRuntimeProfile,
        model: modelContext.model,
        reasoningEffort: this.askAgentSessionStore.getReasoningEffort(),
        messages: session.messages,
        existingSessionSummary: existingSession?.summary,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const secretFinding = findAskAgentSummarySecretLikeContent(summary);
      if (controller.signal.aborted) return;
      if (secretFinding) {
        this.askAgentMemorySecretSkippedRevisions.set(session.id, revision);
        await this.deleteAskAgentDerivedSession(session.id);
        this.logAskAgentEvent("ask-agent.memory.summary.skipped", {
          sessionId: session.id,
          reason: "secret_like_content",
          field: secretFinding.field,
          pattern: secretFinding.pattern,
        });
        return;
      }

      const latestTurn = this.getLatestAskAgentCompletedTurn(session.messages);
      if (!latestTurn) {
        this.logAskAgentEvent("ask-agent.memory.summary.skipped", {
          sessionId: session.id,
          reason: "no_completed_turn",
        });
        return;
      }
      const currentSession = this.askAgentSessionStore
        .getHistorySnapshot()
        .sessions.find((candidate) => candidate.id === session.id);
      const currentRevision = currentSession
        ? getAskAgentMemorySourceRevision(currentSession.messages)
        : "";
      if (currentRevision !== revision) {
        this.logAskAgentEvent("ask-agent.memory.summary.skipped", {
          sessionId: session.id,
          reason: "stale_revision",
        });
        return;
      }

      const now = Date.now();
      const sessionMemory: DerivedSessionSummary = {
        sessionId: session.id,
        surface: "browser-ask-agent",
        scope: { kind: "global", id: "agentlink-user" },
        title: summary.title || session.title || "Ask Agent",
        createdAt: session.createdAt,
        lastActiveAt: session.lastActiveAt,
        messageCount: session.messages.length,
        sourceRevision: revision,
        summary: summary.summary,
        topics: summary.topics,
        decisions: summary.decisions,
        openQuestions: summary.openQuestions,
        durableCandidateHints: summary.durableCandidateHints,
        updatedAt: now,
      };
      const chunk: DerivedSessionChunk = {
        id: `${session.id}:${latestTurn.startMessageIndex}-${latestTurn.endMessageIndex}`,
        sessionId: session.id,
        sourceMessageIds: latestTurn.sourceMessageIds,
        startMessageIndex: latestTurn.startMessageIndex,
        endMessageIndex: latestTurn.endMessageIndex,
        sourceRevision: revision,
        summary: summary.latestTurn.summary,
        keywords: summary.latestTurn.keywords,
        entities: summary.latestTurn.entities,
        createdAt: scheduledAt,
        updatedAt: now,
      };
      if (controller.signal.aborted) return;
      this.askAgentMemorySecretSkippedRevisions.delete(session.id);
      await this.upsertAskAgentDerivedSession(sessionMemory, chunk);
      this.logAskAgentEvent("ask-agent.memory.summary.complete", {
        sessionId: session.id,
        messageCount: session.messages.length,
        chunkId: chunk.id,
      });
    } catch (err) {
      const authFailed =
        err instanceof Error &&
        err.message === "browser_gateway_ask_agent_memory_auth_failed";
      if (authFailed) {
        this.clearAskAgentModelCredential();
      }
      this.logAskAgentEvent("ask-agent.memory.summary.failed", {
        sessionId: session.id,
        error: authFailed ? "auth_failed" : "summary_failed",
        ...getSanitizedModelErrorFields(err),
      });
    } finally {
      if (
        this.askAgentMemorySummaryControllers.get(session.id) === controller
      ) {
        this.askAgentMemorySummaryControllers.delete(session.id);
      }
    }
  }

  private async buildAskAgentMemoryContext(params: {
    query: string;
    activeSessionId: string;
    transcriptMessages: readonly ChatMessage[];
  }): Promise<AskAgentMemoryContextResult | undefined> {
    try {
      const recentMessageIds = params.transcriptMessages
        .map((message) => message.id)
        .filter(Boolean);
      const pastIntent = hasAskAgentMemoryPastIntent(params.query);
      const results = await this.searchAskAgentDerivedSessions({
        query: params.query,
        activeSessionId: params.activeSessionId,
        recentMessageIds,
        limit: 5,
      });
      if (results.length === 0 && !pastIntent) {
        this.logAskAgentEvent("ask-agent.memory.context.omitted", {
          sessionId: params.activeSessionId,
          reason: "no_relevant_memory",
        });
        return undefined;
      }
      const memoryContext = results.length
        ? formatAskAgentMemoryContext(results)
        : undefined;
      const indexSessions = pastIntent
        ? await this.buildAskAgentMemoryIndexSessions({
            activeSessionId: params.activeSessionId,
          })
        : [];
      const indexContext = formatAskAgentMemoryIndexContext(indexSessions);
      const transcriptExcerpts = pastIntent
        ? await this.buildAskAgentTranscriptExcerpts({
            results,
            activeSessionId: params.activeSessionId,
            recentMessageIds,
          })
        : [];
      const excerptContext =
        formatAskAgentTranscriptExcerptContext(transcriptExcerpts);
      const context = [memoryContext, indexContext, excerptContext]
        .filter(Boolean)
        .join("\n\n");
      if (!context) {
        this.logAskAgentEvent("ask-agent.memory.context.omitted", {
          sessionId: params.activeSessionId,
          reason: "no_relevant_memory",
        });
        return undefined;
      }
      this.logAskAgentEvent("ask-agent.memory.context", {
        sessionId: params.activeSessionId,
        resultCount: results.length,
        indexSessionCount: indexSessions.length,
        excerptCount: transcriptExcerpts.length,
        chars: context.length,
      });
      return {
        context,
        disclosure: this.buildAskAgentMemoryDisclosure(
          results,
          transcriptExcerpts,
          indexSessions,
        ),
      };
    } catch (err) {
      this.logAskAgentEvent("ask-agent.memory.context.failed", {
        sessionId: params.activeSessionId,
        ...getSanitizedModelErrorFields(err),
      });
      return undefined;
    }
  }

  private buildAskAgentMemoryDisclosure(
    results: readonly BrowserGatewayAskAgentMemorySearchResult[],
    transcriptExcerpts: readonly AskAgentTranscriptExcerpt[],
    indexSessions: readonly BrowserGatewayAskAgentSessionMemory[] = [],
  ): AskAgentMemoryDisclosure {
    const sources: AskAgentMemoryDisclosure["sources"] = [];
    const seen = new Set<string>();
    let summarySourceCount = 0;
    let transcriptSourceCount = 0;
    const pushSource = (
      source: AskAgentMemoryDisclosure["sources"][number],
    ) => {
      const key = `${source.kind}:${source.label}`;
      if (seen.has(key)) return;
      if (
        source.kind === "summary" &&
        summarySourceCount >= ASK_AGENT_MEMORY_DISCLOSURE_SUMMARY_SOURCE_LIMIT
      ) {
        return;
      }
      if (
        source.kind === "transcript" &&
        transcriptSourceCount >=
          ASK_AGENT_MEMORY_DISCLOSURE_TRANSCRIPT_SOURCE_LIMIT
      ) {
        return;
      }
      if (sources.length >= ASK_AGENT_MEMORY_DISCLOSURE_SOURCE_LIMIT) return;
      seen.add(key);
      sources.push(source);
      if (source.kind === "summary") summarySourceCount += 1;
      if (source.kind === "transcript") transcriptSourceCount += 1;
    };

    for (const result of results) {
      pushSource({
        label: this.getAskAgentMemorySummarySourceLabel(result),
        ...(result.title?.trim() ? { title: result.title.trim() } : {}),
        ...this.buildAskAgentMemoryScoreField(result.score),
        kind: "summary",
      });
    }

    for (const session of indexSessions) {
      pushSource({
        label: `summary:session:${session.sessionId}`,
        ...(session.title.trim() ? { title: session.title.trim() } : {}),
        kind: "summary",
      });
    }

    for (const excerpt of transcriptExcerpts) {
      pushSource({
        label: `transcript:${excerpt.sourceId}`,
        ...(excerpt.title?.trim() ? { title: excerpt.title.trim() } : {}),
        ...this.buildAskAgentMemoryScoreField(excerpt.score),
        kind: "transcript",
      });
    }

    return {
      status: "used",
      summaryCount: this.countAskAgentMemorySummarySources(
        results,
        indexSessions,
      ),
      transcriptExcerptCount: transcriptExcerpts.length,
      sources,
    };
  }

  private countAskAgentMemorySummarySources(
    results: readonly BrowserGatewayAskAgentMemorySearchResult[],
    indexSessions: readonly BrowserGatewayAskAgentSessionMemory[],
  ): number {
    const labels = new Set<string>();
    for (const result of results) {
      labels.add(this.getAskAgentMemorySummarySourceLabel(result));
    }
    for (const session of indexSessions) {
      labels.add(`summary:session:${session.sessionId}`);
    }
    return labels.size;
  }

  private getAskAgentMemorySummarySourceLabel(
    result: BrowserGatewayAskAgentMemorySearchResult,
  ): string {
    return result.kind === "chunk"
      ? `summary:chunk:${result.chunkId ?? result.sessionId}`
      : `summary:session:${result.sessionId}`;
  }

  private async buildAskAgentMemoryIndexSessions(params: {
    activeSessionId: string;
  }): Promise<BrowserGatewayAskAgentSessionMemory[]> {
    const { sessions } = await this.listAskAgentDerivedSessions();
    return sessions
      .filter((session) => session.sessionId !== params.activeSessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, ASK_AGENT_MEMORY_INDEX_SESSION_LIMIT);
  }

  private buildAskAgentMemoryScoreField(
    score: number,
  ): Pick<AskAgentMemoryDisclosure["sources"][number], "score"> {
    if (!Number.isFinite(score)) return {};
    return { score: Math.round(score * 100) / 100 };
  }

  private async buildAskAgentTranscriptExcerpts(params: {
    results: readonly BrowserGatewayAskAgentMemorySearchResult[];
    activeSessionId: string;
    recentMessageIds: readonly string[];
  }): Promise<AskAgentTranscriptExcerpt[]> {
    const inMemorySessions =
      this.askAgentSessionStore.getHistorySnapshot().sessions;
    const persistedSessions = (await this.askAgentHistoryStore.read()).sessions;
    const sessions = [
      ...inMemorySessions,
      ...persistedSessions.filter(
        (persisted) =>
          !inMemorySessions.some((current) => current.id === persisted.id),
      ),
    ];
    const recentMessageIds = new Set(params.recentMessageIds);
    const excerpts: AskAgentTranscriptExcerpt[] = [];
    const seen = new Set<string>();
    for (const result of params.results) {
      if (
        result.startMessageIndex === undefined ||
        result.endMessageIndex === undefined
      ) {
        continue;
      }
      const overlapsVisibleActiveTranscript =
        result.sessionId === params.activeSessionId &&
        result.sourceMessageIds.some((messageId) =>
          recentMessageIds.has(messageId),
        );
      if (overlapsVisibleActiveTranscript) continue;
      const session = sessions.find(
        (candidate) => candidate.id === result.sessionId,
      );
      if (!session) continue;
      const rangeKey = `${result.sessionId}:${result.startMessageIndex}:${result.endMessageIndex}`;
      if (seen.has(rangeKey)) continue;
      seen.add(rangeKey);
      const sourceStart = Math.max(0, result.startMessageIndex);
      const sourceEnd = Math.min(
        session.messages.length - 1,
        Math.max(sourceStart, result.endMessageIndex),
      );
      const sourceCount = sourceEnd - sourceStart + 1;
      const extraSlots = Math.max(
        0,
        ASK_AGENT_TRANSCRIPT_EXCERPT_MAX_MESSAGES - sourceCount,
      );
      const before = Math.floor(extraSlots / 2);
      const after = extraSlots - before;
      const startMessageIndex = Math.max(0, sourceStart - before);
      const endMessageIndex = Math.min(
        session.messages.length - 1,
        sourceEnd + after,
      );
      const retained = session.messages
        .map((message, index) => ({ message, index }))
        .slice(startMessageIndex, endMessageIndex + 1)
        .filter(
          ({ message }) =>
            (message.role === "user" || message.role === "assistant") &&
            message.content.trim(),
        )
        .slice(0, ASK_AGENT_TRANSCRIPT_EXCERPT_MAX_MESSAGES);
      if (retained.length === 0) continue;
      excerpts.push({
        sessionId: result.sessionId,
        title: result.title,
        sourceId: result.chunkId ?? result.sessionId,
        score: result.score,
        startMessageIndex: retained[0]?.index ?? startMessageIndex,
        endMessageIndex: retained.at(-1)?.index ?? endMessageIndex,
        messages: retained.map(({ message }) => message),
      });
    }
    return excerpts;
  }

  private getLatestAskAgentCompletedTurn(messages: readonly ChatMessage[]): {
    sourceMessageIds: string[];
    startMessageIndex: number;
    endMessageIndex: number;
  } | null {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const assistantMessage = messages[index];
      if (
        !assistantMessage ||
        assistantMessage.role !== "assistant" ||
        assistantMessage.error
      ) {
        continue;
      }
      for (let userIndex = index - 1; userIndex >= 0; userIndex -= 1) {
        const userMessage = messages[userIndex];
        if (userMessage?.role !== "user") continue;
        return {
          sourceMessageIds: [userMessage.id, assistantMessage.id],
          startMessageIndex: userIndex,
          endMessageIndex: index,
        };
      }
    }
    return null;
  }

  private async handleAskAgentEventsRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    this.lifecycle.trackStream(res, () =>
      this.askAgentSseHub.remove(res, "dispose"),
    );
    await this.askAgentSseHub.subscribe(req, res, async (signal) => {
      const response = await this.buildAskAgentResponse();
      if (signal.aborted) throw new Error("ask_agent_sse_capture_aborted");
      return this.toAskAgentSsePublication(
        await this.askAgentController.publishSnapshot(response.snapshot),
      );
    });
  }

  private handleAskAgentProductUpdatesRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    check: boolean,
  ): void {
    const now = Date.now();
    const requested = new URL(req.url ?? "/", "http://localhost").searchParams;
    const ownerId = requested.get("ownerId") ?? this.askAgentModelOwnerId;
    this.coreOwnerRegistry.list(now);
    const owner = ownerId ? this.coreOwnerRegistry.get(ownerId) : undefined;
    const generationId = owner?.ownerGenerationId;
    const expectedGeneration = requested.get("generationId");
    const snapshot =
      owner && generationId
        ? this.productUpdateStatus.get(owner.owner.ownerId, generationId, now)
        : undefined;
    if (
      !owner ||
      owner.status !== "connected" ||
      !generationId ||
      owner.owner.ownerId !== this.askAgentModelOwnerId ||
      !snapshot ||
      (expectedGeneration !== null && expectedGeneration !== generationId)
    ) {
      // An optional update owner may not be connected at all. Routine polling
      // should not flood the browser console with expected 404s. Explicit
      // owner/generation requests and mutations still fail closed.
      if (
        !check &&
        !requested.has("ownerId") &&
        !requested.has("generationId")
      ) {
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
      } else {
        writeJson(res, 404, { error: "updates_unavailable" });
      }
      return;
    }
    const pending = check
      ? this.productUpdateStatus.requestCheck(
          owner.owner.ownerId,
          generationId,
          now,
        )
      : this.productUpdateStatus.getPending(
          owner.owner.ownerId,
          generationId,
          now,
        );
    writeJson(res, check ? 202 : 200, {
      ...snapshot,
      ...(pending
        ? {
            requestId: pending.requestId,
            expiresAt: pending.expiresAt,
            state: { ...snapshot.state, status: "checking" },
          }
        : {}),
    });
  }

  private resolveModelCatalogOwnerId(requestedId?: string): string | undefined {
    if (!requestedId) return undefined;
    if (this.modelCatalogSnapshots.has(requestedId)) return requestedId;
    return this.coreOwnerRegistry
      .list()
      .find((registration) => registration.owner.instanceId === requestedId)
      ?.owner.ownerId;
  }

  private getModelCatalogSnapshot(
    requestedOwnerId?: string,
  ): BrowserGatewayPrivateModelCatalogSnapshot | null {
    const candidateOwnerId = requestedOwnerId ?? this.askAgentModelOwnerId;
    const ownerId = candidateOwnerId
      ? this.resolveModelCatalogOwnerId(candidateOwnerId)
      : this.latestModelCatalogOwnerId;
    if (!ownerId) return null;
    const snapshot = this.modelCatalogSnapshots.get(ownerId);
    if (!snapshot) return null;
    const owner = this.coreOwnerRegistry.get(snapshot.publishedByOwnerId);
    if (
      !owner ||
      owner.status !== "connected" ||
      owner.ownerGenerationId !== snapshot.publishedByOwnerGenerationId
    ) {
      return null;
    }
    return snapshot;
  }

  private applyModelCatalogForOwner(
    ownerId?: string,
  ): BrowserGatewayPrivateModelCatalogSnapshot | null {
    const requestedOwnerId = ownerId?.trim();
    const resolvedOwnerId = requestedOwnerId
      ? this.resolveModelCatalogOwnerId(requestedOwnerId)
      : this.askAgentModelOwnerId;
    if (requestedOwnerId && !resolvedOwnerId) {
      this.askAgentSessionStore.updateAvailableModels([]);
      return null;
    }
    if (resolvedOwnerId) this.askAgentModelOwnerId = resolvedOwnerId;
    const snapshot = this.getModelCatalogSnapshot(resolvedOwnerId);
    this.askAgentSessionStore.updateAvailableModels(
      snapshot ? projectCoreModelCatalogToChatModels(snapshot) : [],
    );
    return snapshot;
  }

  private async pinAskAgentModelOwner(
    modelContext: AskAgentModelExecutionContext,
  ): Promise<void> {
    if (this.askAgentModelOwnerId === modelContext.modelOwnerId) return;
    this.askAgentModelOwnerId = modelContext.modelOwnerId;
    await this.askAgentPreferencesStore.update({
      ...this.askAgentSessionStore.getPreferencesSnapshot(),
      modelOwnerId: modelContext.modelOwnerId,
    });
  }

  private modelCatalogSnapshotAdvertises(
    snapshot: BrowserGatewayPrivateModelCatalogSnapshot,
    model: string,
    providerId: string,
  ): boolean {
    return snapshot.models.some(
      (entry) =>
        entry.id === model &&
        normalizeBrowserGatewayModelCredentialProviderId(entry.providerId) ===
          providerId,
    );
  }

  private resolvePromptProfileFromSnapshot(
    snapshot: BrowserGatewayPrivateModelCatalogSnapshot,
    model: string,
    providerId: string,
  ): Readonly<PromptProfileResolution> {
    const publishedPromptProfile = snapshot.promptProfileResolutions[model];
    const ownerProfile =
      publishedPromptProfile?.modelId === model &&
      publishedPromptProfile.providerId === providerId
        ? publishedPromptProfile
        : undefined;
    return resolvePromptProfile({
      providerId,
      modelId: model,
      configuredProfile:
        snapshot.openAiCompatibleRuntimeProfiles[providerId]?.models[model]
          ?.promptProfile ??
        (ownerProfile?.source === "configured-model"
          ? ownerProfile.profile
          : undefined),
      overrides:
        ownerProfile?.source === "exact-model-override"
          ? { [model]: ownerProfile.profile }
          : undefined,
    });
  }

  private getAskAgentModelExecutionContextFromSnapshot(params: {
    snapshot: BrowserGatewayPrivateModelCatalogSnapshot;
    model: string;
    providerId: string;
    now: number;
  }): AskAgentModelExecutionContext | null {
    const { snapshot, model, providerId, now } = params;
    if (!this.modelCatalogSnapshotAdvertises(snapshot, model, providerId)) {
      return null;
    }
    const openAiCompatibleRuntimeProfile =
      snapshot.openAiCompatibleRuntimeProfiles[providerId];
    const promptProfile = this.resolvePromptProfileFromSnapshot(
      snapshot,
      model,
      providerId,
    );
    const credential = this.modelCredentialCache.getCredential({
      grantedByOwnerId: snapshot.publishedByOwnerId,
      grantedByOwnerGenerationId: snapshot.publishedByOwnerGenerationId,
      providerId,
      modelScope: BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE,
      now,
    });
    if (openAiCompatibleRuntimeProfile) {
      if (openAiCompatibleRuntimeProfile.authRequired && !credential) {
        return null;
      }
    } else if (!credential) {
      return null;
    }
    return {
      modelOwnerId: snapshot.publishedByOwnerId,
      ownerId: snapshot.publishedByOwnerId,
      ownerGenerationId: snapshot.publishedByOwnerGenerationId,
      providerId,
      model,
      promptProfile,
      credential: credential ?? undefined,
      openAiCompatibleRuntimeProfile,
    };
  }

  private async resolveAskAgentModelExecutionContext(
    now = Date.now(),
    requestedOwnerId = this.askAgentModelOwnerId,
  ): Promise<AskAgentModelExecutionContext | null> {
    const initial = this.getAskAgentModelExecutionContext(
      now,
      requestedOwnerId,
    );
    const snapshot = this.getModelCatalogSnapshot(requestedOwnerId);
    const model = this.askAgentSessionStore.getModel();
    const providerId = this.askAgentSessionStore.getModelProvider();
    if (
      !this.sharedCodexOAuth ||
      providerId !== BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID ||
      (initial?.credential && initial.credential.method !== "oauth")
    ) {
      return initial;
    }
    let auth;
    try {
      auth = await this.sharedCodexOAuth.provider.resolveAuth({
        context: { sessionId: this.askAgentSessionStore.getActiveSessionId() },
        modelId: model,
        purpose: "authStatus",
      });
    } catch (error) {
      logHelper(
        `[codex-oauth] Shared credential lookup unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    if (!auth || auth.method !== "oauth") {
      if (snapshot && initial?.credential?.method === "oauth") {
        this.modelCredentialCache.clear({
          grantedByOwnerId: snapshot.publishedByOwnerId,
          grantedByOwnerGenerationId: snapshot.publishedByOwnerGenerationId,
          providerId,
        });
      }
      return null;
    }

    const ownerId =
      snapshot?.publishedByOwnerId ?? BROWSER_GATEWAY_ASK_AGENT_OWNER_ID;
    const ownerGenerationId =
      snapshot?.publishedByOwnerGenerationId ??
      this.askAgentOwnerAdapter.ownerGenerationId;
    const credential = this.modelCredentialCache.grant({
      providerId,
      method: "oauth",
      bearerToken: auth.bearerToken,
      grantedByOwnerId: ownerId,
      grantedByOwnerGenerationId: ownerGenerationId,
      modelScopes: [BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE],
      helperGenerationId: this.helperGenerationId,
      ttlMs: 10 * 60_000,
      accountId: auth.accountId,
      accountLabel: auth.oauthAccountLabel ?? auth.oauthAccountEmail,
      canRefresh: true,
      now,
    });
    if (snapshot) {
      return {
        modelOwnerId: snapshot.publishedByOwnerId,
        ownerId,
        ownerGenerationId,
        providerId,
        model,
        promptProfile: this.resolvePromptProfileFromSnapshot(
          snapshot,
          model,
          providerId,
        ),
        credential,
      };
    }

    // Once the native catalog owner disconnects, only built-in Codex models may
    // continue from the helper-owned shared OAuth pool. Custom provider config
    // remains bound to a connected owner.
    return {
      modelOwnerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
      ownerId,
      ownerGenerationId,
      providerId,
      model,
      promptProfile: resolvePromptProfile({ providerId, modelId: model }),
      credential,
    };
  }

  private getAskAgentModelExecutionContext(
    now = Date.now(),
    requestedOwnerId = this.askAgentModelOwnerId,
  ): AskAgentModelExecutionContext | null {
    const snapshot = this.getModelCatalogSnapshot(requestedOwnerId);
    const model = this.askAgentSessionStore.getModel();
    const providerId = this.askAgentSessionStore.getModelProvider();
    if (!snapshot) return null;
    if (!this.modelCatalogSnapshotAdvertises(snapshot, model, providerId)) {
      return null;
    }

    const selectedPromptProfile = this.resolvePromptProfileFromSnapshot(
      snapshot,
      model,
      providerId,
    );
    const selectedOwnerContext =
      this.getAskAgentModelExecutionContextFromSnapshot({
        snapshot,
        model,
        providerId,
        now,
      });
    if (selectedOwnerContext) return selectedOwnerContext;
    if (providerId !== BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID)
      return null;

    // Codex credentials are account-scoped rather than workspace-scoped, so a
    // connected owner may supply them without replacing the selected catalog.
    const candidateSnapshots = [...this.modelCatalogSnapshots.keys()]
      .filter((ownerId) => ownerId !== snapshot.publishedByOwnerId)
      .flatMap((ownerId) => this.getModelCatalogSnapshot(ownerId) ?? [])
      .sort(
        (left, right) =>
          right.publishedAt - left.publishedAt ||
          left.publishedByOwnerId.localeCompare(right.publishedByOwnerId),
      );
    for (const candidateSnapshot of candidateSnapshots) {
      const candidateContext =
        this.getAskAgentModelExecutionContextFromSnapshot({
          snapshot: candidateSnapshot,
          model,
          providerId,
          now,
        });
      if (candidateContext) {
        return {
          ...candidateContext,
          modelOwnerId: snapshot.publishedByOwnerId,
          promptProfile: selectedPromptProfile,
        };
      }
    }
    return null;
  }

  private clearAskAgentModelCredential(): void {
    const context = this.getAskAgentModelExecutionContext();
    if (!context) return;
    this.modelCredentialCache.clear({
      grantedByOwnerId: context.ownerId,
      grantedByOwnerGenerationId: context.ownerGenerationId,
      providerId: context.providerId,
    });
  }

  private getAskAgentModelCredentialStatus(
    now = Date.now(),
    requestedOwnerId = this.askAgentModelOwnerId,
  ) {
    const snapshot = this.getModelCatalogSnapshot(requestedOwnerId);
    const providerId = this.askAgentSessionStore.getModelProvider();
    if (!snapshot) {
      return {
        state: "missing" as const,
        reason:
          "Open a VS Code AgentLink window to publish model configuration.",
      };
    }
    const modelContext = this.getAskAgentModelExecutionContext(
      now,
      requestedOwnerId,
    );
    if (modelContext?.openAiCompatibleRuntimeProfile?.authRequired === false) {
      return { state: "not_required" as const, providerId };
    }
    const credentialOwner = modelContext ?? {
      ownerId: snapshot.publishedByOwnerId,
      ownerGenerationId: snapshot.publishedByOwnerGenerationId,
    };
    return this.modelCredentialCache.getStatus({
      grantedByOwnerId: credentialOwner.ownerId,
      grantedByOwnerGenerationId: credentialOwner.ownerGenerationId,
      providerId,
      modelScope: BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE,
      now,
    });
  }

  private handleAskAgentModelsRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const requestedOwnerId = new URL(
      req.url ?? "/api/ask-agent/models",
      "http://localhost",
    ).searchParams
      .get("instanceId")
      ?.trim();
    const publishedCatalog = this.getModelCatalogSnapshot(requestedOwnerId);
    const models = publishedCatalog
      ? projectCoreModelCatalogToChatModels(publishedCatalog)
      : this.askAgentSessionStore.getFallbackModels();
    writeJson(res, 200, {
      models,
      publishedByOwnerId: publishedCatalog?.publishedByOwnerId,
      publishedByOwnerGenerationId:
        publishedCatalog?.publishedByOwnerGenerationId,
      publishedAt: publishedCatalog?.publishedAt,
      source: publishedCatalog ? "cached" : "fallback",
    });
  }

  private async handleAskAgentSlashCommandsRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    const commands = await loadAskAgentSlashCommands("ask");
    writeJson(res, 200, { commands });
  }

  private applyAskAgentMcpClientCapabilities(
    value: unknown,
    req: http.IncomingMessage,
  ): unknown {
    return applyBrowserGatewayMcpClientCapabilities(
      value,
      classifyBrowserGatewayClientOrigin(req.socket.remoteAddress),
    );
  }

  private async proxyAskAgentMcpConfigRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    targetPath: string,
    method: "GET" | "POST" | "DELETE",
  ): Promise<void> {
    const target = await this.getAskAgentMcpBridgeTarget();
    if (!target) {
      writeJson(res, 200, {
        ok: false,
        error: "mcp_host_unavailable",
      });
      return;
    }
    try {
      const origin = classifyBrowserGatewayClientOrigin(
        req.socket.remoteAddress,
      );
      const headers: Record<string, string> = {
        authorization: `Bearer ${target.authToken}`,
        ...buildBrowserGatewayHelperTrustHeaders(
          this.clientSharedSecret,
          origin,
        ),
      };
      let body: string | undefined;
      if (method !== "GET") {
        const parsed = (await readJsonBody(req)) as unknown;
        if (origin === "non-loopback") {
          if (method === "DELETE") {
            writeJson(res, 403, {
              error: "browser_local_process_requires_loopback",
            });
            return;
          }
          const operations =
            parsed &&
            typeof parsed === "object" &&
            "operations" in parsed &&
            Array.isArray((parsed as { operations?: unknown }).operations)
              ? (
                  parsed as {
                    operations: Array<{
                      kind?: unknown;
                      server?: unknown;
                    }>;
                  }
                ).operations
              : undefined;
          if (operations?.some((operation) => operation.kind === "remove")) {
            writeJson(res, 403, {
              error: "browser_local_process_requires_loopback",
            });
            return;
          }
          const servers = operations
            ? operations
                .filter((operation) => operation.kind === "upsert")
                .map((operation) => operation.server)
            : [
                parsed && typeof parsed === "object" && "server" in parsed
                  ? (parsed as { server?: unknown }).server
                  : undefined,
              ];
          const hasSecretWrite = servers.some(hasBrowserGatewayMcpSecretWrite);
          if (hasSecretWrite) {
            writeJson(res, 403, {
              error: "browser_secret_write_requires_loopback",
            });
            return;
          }
          const hasLocalProcessWrite = servers.some((server) => {
            const transport =
              server && typeof server === "object" && "type" in server
                ? (server as { type?: unknown }).type
                : undefined;
            return transport === undefined || transport === "stdio";
          });
          if (hasLocalProcessWrite) {
            writeJson(res, 403, {
              error: "browser_local_process_requires_loopback",
            });
            return;
          }
        }
        body = JSON.stringify(parsed ?? {});
        headers["content-type"] = "application/json";
      }
      const response = await fetch(
        `${target.url}${targetPath}`,
        body === undefined ? { method, headers } : { method, headers, body },
      );
      const responseBody = this.applyAskAgentMcpClientCapabilities(
        (await response.json()) as unknown,
        req,
      );
      writeJson(res, response.ok ? 200 : response.status, responseBody);
    } catch (err) {
      writeJson(res, 500, {
        ok: false,
        error: String(err),
      });
    }
  }

  private hasAskAgentWork(): boolean {
    return (
      this.askAgentController.hasActiveTurn() ||
      this.standaloneMcpManagerOperations.isRunning() ||
      Boolean(this.standaloneMcpLegacyReauth)
    );
  }

  /**
   * Whether the running turn writes to this chat. Switching back to a chat
   * whose turn kept running while another was viewed must resume its
   * streaming state, or the transcript loses its live activity indicator.
   */
  private askAgentTurnRunsInSession(sessionId: string): boolean {
    const messageId = this.askAgentController.getActiveTurnMessageId();
    return (
      messageId !== null &&
      this.askAgentSessionStore.sessionHasMessage(sessionId, messageId)
    );
  }

  private beginAskAgentTurn(messageId: string): AskAgentControllerTurn | null {
    return this.standaloneMcpManagerOperations.isRunning() ||
      this.standaloneMcpLegacyReauth
      ? null
      : this.askAgentController.beginTurn(messageId);
  }

  private startStandaloneMcp(): void {
    if (!this.standaloneMcpRuntime) return;
    void this.standaloneMcpRuntime
      .start?.()
      .catch((error: unknown) =>
        logHelper(`Desktop MCP startup failed: ${String(error)}`),
      );
    for (const file of getAskAgentMcpConfigPaths()) {
      this.standaloneMcpWatchedPaths.add(file);
      fsSync.watchFile(file, { persistent: false, interval: 1_000 }, () => {
        if (this.shuttingDown) return;
        if (this.standaloneMcpConfigDebounce)
          clearTimeout(this.standaloneMcpConfigDebounce);
        this.standaloneMcpConfigDebounce = setTimeout(() => {
          this.standaloneMcpConfigDebounce = undefined;
          void this.standaloneMcpRuntime
            ?.refresh?.()
            .catch((error: unknown) =>
              logHelper(
                `Desktop MCP configuration refresh failed: ${String(error)}`,
              ),
            );
        }, 100);
        this.standaloneMcpConfigDebounce.unref();
      });
    }
  }

  private async handleStandaloneMcpManagerCancel(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        operationId?: unknown;
      } | null;
      if (
        !this.standaloneMcpRuntime ||
        typeof body?.operationId !== "string" ||
        !/^[A-Za-z0-9_-]{8,80}$/.test(body.operationId)
      ) {
        writeJson(res, 400, { ok: false, error: "invalid_mcp_operation" });
        return;
      }
      writeJson(res, 200, {
        ok: true,
        cancelled: this.standaloneMcpManagerOperations.cancel(body.operationId),
      });
    } catch {
      writeJson(res, 400, { ok: false, error: "invalid_json" });
    }
  }

  private async handleStandaloneMcpManagerOperation(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (
      !this.standaloneMcpRuntime ||
      classifyBrowserGatewayClientOrigin(req.socket.remoteAddress) !==
        "loopback"
    ) {
      writeJson(res, 403, { ok: false, error: "standalone_mcp_unavailable" });
      return;
    }
    try {
      if (req.method === "GET") {
        const operationId =
          new URL(req.url ?? "/", "http://localhost").searchParams.get(
            "operationId",
          ) ?? "";
        const operation = this.standaloneMcpManagerOperations.get(operationId);
        writeJson(res, operation ? 200 : 404, {
          ok: Boolean(operation),
          ...(operation ? { operation } : { error: "mcp_operation_not_found" }),
        });
        return;
      }
      const body = (await readJsonBody(req)) as {
        operationId?: unknown;
        action?: unknown;
        serverName?: unknown;
        mode?: unknown;
        approvalId?: unknown;
        decision?: unknown;
      } | null;
      if (
        typeof body?.operationId !== "string" ||
        !/^[A-Za-z0-9_-]{8,80}$/.test(body.operationId)
      ) {
        writeJson(res, 400, { ok: false, error: "invalid_mcp_operation" });
        return;
      }
      if (body.action === "start") {
        if (
          typeof body.serverName !== "string" ||
          !/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(body.serverName) ||
          (body.mode !== undefined &&
            body.mode !== "connect" &&
            body.mode !== "reconnect" &&
            body.mode !== "reauthenticate")
        ) {
          writeJson(res, 400, {
            ok: false,
            error: "invalid_mcp_server_action",
          });
          return;
        }
        this.standaloneMcpManagerOperations.start(
          body.operationId,
          body.serverName,
          body.mode ?? "reauthenticate",
        );
        writeJson(res, 200, { ok: true });
      } else if (
        body.action === "approve" &&
        typeof body.approvalId === "string" &&
        (body.decision === "allow-once" || body.decision === "deny")
      ) {
        const ok = this.standaloneMcpManagerOperations.respond(
          body.operationId,
          body.approvalId,
          body.decision === "allow-once",
        );
        writeJson(res, ok ? 200 : 409, {
          ok,
          ...(ok ? {} : { error: "mcp_approval_not_pending" }),
        });
      } else if (body.action === "cancel") {
        writeJson(res, 200, {
          ok: true,
          cancelled: this.standaloneMcpManagerOperations.cancel(
            body.operationId,
          ),
        });
      } else {
        writeJson(res, 400, {
          ok: false,
          error: "invalid_mcp_operation_action",
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid_json";
      writeJson(res, message === "desktop_mcp_busy" ? 409 : 400, {
        ok: false,
        error: message,
      });
    }
  }

  private async buildStandaloneAskAgentMcpConfigSnapshot(): Promise<McpConfigSnapshot> {
    const [sources, entries] = await Promise.all([
      getMcpConfigSources("ask-agent"),
      buildMcpConfigEntries("ask-agent"),
    ]);
    const liveStatuses = new Map(
      (this.standaloneMcpRuntime?.getServerInfos?.() ?? []).map((info) => [
        info.name,
        info,
      ]),
    );
    return {
      profile: "ask-agent",
      version: 0,
      revision: buildMcpConfigRevision(sources),
      sources,
      entries,
      statusInfos: entries.map((entry) =>
        !entry.config.disabled && liveStatuses.has(entry.name)
          ? liveStatuses.get(entry.name)!
          : {
              name: entry.name,
              status: entry.config.disabled ? "disabled" : "not_connected",
              toolCount: 0,
              resourceCount: 0,
              promptCount: 0,
              tools: [],
            },
      ),
      capabilities: {
        canEditConfig: true,
        canOpenRawConfig: false,
        canReconnect: true,
        canReauthenticate: Boolean(this.standaloneMcpOAuthRuntime),
        canDisable: true,
        canUseProjectConfig: false,
        canWriteSecrets: true,
        canConfigureLocalProcess: true,
      },
    };
  }

  private async mutateStandaloneAskAgentMcpConfig(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const origin = classifyBrowserGatewayClientOrigin(req.socket.remoteAddress);
    if (req.method !== "POST") {
      writeJson(res, 405, { ok: false, error: "method_not_allowed" });
      return;
    }
    try {
      const parsed = (await readJsonBody(req)) as
        | (Partial<McpConfigBatchMutation> & Record<string, unknown>)
        | null;
      if (
        !parsed ||
        parsed.profile !== "ask-agent" ||
        parsed.scope !== "ask-agent-global" ||
        typeof parsed.operationId !== "string" ||
        !parsed.operationId.trim() ||
        typeof parsed.expectedRevision !== "string" ||
        !parsed.expectedRevision ||
        !Array.isArray(parsed.operations) ||
        parsed.operations.length === 0 ||
        parsed.operations.some(
          (operation) =>
            !operation ||
            typeof operation !== "object" ||
            Array.isArray(operation) ||
            (operation.kind === "upsert" &&
              (!operation.server ||
                typeof operation.server !== "object" ||
                Array.isArray(operation.server))),
        ) ||
        "projectId" in parsed ||
        ("target" in parsed &&
          (!parsed.target ||
            typeof parsed.target !== "object" ||
            (parsed.target as { kind?: unknown }).kind !== "native" ||
            (parsed.target as { profile?: unknown }).profile !== "ask-agent" ||
            (parsed.target as { scope?: unknown }).scope !==
              "ask-agent-global" ||
            "projectId" in parsed.target ||
            "installInstanceId" in parsed.target))
      ) {
        writeJson(res, 400, {
          ok: false,
          error: "invalid_mcp_config_mutation",
        });
        return;
      }
      const operations =
        parsed.operations as McpConfigBatchMutation["operations"];
      if (origin === "non-loopback") {
        if (
          operations.some(
            (operation) =>
              operation.kind === "remove" ||
              (operation.kind === "upsert" &&
                (hasBrowserGatewayMcpSecretWrite(operation.server) ||
                  (operation.server.type ?? "stdio") === "stdio")),
          )
        ) {
          writeJson(res, 403, {
            ok: false,
            error: "browser_mcp_config_write_requires_loopback",
          });
          return;
        }
      }

      const mutation = {
        ...parsed,
        profile: "ask-agent",
        scope: "ask-agent-global",
        target: {
          kind: "native",
          profile: "ask-agent",
          scope: "ask-agent-global",
        },
      } as McpConfigBatchMutation;
      const run = async (): Promise<void> => {
        if (origin === "non-loopback") {
          const existing = await inspectAskAgentMcpConfigs();
          if (
            operations.some(
              (operation) =>
                operation.kind === "upsert" &&
                existing.some(
                  (config) =>
                    (config.name === operation.server.name ||
                      config.name === operation.renameTo) &&
                    hasBrowserGatewayMcpCredentialRedirect(
                      operation.server,
                      config,
                    ),
                ),
            )
          ) {
            writeJson(res, 403, {
              ok: false,
              error: "browser_mcp_credential_redirect_requires_loopback",
            });
            return;
          }
        }
        const result = await mutateMcpConfigBatch(mutation);
        if (!result.ok) {
          writeJson(res, 200, result);
          return;
        }
        let reconcileError: string | undefined;
        if (result.configSaved) {
          try {
            await this.standaloneMcpRuntime?.refresh?.();
          } catch (error) {
            reconcileError = String(error);
          }
        }
        const configSnapshot =
          await this.buildStandaloneAskAgentMcpConfigSnapshot();
        writeJson(
          res,
          200,
          this.applyAskAgentMcpClientCapabilities(
            {
              ...result,
              configSnapshot,
              ...(reconcileError ? { reconcileError } : {}),
            } satisfies McpConfigMutationResult & {
              reconcileError?: string;
            },
            req,
          ),
        );
      };
      const queued = this.standaloneMcpConfigMutationQueue.then(run, run);
      this.standaloneMcpConfigMutationQueue = queued.then(
        () => undefined,
        () => undefined,
      );
      await queued;
    } catch (error) {
      writeJson(res, 400, {
        ok: false,
        error: error instanceof Error ? error.message : "invalid_json",
      });
    }
  }

  private async handleAskAgentMcpConfigRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (this.standaloneMcpRuntime) {
      const configSnapshot =
        await this.buildStandaloneAskAgentMcpConfigSnapshot();
      writeJson(
        res,
        200,
        this.applyAskAgentMcpClientCapabilities(
          { ok: true, configSnapshot },
          req,
        ),
      );
      return;
    }
    await this.proxyAskAgentMcpConfigRequest(
      req,
      res,
      "/internal/ask-agent/mcp-config",
      "GET",
    );
  }

  private async handleAskAgentMcpConfigServerRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (this.standaloneMcpRuntime) {
      await this.mutateStandaloneAskAgentMcpConfig(req, res);
      return;
    }
    await this.proxyAskAgentMcpConfigRequest(
      req,
      res,
      "/internal/ask-agent/mcp-config/server",
      req.method === "DELETE" ? "DELETE" : "POST",
    );
  }

  private async handleAskAgentMcpConfigOpenRawRequest(
    _req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    writeJson(res, 403, { error: "browser_raw_config_unavailable" });
  }

  private async handleAskAgentMcpStatusRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (this.standaloneMcpRuntime) {
      const configSnapshot =
        await this.buildStandaloneAskAgentMcpConfigSnapshot();
      writeJson(
        res,
        200,
        this.applyAskAgentMcpClientCapabilities(
          {
            ok: true,
            infos: configSnapshot.statusInfos,
            configSnapshot,
          },
          req,
        ),
      );
      return;
    }
    const target = await this.getAskAgentMcpBridgeTarget();
    if (!target) {
      writeJson(res, 200, {
        ok: false,
        infos: [],
        error: "mcp_host_unavailable",
      });
      return;
    }
    try {
      const response = await fetch(
        `${target.url}/internal/ask-agent/mcp-status`,
        {
          headers: { authorization: `Bearer ${target.authToken}` },
        },
      );
      const body = this.applyAskAgentMcpClientCapabilities(
        (await response.json()) as unknown,
        req,
      );
      writeJson(res, response.ok ? 200 : response.status, body);
    } catch (err) {
      writeJson(res, 500, {
        ok: false,
        infos: [],
        error: String(err),
      });
    }
  }

  private async handleAskAgentMcpReauthenticateRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (!this.standaloneMcpRuntime || !this.standaloneMcpOAuthRuntime) {
      writeJson(res, 403, {
        ok: false,
        error: "standalone_mcp_oauth_unavailable",
      });
      return;
    }
    if (this.hasAskAgentWork()) {
      writeJson(res, 409, { ok: false, error: "ask_agent_turn_in_progress" });
      return;
    }
    const controller = new AbortController();
    const onClose = () => controller.abort();
    res.on("close", onClose);
    try {
      const body = (await readJsonBody(req)) as { serverName?: unknown } | null;
      if (
        typeof body?.serverName !== "string" ||
        !/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(body.serverName)
      ) {
        writeJson(res, 400, { ok: false, error: "invalid_server_name" });
        return;
      }
      if (this.hasAskAgentWork()) {
        writeJson(res, 409, { ok: false, error: "desktop_mcp_busy" });
        return;
      }
      this.standaloneMcpLegacyReauth = controller;
      await this.standaloneMcpRuntime.reauthenticateServer(
        body.serverName,
        async (origin) => {
          const signal = controller.signal;
          const approval: ApprovalRequest = {
            kind: "mcp",
            id: `ask-agent-mcp-reauth-${randomUUID()}`,
            command: `Reauthenticate Desktop MCP server "${body.serverName}"?`,
            mcpDetail: `This will open your system browser for ${origin}. Only a successful sign-in will replace this server's Desktop credentials.`,
            mcpServerName: body.serverName as string,
            mcpToolName: "OAuth reauthentication",
            toolOrigin: "mcp",
            mcpChoices: [
              { label: "Reauthenticate", value: "allow-once", isPrimary: true },
              { label: "Cancel", value: "deny", isDanger: true },
            ],
          };
          const decision = this.askAgentController.requestApproval(
            approval,
            signal,
          );
          const response = await this.buildAskAgentResponse();
          await this.publishAskAgentSnapshot(response.snapshot);
          return (await decision).decision === "allow-once";
        },
        controller.signal,
      );
      writeJson(res, 200, { ok: true });
    } catch (error) {
      writeJson(res, 400, { ok: false, error: String(error) });
    } finally {
      res.off("close", onClose);
      if (this.standaloneMcpLegacyReauth === controller)
        this.standaloneMcpLegacyReauth = undefined;
      controller.abort();
      if (!this.shuttingDown) void this.drainAskAgentMessageQueue();
    }
  }

  private async handleAskAgentMcpRefreshRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (this.standaloneMcpRuntime) {
      if (this.hasAskAgentWork()) {
        writeJson(res, 409, { ok: false, error: "desktop_mcp_busy" });
        return;
      }
      await this.standaloneMcpRuntime.refresh?.();
      const configSnapshot =
        await this.buildStandaloneAskAgentMcpConfigSnapshot();
      writeJson(
        res,
        200,
        this.applyAskAgentMcpClientCapabilities(
          {
            ok: true,
            infos: configSnapshot.statusInfos,
            configSnapshot,
          },
          req,
        ),
      );
      return;
    }
    const target = await this.getAskAgentMcpBridgeTarget();
    if (!target) {
      writeJson(res, 200, {
        ok: false,
        infos: [],
        error: "mcp_host_unavailable",
      });
      return;
    }
    try {
      const response = await fetch(
        `${target.url}/internal/ask-agent/mcp-refresh`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${target.authToken}` },
        },
      );
      const body = this.applyAskAgentMcpClientCapabilities(
        (await response.json()) as unknown,
        req,
      );
      writeJson(res, response.ok ? 200 : response.status, body);
    } catch (err) {
      writeJson(res, 500, {
        ok: false,
        infos: [],
        error: String(err),
      });
    }
  }

  private async buildAskAgentDerivedMemoryStatus(): Promise<AskAgentDerivedMemoryStatus> {
    const { sessions, chunkCount } = await this.listAskAgentDerivedSessions();
    const recentSessions = [...sessions]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 5)
      .map((session) => ({
        sessionId: session.sessionId,
        title: session.title,
        messageCount: session.messageCount,
        updatedAt: session.updatedAt,
      }));
    const lastUpdatedAt =
      sessions.length > 0
        ? Math.max(...sessions.map((session) => session.updatedAt))
        : null;

    return {
      sessionSummaryCount: sessions.length,
      chunkSummaryCount: chunkCount,
      totalSummaryCount: sessions.length + chunkCount,
      lastUpdatedAt,
      recentSessions,
    };
  }

  private async handleAskAgentMemoryStatusRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      writeJson(res, 200, {
        ok: true,
        memory: await this.buildAskAgentDerivedMemoryStatus(),
      });
    } catch (err) {
      this.logAskAgentEvent("ask-agent.memory.status", {
        ok: false,
        error: String(err),
      });
      writeJson(res, 500, { error: "internal_error" });
    }
  }

  private async handleAskAgentMemoryClearRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { confirm?: unknown } | null;
      if (body?.confirm !== true) {
        writeJson(res, 400, {
          ok: false,
          error: "confirmation_required",
          message:
            "Confirm before clearing derived Ask Agent memory summaries.",
        });
        return;
      }

      const pendingSummarySessionIds = new Set([
        ...this.askAgentMemorySummaryTimers.keys(),
        ...this.askAgentMemorySummaryControllers.keys(),
      ]);
      for (const sessionId of pendingSummarySessionIds) {
        this.cancelAskAgentMemorySummary(sessionId);
      }
      await this.clearAskAgentDerivedSessions();
      const memory = await this.buildAskAgentDerivedMemoryStatus();
      this.logAskAgentEvent("ask-agent.memory.clear", {
        ok: true,
      });
      writeJson(res, 200, { ok: true, memory });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.memory.clear", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentAutonomousMemoryHealthRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    const health = await this.askAgentAutonomousMemoryRuntime.health();
    writeJson(res, 200, {
      ok: true,
      health: sanitizeAutonomousMemoryHealth(health),
    });
  }

  private async handleAskAgentAutonomousMemoryActivityRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    const health = await this.askAgentAutonomousMemoryRuntime.health();
    if (health.status === "unavailable") {
      writeJson(res, 200, {
        ok: true,
        events: [],
        health: sanitizeAutonomousMemoryHealth(health),
      });
      return;
    }
    const activity = await this.askAgentAutonomousMemoryRuntime.activity({
      scope: "global",
      limit: 50,
    });
    writeJson(res, 200, {
      ok: true,
      ...sanitizeAutonomousMemoryResult(activity),
    });
  }

  private async handleAskAgentAutonomousMemoryQueryRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const parsed = ASK_AGENT_AUTONOMOUS_MEMORY_QUERY_SCHEMA.safeParse(
        await readJsonBody(req),
      );
      if (!parsed.success) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const result = await this.askAgentAutonomousMemoryRuntime.query({
        scope: "global",
        ...parsed.data,
      });
      writeJson(res, 200, {
        ok: true,
        ...sanitizeAutonomousMemoryResult(result),
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.autonomous-memory.query", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 409, {
        error: invalidJson ? "invalid_json" : "memory_unavailable",
      });
    }
  }

  private async handleAskAgentAutonomousMemoryDetailRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const parsed = ASK_AGENT_AUTONOMOUS_MEMORY_DETAIL_SCHEMA.safeParse(
        await readJsonBody(req),
      );
      if (!parsed.success) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const result = await this.askAgentAutonomousMemoryRuntime.detail({
        recordId: parsed.data.recordId,
        scope: "global",
      });
      writeJson(res, 200, {
        ok: true,
        ...sanitizeAutonomousMemoryResult(result),
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.autonomous-memory.detail", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 409, {
        error: invalidJson ? "invalid_json" : "memory_unavailable",
      });
    }
  }

  private async handleAskAgentAutonomousMemoryManageRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const parsed = ASK_AGENT_AUTONOMOUS_MEMORY_MANAGE_SCHEMA.safeParse(
        await readJsonBody(req),
      );
      if (!parsed.success) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const { scope: _scope, nudgeId, ...validated } = parsed.data;
      const sourceEvidence = validated.source_evidence.trim();
      if (!sourceEvidence) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const input: ManageMemoryToolInput = {
        ...validated,
        scope: "global",
        source_evidence: sourceEvidence,
      };
      const result = await this.askAgentAutonomousMemoryRuntime.manageAsUser(
        input,
        {
          observedAt: new Date().toISOString(),
          evidence: sourceEvidence,
        },
      );
      if (
        nudgeId &&
        ["created", "updated", "same-fact", "superseded", "contested"].includes(
          result.result.disposition,
        )
      ) {
        this.askAgentController.dismissMemoryCandidateNudge(nudgeId);
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.autonomous-memory.manage", {
        ok: true,
        operation: input.operation,
        disposition: result.result.disposition,
        auditEventId: result.result.auditEventId,
        fromNudge: Boolean(nudgeId),
      });
      writeJson(res, 200, {
        ok: true,
        result: result.result,
        health: sanitizeAutonomousMemoryHealth(result.health),
        snapshot: response.snapshot,
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.autonomous-memory.manage", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 409, {
        error: invalidJson ? "invalid_json" : "memory_unavailable",
      });
    }
  }

  private async handleAskAgentAutonomousMemoryClearRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const parsed = ASK_AGENT_AUTONOMOUS_MEMORY_CLEAR_SCHEMA.safeParse(
        await readJsonBody(req),
      );
      if (!parsed.success) {
        writeJson(res, 400, { error: "confirmation_required" });
        return;
      }
      const result = await this.askAgentAutonomousMemoryRuntime.clearScope({
        scope: "global",
        observedAt: new Date().toISOString(),
        evidence: "Browser user confirmed clearing global autonomous memory.",
      });
      writeJson(res, 200, {
        ok: true,
        ...sanitizeAutonomousMemoryResult(result),
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.autonomous-memory.clear", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 409, {
        error: invalidJson ? "invalid_json" : "memory_unavailable",
      });
    }
  }

  private async handleAskAgentAutonomousMemoryExportRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const result = await this.askAgentAutonomousMemoryRuntime.exportArchive({
        scope: "global",
      });
      writeJson(res, 200, {
        ok: true,
        ...sanitizeAutonomousMemoryResult(result),
      });
    } catch (err) {
      this.logAskAgentEvent("ask-agent.autonomous-memory.export", {
        ok: false,
        error: String(err),
      });
      writeJson(res, 409, { error: "memory_unavailable" });
    }
  }

  private async handleAskAgentAutonomousMemoryImportRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const parsed = ASK_AGENT_AUTONOMOUS_MEMORY_IMPORT_SCHEMA.safeParse(
        await readJsonBody(req),
      );
      if (!parsed.success) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const result = await this.askAgentAutonomousMemoryRuntime.importArchive(
        parsed.data.archive as MemoryArchiveV1,
        {
          scope: "global",
          observedAt: new Date().toISOString(),
          evidence: "Browser user imported an autonomous-memory archive.",
        },
      );
      writeJson(res, 200, {
        ok: true,
        ...sanitizeAutonomousMemoryResult(result),
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.autonomous-memory.import", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 409, {
        error: invalidJson ? "invalid_json" : "memory_unavailable",
      });
    }
  }

  private async handleAskAgentMemoryProposalRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayAskAgentMemoryProposalRequest | null;
      if (
        !body ||
        (body.tier !== "instructions" &&
          body.tier !== "skill" &&
          body.tier !== "command")
      ) {
        writeJson(res, 400, { error: "invalid_memory_tier" });
        return;
      }
      if (body.skill_directory !== undefined) {
        writeJson(res, 400, { error: "project_skill_directory_unavailable" });
        return;
      }
      const nudgeId = typeof body.nudgeId === "string" ? body.nudgeId : "";
      const approval = await this.askAgentMemoryProposalBridge.propose({
        tier: body.tier,
        scope: body.scope ?? "global",
        operation: body?.operation ?? "add",
        title: typeof body?.title === "string" ? body.title : "Remember this",
        rationale:
          typeof body?.rationale === "string"
            ? body.rationale
            : "User requested a durable Ask Agent memory proposal.",
        content: typeof body?.content === "string" ? body.content : "",
        ...(typeof body?.name === "string" ? { name: body.name } : {}),
        ...(typeof body?.replaces === "string"
          ? { replaces: body.replaces }
          : {}),
      });
      if (nudgeId) {
        this.askAgentController.dismissMemoryCandidateNudge(nudgeId);
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.memory.proposal", {
        ok: true,
        approvalId: approval.id,
        tier: approval.memoryTier ?? null,
        scope: approval.memoryScope ?? null,
        operation: approval.memoryOperation ?? null,
        fromNudge: Boolean(nudgeId),
      });
      writeJson(res, 200, { ok: true, approval, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.memory.proposal", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson
          ? "invalid_json"
          : err instanceof Error
            ? err.message
            : "internal_error",
      });
    }
  }

  private async handleAskAgentMemoryCandidateNudgeDismissRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { id?: unknown } | null;
      if (!body || typeof body.id !== "string") {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      this.askAgentController.dismissMemoryCandidateNudge(body.id);
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.memory.nudge.dismiss", {
        ok: true,
        nudgeId: body.id,
      });
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.memory.nudge.dismiss", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentMemoryApprovalRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as Omit<DecisionMessage, "type">;
      if (
        !body ||
        typeof body.id !== "string" ||
        typeof body.decision !== "string"
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const result = await this.askAgentMemoryProposalBridge.submitDecision({
        type: "decision",
        ...body,
      });
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.memory.approval", {
        ok: true,
        status: result.status,
        tier: result.tier,
        scope: result.scope,
        operation: result.operation,
      });
      writeJson(res, 200, { ok: true, result, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.memory.approval", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson
          ? "invalid_json"
          : err instanceof Error
            ? err.message
            : "internal_error",
      });
    }
  }

  private async handleAskAgentApprovalRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as Omit<DecisionMessage, "type">;
      if (
        !body ||
        typeof body.id !== "string" ||
        typeof body.decision !== "string"
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const pendingCommand = this.askAgentController.getPendingApproval();
      if (
        pendingCommand?.id === body.id &&
        pendingCommand.kind === "command" &&
        pendingCommand.id.startsWith(ASK_AGENT_COMMAND_APPROVAL_PREFIX) &&
        pendingCommand.commandSandbox?.unsandboxed === true &&
        body.decision !== "reject" &&
        !isFromThisMachine(req)
      ) {
        // Running outside the sandbox is approved only at the computer
        // itself; other devices can still reject.
        writeJson(res, 403, {
          error: "unsandboxed_command_requires_this_machine",
          message:
            "Approve running this command outside the sandbox on the computer running AgentLink. From here you can only reject it.",
        });
        return;
      }
      const thisMachineOnly =
        pendingCommand?.id === body.id
          ? this.askAgentThisMachineOnlyApprovals.get(pendingCommand.id)
          : undefined;
      if (
        thisMachineOnly &&
        body.decision !== "reject" &&
        !isFromThisMachine(req)
      ) {
        writeJson(res, 403, thisMachineOnly);
        return;
      }
      if (
        pendingCommand?.id === body.id &&
        pendingCommand.kind === "network" &&
        pendingCommand.id.startsWith(ASK_AGENT_NETWORK_APPROVAL_PREFIX) &&
        body.decision.startsWith("allow-") &&
        body.decision !== "allow-once" &&
        !isFromThisMachine(req)
      ) {
        writeJson(res, 403, {
          error: "destination_rules_require_this_machine",
          message:
            "Save destination rules from AgentLink Desktop or a browser on the same computer, or choose Allow Once.",
        });
        return;
      }
      if (
        pendingCommand?.id === body.id &&
        pendingCommand.kind === "command" &&
        pendingCommand.id.startsWith(ASK_AGENT_COMMAND_APPROVAL_PREFIX)
      ) {
        const savedRules = (Array.isArray(body.rules) ? body.rules : []).filter(
          (rule) => rule?.scope !== "skip" && rule?.mode !== "skip",
        );
        if (
          Array.isArray(body.rules) &&
          !body.rules.every(isAskAgentCardRuleEntry)
        ) {
          writeJson(res, 400, { error: "invalid_command_rules" });
          return;
        }
        // Saved rules widen what later runs without a card, so only this
        // machine can add them. Remote clients can still Run once.
        if (savedRules.length > 0 && !isFromThisMachine(req)) {
          writeJson(res, 403, {
            error: "command_rules_require_this_machine",
            message:
              "Save command rules from AgentLink Desktop or a browser on the same computer, or choose Run.",
          });
          return;
        }
      }
      let globalRuleSaved = false;
      if (this.standaloneMcpPolicyApprovalsInFlight.has(body.id)) {
        writeJson(res, 409, { error: "mcp_approval_save_in_progress" });
        return;
      }
      if (
        this.standaloneMcpRuntime &&
        (body.decision === "always-tool-global" ||
          body.decision === "always-server-global")
      ) {
        const pending = this.askAgentController.getPendingApproval();
        if (!pending || pending.id !== body.id) {
          writeJson(res, 404, { error: "approval_not_found" });
          return;
        }
        if (
          pending.kind !== "mcp" ||
          !pending.mcpServerName ||
          !pending.mcpToolName ||
          !pending.mcpChoices?.some((choice) => choice.value === body.decision)
        ) {
          writeJson(res, 400, { error: "invalid_mcp_approval_decision" });
          return;
        }
        if (
          classifyBrowserGatewayClientOrigin(req.socket.remoteAddress) !==
          "loopback"
        ) {
          writeJson(res, 403, {
            error: "mcp_global_approval_requires_loopback",
            message:
              "Save shared Global rules in Desktop or a local browser, or choose Session for this remote conversation.",
          });
          return;
        }
        this.standaloneMcpPolicyApprovalsInFlight.add(body.id);
        try {
          await persistStandaloneMcpGlobalApproval({
            serverName: pending.mcpServerName,
            bareToolName: pending.mcpToolName,
            target:
              body.decision === "always-server-global" ? "server" : "tool",
          });
          globalRuleSaved = true;
        } catch (error) {
          const code = error instanceof Error ? error.message : "";
          const serverNotShared =
            code === "mcp_global_approval_server_not_shared";
          const desktopUpdateFailed =
            code === "mcp_global_approval_desktop_override_save_failed";
          writeJson(res, serverNotShared ? 409 : 500, {
            error:
              serverNotShared || desktopUpdateFailed
                ? code
                : "mcp_approval_save_failed",
            ruleSaved: desktopUpdateFailed,
            message: serverNotShared
              ? "This server is only configured in Desktop. Add its connection to ~/.agentlink/mcp.json before sharing a Global rule, or choose Session."
              : desktopUpdateFailed
                ? "The Global rule was saved, but Desktop's policy override could not be updated. No tool was allowed; retry to finish the Desktop update."
                : "Could not save the Global MCP rule. No tool was allowed; retry or allow once.",
          });
          return;
        } finally {
          this.standaloneMcpPolicyApprovalsInFlight.delete(body.id);
        }
      }
      const request = this.askAgentController.submitApproval({
        type: "decision",
        ...body,
      });
      if (!request) {
        if (globalRuleSaved) {
          const response = await this.buildAskAgentResponse();
          writeJson(res, 200, {
            ok: true,
            ruleSaved: true,
            approvalExpired: true,
            message:
              "Global MCP rule saved. The approval expired or the turn stopped, so no tool was run.",
            snapshot: response.snapshot,
          });
        } else {
          writeJson(res, 404, { error: "approval_not_found" });
        }
        return;
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.approval", {
        ok: true,
        approvalId: body.id,
        kind: request.kind,
        decision: body.decision,
      });
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.approval", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentReadGrantsRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    writeJson(res, 200, {
      ok: true,
      grants: this.askAgentSessionStore.getReadGrants(),
    });
  }

  private async handleAskAgentReadGrantAddRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      // Grants widen what the agent can reach on this machine, so only
      // Desktop or a browser on the same machine can add them. Paired LAN
      // and phone clients can still revoke.
      if (
        classifyBrowserGatewayClientOrigin(req.socket.remoteAddress) !==
        "loopback"
      ) {
        writeJson(res, 403, {
          ok: false,
          error: "grant_requires_this_machine",
          message:
            "Grant folders from AgentLink Desktop or a browser on the same computer.",
        });
        return;
      }
      const body = (await readJsonBody(req)) as {
        path?: unknown;
        confirm?: unknown;
        access?: unknown;
      } | null;
      const requestedPath =
        typeof body?.path === "string" ? body.path.trim() : "";
      const access =
        body?.access === undefined || body.access === "read"
          ? ("read" as const)
          : body.access === "commands" || body.access === "read_commands"
            ? body.access
            : null;
      if (!access) {
        writeJson(res, 400, { ok: false, error: "invalid_access" });
        return;
      }
      if (!requestedPath || body?.confirm !== true) {
        writeJson(res, 400, {
          ok: false,
          error: "confirmation_required",
          message:
            "Confirm a local file or directory path before granting Ask Agent read access.",
        });
        return;
      }
      const added = await this.addAskAgentGrant(requestedPath, access);
      if (!added.ok) {
        writeJson(res, added.status, {
          ok: false,
          error: added.error,
          ...(added.message ? { message: added.message } : {}),
        });
        return;
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, {
        ok: true,
        grants: added.grants,
        snapshot: response.snapshot,
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  /**
   * Open the active chat's scratch folder in Finder (or the Linux file
   * manager). Only from this computer: it opens a window here.
   */
  private async handleAskAgentScratchFolderOpenRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (!isFromThisMachine(req)) {
      writeJson(res, 403, {
        ok: false,
        error: "open_requires_this_machine",
        message: "The scratch folder can only be opened on this computer.",
      });
      return;
    }
    const opener =
      process.platform === "darwin"
        ? "open"
        : process.platform === "linux"
          ? "xdg-open"
          : undefined;
    if (!opener || (await this.askAgentSandbox?.isAvailable()) !== true) {
      writeJson(res, 409, {
        ok: false,
        error: "scratch_folder_unavailable",
        message: "This computer has no Ask Agent scratch folder.",
      });
      return;
    }
    try {
      const folder = this.askAgentSandbox!.workDirectory(
        this.askAgentSessionStore.getActiveSessionId(),
      );
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      await new Promise<void>((resolve, reject) => {
        execFile(opener, [folder], (error) =>
          error ? reject(error) : resolve(),
        );
      });
      writeJson(res, 200, { ok: true, path: folder });
    } catch (error) {
      writeJson(res, 500, {
        ok: false,
        error: "open_failed",
        message: String(error),
      });
    }
  }

  /**
   * Check and, unless `dryRun`, add an Ask Agent grant. Shared by the
   * access panel (typed paths) and request_folder_access (approved cards),
   * so both apply the same rules. The caller publishes the snapshot.
   */
  private async addAskAgentGrant(
    requestedPath: string,
    access: "read" | "read_commands" | "commands",
    options: {
      readonly dryRun?: boolean;
      /** Refuse (`path_changed`) unless the path still resolves here. */
      readonly expectedRealPath?: string;
      /** Refuse (`cancelled`) if aborted before the grant is stored. */
      readonly signal?: AbortSignal;
      /** For commands grants: apply file edits there without a card. */
      readonly editsWithoutAsking?: boolean;
    } = {},
  ): Promise<
    | {
        readonly ok: true;
        readonly realPath: string;
        readonly grants: ReturnType<BrowserGatewayHelper["listAskAgentGrants"]>;
      }
    | {
        readonly ok: false;
        readonly status: number;
        readonly error: string;
        readonly message?: string;
      }
  > {
    const expandedPath = expandHomePath(requestedPath);
    if (!path.isAbsolute(expandedPath)) {
      return {
        ok: false,
        status: 400,
        error: "path_not_absolute",
        message: "Enter a full path, for example ~/projects/app.",
      };
    }
    const resolvedPath = path.resolve(expandedPath);
    const stat = await fs.stat(resolvedPath).catch(() => null);
    if (!stat || (!stat.isFile() && !stat.isDirectory())) {
      return {
        ok: false,
        status: 404,
        error: "path_not_found",
        message: `${resolvedPath} does not exist. Create it first, then grant it.`,
      };
    }
    const runsCommands = access !== "read";
    if (runsCommands && (await this.askAgentSandbox?.isAvailable()) !== true) {
      return {
        ok: false,
        status: 409,
        error: "commands_unavailable",
        message:
          "Commands need the command sandbox, which is not available on this computer.",
      };
    }
    if (runsCommands && !stat.isDirectory()) {
      return {
        ok: false,
        status: 400,
        error: "commands_grant_requires_directory",
        message: "Commands can only be granted for a folder.",
      };
    }
    const realPath = await fs.realpath(resolvedPath);
    if (
      options.expectedRealPath !== undefined &&
      realPath !== options.expectedRealPath
    ) {
      return {
        ok: false,
        status: 409,
        error: "path_changed",
        message: "The folder's location changed while the card was open.",
      };
    }
    const homeRealPath = await fs
      .realpath(os.homedir())
      .catch(() => os.homedir());
    if (
      runsCommands &&
      (realPath === path.parse(realPath).root || realPath === homeRealPath)
    ) {
      return {
        ok: false,
        status: 400,
        error: "commands_grant_too_broad",
        message:
          "Grant commands for a project folder, not your whole disk or home folder.",
      };
    }
    if (access === "commands") {
      // The sandbox protects Git metadata and agent instruction files only
      // at the top of the folder, so repositories inside it would not be.
      // Read-only commands cannot write inside the folder at all, so a
      // folder of repositories can be granted that way instead.
      const nested = await findNestedRepository(realPath);
      if (nested) {
        return {
          ok: false,
          status: 400,
          error: "commands_grant_contains_repositories",
          message:
            nested === "too_large"
              ? "This folder is too large to check for other repositories. Grant commands for a single project folder."
              : `This folder contains another repository (${path.dirname(nested)}). Grant commands for that repository's folder instead, or grant read-only commands (read_commands) for this folder to inspect its repositories without changing them.`,
        };
      }
    }
    if (options.dryRun) {
      return { ok: true, realPath, grants: this.listAskAgentGrants() };
    }
    if (options.signal?.aborted) {
      return {
        ok: false,
        status: 409,
        error: "cancelled",
        message: "The turn was stopped before access was granted.",
      };
    }
    const grant = {
      id: `ask-agent-read-grant-${randomUUID()}`,
      createdAt: Date.now(),
      rootPath: realPath,
      label: path.basename(realPath) || realPath,
      kind: stat.isDirectory() ? ("directory" as const) : ("file" as const),
      access,
      ...(access === "commands" && options.editsWithoutAsking
        ? { editsWithoutAsking: true }
        : {}),
    };
    const replaced = this.askAgentSessionStore
      .getReadGrants()
      .find((candidate) => candidate.rootPath === realPath);
    const grants = this.askAgentSessionStore.addReadGrant(grant);
    const replacedRanCommands =
      replaced?.access === "commands" || replaced?.access === "read_commands";
    if (replacedRanCommands && replaced.access !== access) {
      if (access === "read") {
        await this.revokeAskAgentCommandRootIfUncovered(realPath);
      } else {
        // Still a command root, but launchers made for the old access must
        // not be reused, and commands running with them are stopped.
        await this.askAgentSandbox
          ?.revokeCommandRoot(realPath)
          .catch((error: unknown) =>
            logHelper(`ask-agent command grant change: ${String(error)}`),
          );
      }
    }
    this.logAskAgentEvent("ask-agent.read-grant.add", {
      ok: true,
      grantId: grant.id,
      kind: grant.kind,
      access,
    });
    return { ok: true, realPath, grants };
  }

  private listAskAgentGrants() {
    return this.askAgentSessionStore.getReadGrants();
  }

  /**
   * Turn Approve for Me on or off for Ask Agent commands in granted folders.
   * Turning it on widens what runs without asking, so only this machine can;
   * any signed-in client can turn it off.
   */
  private async handleAskAgentCommandPolicyRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        approveForMe?: unknown;
      } | null;
      if (typeof body?.approveForMe !== "boolean") {
        writeJson(res, 400, { ok: false, error: "invalid_request" });
        return;
      }
      if (
        body.approveForMe &&
        classifyBrowserGatewayClientOrigin(req.socket.remoteAddress) !==
          "loopback"
      ) {
        writeJson(res, 403, {
          ok: false,
          error: "command_policy_requires_this_machine",
          message:
            "Turn on Approve for Me from AgentLink Desktop or a browser on the same computer.",
        });
        return;
      }
      await this.askAgentCommandPolicy.setApproveForMe(body.approveForMe);
      await this.publishAskAgentCommandPolicy();
      if (body.approveForMe) await this.applyApproveForMeToPendingApproval();
      this.logAskAgentEvent("ask-agent.command-policy", {
        ok: true,
        approveForMe: body.approveForMe,
      });
      const response = await this.buildAskAgentResponse();
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  /** Remove a saved command rule. Narrowing access works from any client. */
  private async handleAskAgentCommandRuleRemoveRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { id?: unknown } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      if (!id || !(await this.askAgentCommandPolicy.removeRule(id))) {
        writeJson(res, 404, { ok: false, error: "command_rule_not_found" });
        return;
      }
      await this.publishAskAgentCommandPolicy();
      this.logAskAgentEvent("ask-agent.command-rule.remove", { ok: true });
      const response = await this.buildAskAgentResponse();
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentReadGrantRevokeRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { id?: unknown } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      const revoked = this.askAgentSessionStore
        .getReadGrants()
        .find((grant) => grant.id === id);
      if (!id || !this.askAgentSessionStore.removeReadGrant(id)) {
        writeJson(res, 404, { ok: false, error: "read_grant_not_found" });
        return;
      }
      if (
        revoked?.access === "commands" ||
        revoked?.access === "read_commands"
      ) {
        await this.revokeAskAgentCommandRootIfUncovered(revoked.rootPath);
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.read-grant.revoke", {
        ok: true,
        grantId: id,
      });
      writeJson(res, 200, {
        ok: true,
        grants: this.askAgentSessionStore.getReadGrants(),
        snapshot: response.snapshot,
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  /**
   * Turn edits without asking on or off for a folder granted for commands.
   * Any signed-in client may: every client can already approve each edit
   * card, and instruction files still ask and stay this-machine-only.
   */
  private async handleAskAgentReadGrantEditsRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        id?: unknown;
        enabled?: unknown;
      } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      if (!id || typeof body?.enabled !== "boolean") {
        writeJson(res, 400, { ok: false, error: "invalid_request" });
        return;
      }
      if (
        !this.askAgentSessionStore.setReadGrantEditsWithoutAsking(
          id,
          body.enabled,
        )
      ) {
        writeJson(res, 404, { ok: false, error: "read_grant_not_found" });
        return;
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.read-grant.edits", {
        ok: true,
        enabled: body.enabled,
      });
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentProjectHandoffTargetsRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      writeJson(res, 200, {
        ok: true,
        targets: await this.getAskAgentProjectHandoffTargets(),
      });
    } catch (err) {
      this.logAskAgentEvent("ask-agent.project-handoff.targets", {
        ok: false,
        error: String(err),
      });
      writeJson(res, 500, { error: "internal_error" });
    }
  }

  private async handleAskAgentProjectHandoffProposeRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        targetInstanceId?: unknown;
        instruction?: unknown;
        mode?: unknown;
      } | null;
      const targetInstanceId =
        typeof body?.targetInstanceId === "string"
          ? body.targetInstanceId.trim()
          : "";
      const instruction =
        typeof body?.instruction === "string" ? body.instruction.trim() : "";
      const mode = typeof body?.mode === "string" ? body.mode.trim() : "code";
      if (!targetInstanceId || !instruction) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const targets = await this.getAskAgentProjectHandoffTargets();
      const target = targets.find(
        (candidate) => candidate.instanceId === targetInstanceId,
      );
      if (!target) {
        writeJson(res, 404, { error: "target_instance_not_available" });
        return;
      }
      const now = Date.now();
      const handoff = this.askAgentSessionStore.proposeProjectHandoff({
        id: `ask-agent-project-handoff-${randomUUID()}`,
        sessionId: this.askAgentSessionStore.getActiveSessionId(),
        createdAt: now,
        targetInstanceId: target.instanceId,
        targetWorkspaceName: target.workspaceName,
        targetWorkspacePath: target.workspacePath,
        mode: mode || "code",
        instruction,
      });
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.project-handoff.propose", {
        ok: true,
        handoffId: handoff.id,
        targetInstanceId: target.instanceId,
        instructionChars: instruction.length,
        mode: handoff.mode,
      });
      writeJson(res, 200, { ok: true, handoff, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.project-handoff.propose", {
        ok: false,
        error: invalidJson ? "invalid_json" : String(err),
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentProjectHandoffCancelRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { id?: unknown } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      if (!id || !this.askAgentSessionStore.cancelProjectHandoff(id)) {
        writeJson(res, 404, { error: "project_handoff_not_found" });
        return;
      }
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      this.logAskAgentEvent("ask-agent.project-handoff.cancel", {
        ok: true,
        handoffId: id,
      });
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentProjectHandoffApproveRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { id?: unknown } | null;
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      const handoff = id
        ? this.askAgentSessionStore.markProjectHandoffLaunching(id)
        : null;
      if (!handoff || handoff.status !== "launching") {
        writeJson(res, 404, { error: "project_handoff_not_found" });
        return;
      }

      let response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      try {
        const result = await this.launchAskAgentProjectHandoff(handoff);
        this.askAgentSessionStore.completeProjectHandoff(handoff.id);
        response = await this.buildAskAgentResponse();
        await this.publishAskAgentSnapshot(response.snapshot);
        this.logAskAgentEvent("ask-agent.project-handoff.approve", {
          ok: true,
          handoffId: handoff.id,
          targetInstanceId: handoff.targetInstanceId,
          targetSessionId: result.sessionId,
        });
        writeJson(res, 200, {
          ok: true,
          result,
          snapshot: response.snapshot,
        });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        this.askAgentSessionStore.failProjectHandoff(handoff.id, error);
        response = await this.buildAskAgentResponse();
        await this.publishAskAgentSnapshot(response.snapshot);
        this.logAskAgentEvent("ask-agent.project-handoff.approve", {
          ok: false,
          handoffId: handoff.id,
          targetInstanceId: handoff.targetInstanceId,
          error,
        });
        writeJson(res, 502, {
          ok: false,
          error: "project_handoff_launch_failed",
          message: error,
          snapshot: response.snapshot,
        });
      }
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async getAskAgentProjectHandoffTargets(): Promise<
    AskAgentProjectHandoffTarget[]
  > {
    const instances = await listHealthyBrowserGatewayInstances();
    const enriched = await this.buildInstanceListItems(instances);
    return enriched.map((instance) => ({
      instanceId: instance.instanceId,
      workspaceName: instance.workspaceName,
      workspacePath: instance.workspacePath,
      url: instance.url,
      ...(instance.status ? { status: instance.status } : {}),
    }));
  }

  private async launchAskAgentProjectHandoff(
    handoff: BrowserGatewayAskAgentProjectHandoff,
  ): Promise<{ sessionId?: string }> {
    const instances = await listHealthyBrowserGatewayInstances();
    const target = instances.find(
      (instance) => instance.instanceId === handoff.targetInstanceId,
    );
    if (!target) {
      throw new Error("target_instance_not_available");
    }

    const newSessionResponse = await fetch(`${target.url}/api/session/new`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${target.authToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode: handoff.mode }),
    });
    if (!newSessionResponse.ok) {
      throw new Error(
        `target_session_create_failed:${newSessionResponse.status}`,
      );
    }
    const newSessionBody = (await newSessionResponse
      .json()
      .catch(() => ({}))) as {
      snapshot?: {
        session?: {
          foreground?: { sessionId?: unknown } | null;
        };
      };
    };
    const sessionId =
      typeof newSessionBody.snapshot?.session?.foreground?.sessionId ===
      "string"
        ? newSessionBody.snapshot.session.foreground.sessionId
        : undefined;

    const sendResponse = await fetch(`${target.url}/api/send`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${target.authToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        text: handoff.instruction,
        ...(sessionId ? { sessionId } : {}),
      }),
    });
    if (!sendResponse.ok) {
      throw new Error(`target_send_failed:${sendResponse.status}`);
    }
    return { sessionId };
  }

  private async handleAskAgentUiLogRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        event?: unknown;
        fields?: unknown;
      } | null;
      const event = typeof body?.event === "string" ? body.event.trim() : "";
      if (!event) {
        writeJson(res, 400, { error: "invalid_event" });
        return;
      }
      const fields =
        body?.fields && typeof body.fields === "object"
          ? this.sanitizeAskAgentLogFields(
              body.fields as Record<string, unknown>,
            )
          : {};
      this.logAskAgentEvent(`browser.${event}`, fields);
      writeJson(res, 200, { ok: true });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private sanitizeAskAgentLogFields(
    fields: Record<string, unknown>,
  ): Record<string, string | number | boolean | null> {
    const sanitized: Record<string, string | number | boolean | null> = {};
    const blockedKeys = new Set([
      "text",
      "prompt",
      "content",
      "message",
      "input",
      "body",
      "bearerToken",
      "token",
      "authorization",
    ]);
    for (const [key, value] of Object.entries(fields).slice(
      0,
      ASK_AGENT_LOG_FIELD_LIMIT,
    )) {
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(key)) continue;
      if (blockedKeys.has(key)) continue;
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean" ||
        value === null
      ) {
        sanitized[key] =
          typeof value === "string" && value.length > 256
            ? `${value.slice(0, 256)}…`
            : value;
      }
    }
    return sanitized;
  }

  private logAskAgentEvent(
    event: string,
    fields: Record<string, string | number | boolean | null | undefined> = {},
  ): void {
    const entry = {
      ts: new Date().toISOString(),
      event,
      pid: process.pid,
      ...fields,
    };
    try {
      fsSync.mkdirSync(path.dirname(this.askAgentLogPath), {
        recursive: true,
      });
      fsSync.appendFileSync(
        this.askAgentLogPath,
        `${JSON.stringify(entry)}\n`,
        "utf-8",
      );
    } catch (err) {
      logHelper(
        `ask-agent log write failed error=${JSON.stringify(String(err))}`,
      );
    }
  }

  private async handleAskAgentModelRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        model?: unknown;
        instanceId?: unknown;
      } | null;
      const model = typeof body?.model === "string" ? body.model.trim() : "";
      const requestedOwnerId =
        typeof body?.instanceId === "string" ? body.instanceId.trim() : "";
      this.applyModelCatalogForOwner(requestedOwnerId || undefined);
      if (!model || !this.askAgentSessionStore.setModel(model)) {
        this.logAskAgentEvent("ask-agent.model", {
          model: model || null,
          ok: false,
          error: "invalid_model",
        });
        writeJson(res, 400, { error: "invalid_model" });
        return;
      }
      await this.askAgentPreferencesStore.update({
        ...this.askAgentSessionStore.getPreferencesSnapshot(),
        modelOwnerId: this.askAgentModelOwnerId,
      });
      logHelper(`ask-agent model selected model=${model}`);
      this.logAskAgentEvent("ask-agent.model", { model, ok: true });
      const now = Date.now();
      const response = this.buildAskAgentSnapshotResponse(
        now,
        await this.resolveInitialTheme(null),
      );
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.model", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  /**
   * Codex OAuth for Ask Agent dictation: the shared Keychain pool when present,
   * otherwise the Codex OAuth credential leased by the model-catalog owner.
   */
  private async resolveAskAgentTranscriptionAuth(): Promise<{
    provider: CodexCredentialProvider<SharedCodexOAuthContext>;
    context: SharedCodexOAuthContext;
  } | null> {
    const context = {
      sessionId: this.askAgentSessionStore.getActiveSessionId(),
    };
    if (this.sharedCodexOAuth) {
      const provider = this.sharedCodexOAuth.provider;
      try {
        const auth = await provider.resolveAuth({
          context,
          modelId: CODEX_TRANSCRIPTION_CREDENTIAL_MODEL_ID,
          purpose: "transcription",
        });
        if (auth?.method === "oauth") return { provider, context };
      } catch (error) {
        logHelper(
          `[voice-input] Shared Codex credential lookup unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const snapshot = this.getModelCatalogSnapshot(this.askAgentModelOwnerId);
    if (!snapshot) return null;
    const credential = this.modelCredentialCache.getCredential({
      grantedByOwnerId: snapshot.publishedByOwnerId,
      grantedByOwnerGenerationId: snapshot.publishedByOwnerGenerationId,
      providerId: BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID,
      modelScope: BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE,
      now: Date.now(),
    });
    if (credential?.method !== "oauth") return null;
    const leased: CodexResolvedAuth = {
      method: "oauth",
      bearerToken: credential.bearerToken,
      accountId: credential.accountId,
      canRefresh: false,
    };
    return { provider: { resolveAuth: async () => leased }, context };
  }

  private async handleAskAgentVoiceInputRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    const auth = await this.resolveAskAgentTranscriptionAuth();
    writeJson(
      res,
      200,
      (auth
        ? // The helper has no VS Code settings, so Ask Agent uses defaults.
          { available: true, preferences: DEFAULT_VOICE_INPUT_PREFERENCES }
        : {
            available: false,
            hidden: true,
            reason:
              "Sign in with a ChatGPT/Codex subscription to use voice input.",
          }) satisfies VoiceInputAvailabilityResponse,
    );
  }

  private async handleAskAgentTranscribeRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let decoded: ReturnType<typeof decodeVoiceTranscribeBody>;
    try {
      decoded = decodeVoiceTranscribeBody(await readJsonBody(req));
    } catch {
      writeJson(res, 400, { error: "invalid_json" });
      return;
    }
    if (!decoded.ok) {
      writeJson(res, decoded.status, { error: decoded.error });
      return;
    }
    const auth = await this.resolveAskAgentTranscriptionAuth();
    if (!auth) {
      writeJson(res, 200, {
        ok: false,
        error: "Sign in with a ChatGPT/Codex subscription to use voice input.",
      } satisfies VoiceTranscribeResponse);
      return;
    }
    const started = Date.now();
    try {
      const result = await transcribeCodexAudio({
        credentialProvider: auth.provider,
        context: auth.context,
        audio: decoded.audio,
        fetch: agentLinkTranscriptionFetch,
      });
      this.logAskAgentEvent("ask-agent.transcribe", {
        ok: true,
        bytes: decoded.audio.data.byteLength,
        durationMs: Date.now() - started,
      });
      writeJson(res, 200, {
        ok: true,
        text: result.text,
      } satisfies VoiceTranscribeResponse);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logAskAgentEvent("ask-agent.transcribe", {
        ok: false,
        error: (err as { code?: string } | null)?.code ?? "internal_error",
      });
      writeJson(res, 200, {
        ok: false,
        error: message,
      } satisfies VoiceTranscribeResponse);
    }
  }

  private async handleAskAgentThinkingRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as { effort?: unknown } | null;
      const effort = typeof body?.effort === "string" ? body.effort.trim() : "";
      if (
        !isCoreReasoningEffort(effort) ||
        !this.askAgentSessionStore.setReasoningEffort(effort)
      ) {
        this.logAskAgentEvent("ask-agent.thinking", {
          effort: effort || null,
          ok: false,
          error: "invalid_reasoning_effort",
        });
        writeJson(res, 400, { error: "invalid_reasoning_effort" });
        return;
      }
      await this.askAgentPreferencesStore.update(
        this.askAgentSessionStore.getPreferencesSnapshot(),
      );
      logHelper(`ask-agent reasoning selected effort=${effort}`);
      this.logAskAgentEvent("ask-agent.thinking", { effort, ok: true });
      const now = Date.now();
      const response = this.buildAskAgentSnapshotResponse(
        now,
        await this.resolveInitialTheme(null),
      );
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.thinking", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private disposeAskAgentConversationState(sessionId: string): void {
    this.askAgentConversationStates.get(sessionId)?.dispose();
    this.askAgentConversationStates.delete(sessionId);
  }

  private async runAskAgentModelTurn(params: {
    modelContext: AskAgentModelExecutionContext;
    assistantMessageId: string;
    transcriptMessages: ChatMessage[];
    memoryContext?: string;
    memoryDisclosure?: ChatMessage["memoryDisclosure"];
    initialToolMessages?: readonly CoreModelMessage[];
    theme: BrowserGatewayThemeSnapshot;
    signal: AbortSignal;
    /** The controller turn, retargeted when a queued message interjects. */
    turn: AskAgentControllerTurn;
  }): Promise<AskAgentToolLoopResult> {
    const profileSnapshot = this.getModelCatalogSnapshot(
      params.modelContext.modelOwnerId,
    );
    const resolveModelPromptProfile = (model: string) => {
      if (model === params.modelContext.model) {
        return params.modelContext.promptProfile.profile;
      }
      return (
        profileSnapshot
          ? this.resolvePromptProfileFromSnapshot(
              profileSnapshot,
              model,
              params.modelContext.providerId,
            )
          : resolvePromptProfile({
              providerId: params.modelContext.providerId,
              modelId: model,
            })
      ).profile;
    };
    const conversationId = this.askAgentSessionStore.getActiveSessionId();
    let conversationState = this.askAgentConversationStates.get(conversationId);
    if (!conversationState) {
      while (this.askAgentConversationStates.size >= 100) {
        const oldestSessionId = this.askAgentConversationStates
          .keys()
          .next().value;
        if (!oldestSessionId) break;
        this.disposeAskAgentConversationState(oldestSessionId);
      }
      conversationState = new ResponsesConversationState();
      this.askAgentConversationStates.set(conversationId, conversationState);
    }
    const codexRouting = {
      sessionId: conversationId,
      turnState: new CodexTurnState(),
      conversationState,
    };
    try {
      const completeWithToolCalls =
        this.askAgentModelClient.completeWithToolCalls?.bind(
          this.askAgentModelClient,
        );
      const buildTurnSnapshot = () =>
        this.askAgentController.projectState({
          now: Date.now(),
          theme: params.theme,
          modelCredentialStatus: this.getAskAgentModelCredentialStatus(
            Date.now(),
            params.modelContext.ownerId,
          ),
          approval: this.askAgentController.getPendingApproval(),
          memoryCandidateNudge:
            this.askAgentController.getMemoryCandidateNudge(),
        }).snapshot;
      const scheduleTurnSnapshot = () => {
        void this.askAgentController
          .scheduleProjectedSnapshot(buildTurnSnapshot)
          .catch((error) => {
            logHelper(`ask-agent scheduled snapshot failed: ${error}`);
          });
      };
      const publishTurnSnapshot = async () => {
        await this.askAgentController.publishProjectedSnapshot(
          buildTurnSnapshot,
        );
      };

      const preparedWebAccess = await this.prepareAskAgentWebAccess(
        params.modelContext,
        params.assistantMessageId,
        params.signal,
      );
      // One catalog for this turn's prompt and its skill/rule tools. Only the
      // tool-calling path can use them.
      const instructionSnapshot = completeWithToolCalls
        ? await this.askAgentInstructions.snapshot().catch((error: unknown) => {
            logHelper(`ask-agent instructions unavailable: ${String(error)}`);
            return undefined;
          })
        : undefined;
      const sandboxTools =
        completeWithToolCalls &&
        (await this.askAgentSandbox?.isAvailable()) === true;
      const commandRoots = sandboxTools
        ? await this.askAgentCommandRoots()
        : [];
      const readOnlyCommandRoots = sandboxTools
        ? await this.askAgentReadOnlyCommandRoots()
        : [];
      const hasWritableCommandRoot = commandRoots.some(
        (root) => !readOnlyCommandRoots.includes(root),
      );
      const additionalInstructions =
        [
          instructionSnapshot?.prompt,
          sandboxTools ? ASK_AGENT_SANDBOX_PROMPT : undefined,
          sandboxTools
            ? askAgentCommandFoldersPrompt(
                commandRoots,
                process.platform,
                readOnlyCommandRoots,
              )
            : undefined,
        ]
          .filter((part): part is string => Boolean(part))
          .join("\n\n") || undefined;
      if (sandboxTools) {
        await this.syncAskAgentSandboxInputs(
          this.askAgentSessionStore.getActiveSessionId(),
        );
      }
      const nativeToolDisclosure = createNativeToolDisclosureSnapshot([
        ...ASK_AGENT_SAFE_PROJECTLESS_TOOLS,
        ...(sandboxTools ? [ASK_AGENT_FOLDER_ACCESS_TOOL] : []),
        // apply_diff and background command control need a granted folder;
        // apply_diff only one that can be edited.
        ...(sandboxTools
          ? ASK_AGENT_SANDBOX_TOOLS.filter((tool) =>
              tool.name === "apply_diff"
                ? hasWritableCommandRoot
                : commandRoots.length > 0 ||
                  !(
                    ASK_AGENT_GRANTED_FOLDER_TOOL_NAMES as readonly string[]
                  ).includes(tool.name),
            )
          : []),
        ...(instructionSnapshot
          ? (this.askAgentInstructions.toolDefinitions(
              instructionSnapshot,
            ) as unknown as CoreModelToolDefinition[])
          : []),
        ...preparedWebAccess.tools,
        ...ASK_AGENT_NATIVE_DISCLOSURE_BRIDGE_TOOLS,
      ]);
      const modelTranscriptMessages =
        this.askAgentSessionStore.getModelTranscriptMessages(
          params.assistantMessageId,
        );
      const memoryContextBeforeIndex = findAskAgentMemoryAnchor(
        modelTranscriptMessages,
      );

      if (!completeWithToolCalls) {
        const assistantText = await this.askAgentModelClient.complete({
          codexRouting,
          credential: params.modelContext.credential,
          providerId: params.modelContext.providerId,
          openAiCompatibleRuntimeProfile:
            params.modelContext.openAiCompatibleRuntimeProfile,
          model: params.modelContext.model,
          promptProfile: params.modelContext.promptProfile.profile,
          resolvePromptProfile: resolveModelPromptProfile,
          reasoningEffort: this.askAgentSessionStore.getReasoningEffort(),
          messages: [],
          memoryContext: params.memoryContext,
          memoryContextBeforeIndex,
          additionalInstructions,
          iterationMessages: modelTranscriptMessages,
          codexUseWebSocket: preparedWebAccess.codexUseWebSocket,
          signal: params.signal,
          onThinking: (event) => {
            this.applyAskAgentThinkingEvent(params.assistantMessageId, event);
            scheduleTurnSnapshot();
          },
          onDelta: (delta) => {
            if (this.streamingMetrics.enabled) {
              this.streamingMetrics.record({
                type: "delta",
                surface: "ask-agent-helper",
                kind: "text",
                chars: delta.length,
              });
            }
            this.askAgentController.appendAssistantDelta(
              params.assistantMessageId,
              delta,
            );
            scheduleTurnSnapshot();
          },
        });
        if (assistantText) {
          return this.finishAskAgentSuccess(params, assistantText);
        }
        this.finishAskAgentEmptyResponse(params.assistantMessageId);
        return { outcome: "model_empty", assistantText: "" };
      }

      // Mirrors the loop's accumulated assistant text so tool handlers (the
      // set_task_status completion guard) can tell whether the user has been
      // shown any response this turn.
      let turnVisibleAssistantText = "";
      // A queued message marked to interject is taken in at the next break,
      // like VS Code: it appears in the chat and the rest of the reply streams
      // into a new assistant message below it. Each reply segment keeps its
      // own exact private model history so later turns replay it in order.
      let currentAssistantMessageId = params.assistantMessageId;
      let segmented = false;
      let segmentStartIndex = 0;
      let previousSegmentsText = "";
      // A stopping tool's text (set_task_status's summary) for the reply in
      // progress, used when no assistant text streamed into it.
      let segmentStopContent = "";
      const segmentVisibleText = () =>
        turnVisibleAssistantText.startsWith(previousSegmentsText)
          ? turnVisibleAssistantText.slice(previousSegmentsText.length)
          : turnVisibleAssistantText;
      const segmentParams = () => ({
        assistantMessageId: currentAssistantMessageId,
        // Memory context belongs to the reply that first used it.
        memoryDisclosure:
          currentAssistantMessageId === params.assistantMessageId
            ? params.memoryDisclosure
            : undefined,
      });
      const persistSegmentPrivateTurn = (
        messageId: string,
        messages: readonly CoreModelMessage[],
      ) => {
        if (
          // A split turn's surface messages cannot rebuild its tool
          // exchanges, so every segment keeps its exact history.
          (segmented && messages.length > 0) ||
          messages.some(
            (message) => message.role === "assistant" && message.providerReplay,
          )
        ) {
          this.askAgentSessionStore.appendPrivateModelTurn(messageId, messages);
        }
      };
      const takeInterjections = ({
        iterationMessages,
      }: {
        iterationMessages: readonly CoreModelMessage[];
      }): CoreModelMessage[] => {
        if (params.signal.aborted) return [];
        // Only the chat this turn runs in can steer it.
        if (this.askAgentSessionStore.getActiveSessionId() !== conversationId) {
          return [];
        }
        const ready = this.askAgentSessionStore.takeReadyInterjections();
        if (ready.length === 0) return [];
        segmented = true;
        persistSegmentPrivateTurn(
          currentAssistantMessageId,
          iterationMessages.slice(segmentStartIndex),
        );
        // Fills the reply only when no text streamed into it, like the
        // turn's own finish.
        this.askAgentController.finishAssistantSuccess({
          messageId: currentAssistantMessageId,
          text: segmentVisibleText(),
          memoryDisclosure: segmentParams().memoryDisclosure,
        });
        const now = Date.now();
        const admitted = ready.flatMap((queued) =>
          this.askAgentSessionStore.admitQueuedMessage(queued, now),
        );
        const reply = this.askAgentSessionStore.startAssistantMessage({ now });
        this.askAgentController.retargetTurn(params.turn, reply.id);
        currentAssistantMessageId = reply.id;
        segmentStartIndex = iterationMessages.length + admitted.length;
        previousSegmentsText = turnVisibleAssistantText;
        segmentStopContent = "";
        for (const queued of ready) {
          this.logAskAgentEvent("ask-agent.queue.interjected", {
            queueId: queued.id,
            ok: true,
          });
        }
        void this.persistAskAgentHistory().catch(() => undefined);
        scheduleTurnSnapshot();
        return admitted;
      };
      return await runAgentToolLoop<
        AskAgentToolLoopResult,
        AskAgentToolLoopOutcome
      >({
        initialToolMessages: params.initialToolMessages,
        callModel: async ({
          iterationMessages,
          toolMessages,
          onText,
          onTextReset,
        }) => {
          const textBeforeModelCall = turnVisibleAssistantText;
          const liveWebSocketPolicy = await this.getAskAgentWebPolicy(
            preparedWebAccess.target,
            params.signal,
          );
          const result = await completeWithToolCalls({
            codexRouting,
            credential: params.modelContext.credential,
            providerId: params.modelContext.providerId,
            openAiCompatibleRuntimeProfile:
              params.modelContext.openAiCompatibleRuntimeProfile,
            model: params.modelContext.model,
            promptProfile: params.modelContext.promptProfile.profile,
            resolvePromptProfile: resolveModelPromptProfile,
            reasoningEffort: this.askAgentSessionStore.getReasoningEffort(),
            messages: [],
            memoryContext: params.memoryContext,
            memoryContextBeforeIndex,
            additionalInstructions,
            iterationMessages: [
              ...modelTranscriptMessages,
              ...iterationMessages,
            ],
            toolMessages,
            tools: nativeToolDisclosure.inlineTools,
            codexUseWebSocket:
              liveWebSocketPolicy?.codexUseWebSocket ??
              (preparedWebAccess.target
                ? false
                : preparedWebAccess.codexUseWebSocket),
            signal: params.signal,
            onResponseRetry: () => {
              onTextReset();
              turnVisibleAssistantText = textBeforeModelCall;
              this.askAgentController.appendAssistantDelta(
                currentAssistantMessageId,
                "\n\n[Response interrupted. Retrying.]\n\n",
              );
              scheduleTurnSnapshot();
            },
            onThinking: (event) => {
              this.applyAskAgentThinkingEvent(currentAssistantMessageId, event);
              scheduleTurnSnapshot();
            },
            onDelta: (delta) => {
              onText(delta);
              turnVisibleAssistantText += delta;
              if (this.streamingMetrics.enabled) {
                this.streamingMetrics.record({
                  type: "delta",
                  surface: "ask-agent-helper",
                  kind: "text",
                  chars: delta.length,
                });
              }
              this.askAgentController.appendAssistantDelta(
                currentAssistantMessageId,
                delta,
              );
              scheduleTurnSnapshot();
            },
          });
          // Mirror the loop's fallback: a client that returns text without
          // streaming deltas still counts as having produced a visible
          // response. After an interjection this applies per reply.
          if (!segmentVisibleText() && result.text) {
            turnVisibleAssistantText += result.text;
          }
          return {
            text: result.text,
            toolCalls: result.toolCalls,
            assistantMessage: result.assistantMessage,
            stopReason: result.stopReason,
          };
        },
        onIterationMessagesComplete: (messages) => {
          persistSegmentPrivateTurn(
            currentAssistantMessageId,
            messages.slice(segmentStartIndex),
          );
        },
        takeInterjections,
        isParallelSafe: (providerCall) => {
          const { canonicalCall, resolutionError } =
            this.resolveAskAgentToolCall(providerCall, nativeToolDisclosure);
          if (resolutionError) return false;
          if (ASK_AGENT_PARALLEL_SAFE_TOOL_NAMES.has(canonicalCall.name)) {
            return true;
          }
          if (
            preparedWebAccess.parallelSafeMcpToolNames.includes(
              canonicalCall.name,
            )
          ) {
            return true;
          }
          if (canonicalCall.name !== "call_mcp_tool") return false;
          const serverName =
            typeof canonicalCall.input.server === "string"
              ? canonicalCall.input.server.trim()
              : "";
          return preparedWebAccess.parallelSafeMcpServerNames.includes(
            serverName,
          );
        },
        runTool: async (providerCall) => {
          const toolStartedAt = Date.now();
          const resolved = this.resolveAskAgentToolCall(
            providerCall,
            nativeToolDisclosure,
          );
          const { canonicalCall } = resolved;
          this.recordAskAgentSemanticDelta();
          this.askAgentController.startAssistantToolCall({
            messageId: currentAssistantMessageId,
            toolCallId: canonicalCall.id,
            toolName: canonicalCall.name,
            input: canonicalCall.input,
          });
          await publishTurnSnapshot();
          const executed = resolved.resolutionError
            ? this.buildAskAgentToolResolutionError(
                canonicalCall,
                resolved.resolutionError,
              )
            : canonicalCall.name === "find_native_tools"
              ? this.executeAskAgentNativeToolDiscovery(
                  canonicalCall,
                  nativeToolDisclosure,
                )
              : instructionSnapshot &&
                  isAgentInstructionToolName(canonicalCall.name)
                ? await this.executeAskAgentInstructionTool(
                    canonicalCall,
                    canonicalCall.name,
                    instructionSnapshot,
                  )
                : await this.executeAskAgentSafeProjectlessTool(
                    canonicalCall,
                    preparedWebAccess,
                    params.modelContext.credential,
                    params.modelContext.model,
                    params.modelContext.ownerId,
                    params.signal,
                    { getVisibleAssistantText: segmentVisibleText },
                    {
                      sessionId: this.askAgentSessionStore.getActiveSessionId(),
                      turnId: params.assistantMessageId,
                    },
                  );
          this.recordAskAgentSemanticDelta();
          this.askAgentController.completeAssistantToolCall({
            messageId: currentAssistantMessageId,
            toolCallId: canonicalCall.id,
            toolName: canonicalCall.name,
            input: canonicalCall.input,
            result: executed.modelResult ?? executed.content,
            resultImages: executed.resultImages,
            ...(executed.resultDocuments
              ? { resultDocuments: executed.resultDocuments }
              : {}),
            durationMs: Date.now() - toolStartedAt,
          });
          await publishTurnSnapshot();
          if (executed.stop) segmentStopContent = executed.content;
          return {
            toolMessage: this.rebindAskAgentToolResultMessage(
              executed.toolMessage,
              providerCall,
            ),
            stop: executed.stop,
            content: executed.content,
            outcome: executed.outcome,
          };
        },
        finishSuccess: (text, outcome) => {
          if (!segmented) {
            return this.finishAskAgentSuccess(segmentParams(), text, outcome);
          }
          // The loop's text spans the whole turn; after an interjection only
          // this reply's own text (or its stop summary) may fill it.
          const replyText = segmentVisibleText() || segmentStopContent;
          if (
            !replyText &&
            !this.askAgentSessionStore
              .getAssistantMessageText(currentAssistantMessageId)
              .trim()
          ) {
            this.finishAskAgentEmptyResponse(currentAssistantMessageId);
            return { outcome: "model_empty", assistantText: "" };
          }
          return this.finishAskAgentSuccess(
            segmentParams(),
            replyText,
            outcome,
          );
        },
        finishEmpty: () => {
          this.finishAskAgentEmptyResponse(currentAssistantMessageId);
          return { outcome: "model_empty", assistantText: "" };
        },
      });
    } finally {
      codexRouting.turnState.dispose();
    }
  }

  private resolveAskAgentToolCall(
    providerCall: BrowserGatewayAskAgentToolCall,
    disclosure: NativeToolDisclosureSnapshot,
  ): ResolvedAskAgentToolCall {
    if (providerCall.name === "find_native_tools") {
      const parsed = z
        .object(findNativeToolsSchema)
        .strict()
        .safeParse(providerCall.input);
      return parsed.success
        ? {
            providerCall,
            canonicalCall: { ...providerCall, input: parsed.data },
          }
        : {
            providerCall,
            canonicalCall: providerCall,
            resolutionError: {
              message: "Invalid find_native_tools input",
              status: "invalid_native_discovery_input",
              issues: parsed.error.issues,
            },
          };
    }

    if (providerCall.name === "call_native_tool") {
      const parsedBridge = z
        .object(callNativeToolSchema)
        .strict()
        .safeParse(providerCall.input);
      if (!parsedBridge.success) {
        return {
          providerCall,
          canonicalCall: providerCall,
          resolutionError: {
            message: "Invalid call_native_tool input",
            status: "invalid_bridge_input",
            issues: parsedBridge.error.issues,
          },
        };
      }
      const requestedCanonicalCall = {
        id: providerCall.id,
        name: parsedBridge.data.name,
        input: parsedBridge.data.input,
      };
      const target = getDeferredNativeTool(disclosure, parsedBridge.data.name);
      if (!target) {
        return {
          providerCall,
          canonicalCall: requestedCanonicalCall,
          resolutionError: {
            message: `Native tool '${parsedBridge.data.name}' was not available in the deferred catalog for this Browser Ask Agent turn`,
            status: "native_tool_not_available",
          },
        };
      }
      const parsedTarget = parseAskAgentDeferredNativeToolInput(
        target.name,
        parsedBridge.data.input,
      );
      if (!parsedTarget.success) {
        return {
          providerCall,
          canonicalCall: requestedCanonicalCall,
          resolutionError: {
            message:
              parsedTarget.status === "native_tool_not_invocable"
                ? `Native tool '${target.name}' has no Browser Ask Agent validator`
                : `Invalid input for native tool '${target.name}'`,
            status: parsedTarget.status,
            issues: parsedTarget.issues,
          },
        };
      }
      return {
        providerCall,
        canonicalCall: {
          id: providerCall.id,
          name: target.name,
          input: parsedTarget.data,
        },
      };
    }

    const deferredTool = getDeferredNativeTool(disclosure, providerCall.name);
    if (deferredTool) {
      const parsedTarget = parseAskAgentDeferredNativeToolInput(
        deferredTool.name,
        providerCall.input,
      );
      if (!parsedTarget.success) {
        return {
          providerCall,
          canonicalCall: providerCall,
          resolutionError: {
            message:
              parsedTarget.status === "native_tool_not_invocable"
                ? `Native tool '${deferredTool.name}' has no Browser Ask Agent validator`
                : `Invalid input for native tool '${deferredTool.name}'`,
            status: parsedTarget.status,
            issues: parsedTarget.issues,
          },
        };
      }
      return {
        providerCall,
        canonicalCall: {
          id: providerCall.id,
          name: deferredTool.name,
          input: parsedTarget.data,
        },
      };
    }

    const directTool = disclosure.inlineTools.find(
      (tool) => tool.name === providerCall.name,
    );
    if (!directTool) {
      return {
        providerCall,
        canonicalCall: providerCall,
        resolutionError: {
          message: `Native tool '${providerCall.name}' was not available in the authorized Browser Ask Agent catalog`,
          status: "native_tool_not_available",
        },
      };
    }
    return { providerCall, canonicalCall: providerCall };
  }

  private buildAskAgentToolResolutionError(
    toolCall: BrowserGatewayAskAgentToolCall,
    error: NonNullable<ResolvedAskAgentToolCall["resolutionError"]>,
  ): AskAgentToolExecutionResult {
    const content = JSON.stringify({
      error: error.message,
      status: error.status,
      tool: toolCall.name,
      ...(error.issues ? { issues: error.issues } : {}),
    });
    this.logAskAgentEvent("ask-agent.tool.denied", {
      toolName: toolCall.name,
      ok: false,
      error: error.status,
    });
    const stop = error.status === "native_tool_not_available";
    return {
      content,
      stop,
      ...(stop ? { outcome: "model_final" as const } : {}),
      toolMessage: this.buildAskAgentToolResultMessage(toolCall, content, true),
    };
  }

  private async executeAskAgentInstructionTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    name: AgentInstructionToolName,
    snapshot: NodeHostAgentInstructionsSnapshot,
  ): Promise<AskAgentToolExecutionResult> {
    const { result } = await this.askAgentInstructions.executeTool(
      name,
      toolCall.input,
      snapshot,
    );
    const content = result.content
      .flatMap((item) => (item.type === "text" ? [item.text] : []))
      .join("\n");
    this.logAskAgentEvent("ask-agent.tool.agent_instructions", {
      toolName: name,
      ok: !result.isError,
    });
    return {
      content,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(
        toolCall,
        content,
        Boolean(result.isError),
      ),
    };
  }

  private executeAskAgentNativeToolDiscovery(
    toolCall: BrowserGatewayAskAgentToolCall,
    disclosure: NativeToolDisclosureSnapshot,
  ): AskAgentToolExecutionResult {
    const input = toolCall.input as {
      query?: string;
      limit?: number;
      offset?: number;
      include_schemas?: boolean;
      schema_limit?: number;
    };
    const content = JSON.stringify(
      discoverNativeTools(disclosure, {
        query: input.query,
        limit: input.limit,
        offset: input.offset,
        includeSchemas: input.include_schemas,
        schemaLimit: input.schema_limit,
      }),
    );
    this.logAskAgentEvent("ask-agent.tool.find_native_tools", {
      ok: true,
      deferredTools: disclosure.deferredTools.length,
    });
    return {
      content,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
    };
  }

  private rebindAskAgentToolResultMessage(
    toolMessage: CoreModelMessage | undefined,
    providerCall: BrowserGatewayAskAgentToolCall,
  ): CoreModelMessage | undefined {
    if (!toolMessage || !Array.isArray(toolMessage.content)) return toolMessage;
    return {
      ...toolMessage,
      content: toolMessage.content.map((block) =>
        block.type === "tool_use" && block.id === providerCall.id
          ? {
              ...block,
              name: providerCall.name,
              input: providerCall.input,
            }
          : block,
      ),
    };
  }

  private finishAskAgentSuccess(
    params: {
      assistantMessageId: string;
      memoryDisclosure?: ChatMessage["memoryDisclosure"];
    },
    assistantText: string,
    outcome: AskAgentToolLoopOutcome = "model_success",
  ): AskAgentToolLoopResult {
    this.askAgentController.finishAssistantSuccess({
      messageId: params.assistantMessageId,
      text: assistantText,
      memoryDisclosure: params.memoryDisclosure,
    });
    return { outcome, assistantText };
  }

  private finishAskAgentEmptyResponse(messageId: string): void {
    this.askAgentController.finishAssistantEmpty({
      messageId,
      text: ASK_AGENT_EMPTY_MODEL_ERROR,
      code: "model_empty",
    });
  }

  private async prepareAskAgentWebAccess(
    modelContext: AskAgentModelExecutionContext,
    turnId: string,
    signal: AbortSignal,
  ): Promise<PreparedAskAgentWebAccess> {
    const target = await this.getAskAgentMcpBridgeTarget();
    const sessionId = this.askAgentSessionStore.getActiveSessionId();
    if (this.standaloneMcpRuntime)
      this.standaloneMcpTurnOwner = { sessionId, turnId };
    const [remotePolicy, standaloneMcpTurn] = await Promise.all([
      this.getAskAgentWebPolicy(target, signal),
      this.standaloneMcpRuntime?.prepareTurn({
        sessionId,
        turnId,
        providerId: modelContext.providerId,
        modelId: modelContext.model,
        signal,
        onElicitation: (request) =>
          this.requestStandaloneMcpFormElicitation(request),
      }),
    ]);
    const mcpCatalog = standaloneMcpTurn
      ? {
          tools: [...standaloneMcpTurn.tools],
          parallelSafeToolNames: [...standaloneMcpTurn.parallelSafeToolNames],
          parallelSafeServerNames: [
            ...standaloneMcpTurn.parallelSafeServerNames,
          ],
        }
      : await this.getAskAgentMcpTools(target, signal);
    const preferences = await this.askAgentPreferencesStore.read();
    const cachedPolicy = preferences.webPolicy;
    const settings = normalizeCoreWebAccessSettings(
      remotePolicy?.settings ?? cachedPolicy?.settings,
    );

    if (remotePolicy && target) {
      const nextCache: BrowserGatewayAskAgentWebPolicyCache = {
        settings,
        sourceInstanceId: target.instanceId,
        sourceRevision: remotePolicy.revision,
        updatedAt: Date.now(),
      };
      await this.askAgentPreferencesStore.update({ webPolicy: nextCache });
    }

    const codexUseWebSocket =
      remotePolicy?.codexUseWebSocket ??
      (target ? false : preferences.codexUseWebSocket !== false);
    const providerId = normalizeBrowserGatewayModelCredentialProviderId(
      modelContext.providerId,
    );
    const ownsHostedWeb =
      providerId === "openai-codex" && modelContext.credential !== undefined;
    const lentWebCredential = ownsHostedWeb
      ? undefined
      : await this.resolveAskAgentLentCodexWebCredential(
          modelContext.modelOwnerId,
        );
    const providerCapabilities =
      ownsHostedWeb && modelContext.credential
        ? getCodexModelCapabilities(
            modelContext.model,
            modelContext.credential.method,
          ).hostedWeb
        : lentWebCredential
          ? getCodexModelCapabilities(CODEX_DEFAULT_MODEL, "oauth").hostedWeb
          : undefined;
    const policy = resolveCoreWebAccessPolicy({
      settings,
      providerCapabilities,
    });

    const nativeTools =
      modelContext.credential || lentWebCredential
        ? policy.enabledKinds.map(
            (kind) => CORE_NATIVE_WEB_TOOL_DEFINITIONS[kind],
          )
        : [];
    const tools = [
      ...mcpCatalog.tools,
      ...nativeTools,
      ...(policy.imageSearch ? [ASK_AGENT_SEARCH_IMAGES_TOOL] : []),
    ];
    return Object.freeze({
      target,
      codexUseWebSocket,
      ...(standaloneMcpTurn ? { standaloneMcpTurn } : {}),
      ...(lentWebCredential ? { lentWebCredential } : {}),
      policy: freezeAskAgentValue(policy),
      tools: freezeAskAgentValue(tools),
      parallelSafeMcpToolNames: freezeAskAgentValue(
        mcpCatalog.parallelSafeToolNames,
      ),
      parallelSafeMcpServerNames: freezeAskAgentValue(
        mcpCatalog.parallelSafeServerNames,
      ),
    });
  }

  private async getAskAgentMcpBridgeTarget(): Promise<BrowserGatewayInstanceRecord | null> {
    const instances = await listHealthyBrowserGatewayInstances();
    return this.selectInstance(instances, undefined);
  }

  private async getAskAgentWebPolicy(
    target: BrowserGatewayInstanceRecord | null,
    signal: AbortSignal,
  ): Promise<{
    settings: CoreWebAccessSettings;
    revision?: string;
    codexUseWebSocket?: boolean;
  } | null> {
    if (!target) return null;
    try {
      const response = await fetch(
        `${target.url}/internal/ask-agent/web-policy`,
        {
          headers: { authorization: `Bearer ${target.authToken}` },
          signal,
        },
      );
      if (!response.ok) return null;
      const body = (await response.json()) as {
        ok?: boolean;
        settings?: Partial<CoreWebAccessSettings>;
        revision?: string;
        codexUseWebSocket?: boolean;
      };
      if (!body.ok || !body.settings) return null;
      return {
        settings: normalizeCoreWebAccessSettings(body.settings),
        revision: typeof body.revision === "string" ? body.revision : undefined,
        codexUseWebSocket: body.codexUseWebSocket === true,
      };
    } catch (err) {
      this.logAskAgentEvent("ask-agent.web.policy_failed", {
        ok: false,
        targetInstanceId: target.instanceId,
        error: String(err),
      });
      return null;
    }
  }

  private async getAskAgentMcpTools(
    target: BrowserGatewayInstanceRecord | null,
    signal: AbortSignal,
  ): Promise<{
    tools: CoreModelToolDefinition[];
    parallelSafeToolNames: string[];
    parallelSafeServerNames: string[];
  }> {
    const empty = {
      tools: [],
      parallelSafeToolNames: [],
      parallelSafeServerNames: [],
    };
    if (!target) return empty;
    try {
      const response = await fetch(
        `${target.url}/internal/ask-agent/mcp-tools`,
        {
          headers: { authorization: `Bearer ${target.authToken}` },
          signal,
        },
      );
      if (!response.ok) return empty;
      const body = (await response.json()) as {
        ok?: boolean;
        tools?: CoreModelToolDefinition[];
        parallelSafeToolNames?: string[];
        parallelSafeServerNames?: string[];
      };
      const tools = Array.isArray(body.tools)
        ? body.tools.filter((tool): tool is CoreModelToolDefinition =>
            Boolean(
              tool &&
              typeof tool.name === "string" &&
              isProviderSafeToolName(tool.name),
            ),
          )
        : [];
      const droppedToolCount =
        (Array.isArray(body.tools) ? body.tools.length : 0) - tools.length;
      if (droppedToolCount > 0) {
        this.logAskAgentEvent("ask-agent.tool.mcp_tools_filtered", {
          ok: true,
          droppedToolCount,
        });
      }
      const toolNames = new Set(tools.map((tool) => tool.name));
      return {
        tools,
        parallelSafeToolNames: Array.isArray(body.parallelSafeToolNames)
          ? body.parallelSafeToolNames.filter(
              (name): name is string =>
                typeof name === "string" && toolNames.has(name),
            )
          : [],
        parallelSafeServerNames: Array.isArray(body.parallelSafeServerNames)
          ? body.parallelSafeServerNames.filter(
              (name): name is string => typeof name === "string",
            )
          : [],
      };
    } catch (err) {
      this.logAskAgentEvent("ask-agent.tool.mcp_tools_failed", {
        ok: false,
        error: String(err),
      });
      return empty;
    }
  }

  private isStandaloneMcpSessionApproved(
    sessionId: string,
    serverName: string,
    bareToolName: string,
  ): boolean {
    return (
      this.standaloneMcpApprovedServersBySession
        .get(sessionId)
        ?.has(serverName) === true ||
      this.standaloneMcpApprovedToolsBySession
        .get(sessionId)
        ?.has(`${serverName}__${bareToolName}`) === true
    );
  }

  private approveStandaloneMcpForSession(
    sessionId: string,
    serverName: string,
    bareToolName: string,
    decision: string,
  ): void {
    if (
      decision === "always-server-session" ||
      decision === "always-server-global"
    ) {
      const servers =
        this.standaloneMcpApprovedServersBySession.get(sessionId) ?? new Set();
      servers.add(serverName);
      this.standaloneMcpApprovedServersBySession.set(sessionId, servers);
      return;
    }
    if (
      decision === "always-tool-session" ||
      decision === "always-tool-global"
    ) {
      const tools =
        this.standaloneMcpApprovedToolsBySession.get(sessionId) ?? new Set();
      tools.add(`${serverName}__${bareToolName}`);
      this.standaloneMcpApprovedToolsBySession.set(sessionId, tools);
    }
  }

  private async confirmStandaloneMcpOAuthAuthorization(request: {
    serverId: string;
    authorizationUrl: string;
    signal?: AbortSignal;
  }): Promise<boolean> {
    if (!request.signal || request.signal.aborted) return false;
    if (this.standaloneMcpManagerOperations.isRunning())
      return this.standaloneMcpManagerOperations.authorize({
        serverName: request.serverId,
        signal: request.signal,
      });
    return (
      this.askAgentController.hasActiveTurn() ||
      request.signal === this.standaloneMcpLegacyReauth?.signal
    );
  }

  private async requestStandaloneMcpApproval(params: {
    serverName: string;
    bareToolName: string;
    input: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<DecisionMessage> {
    if (this.askAgentController.getPendingApproval()) {
      throw new Error("ask_agent_approval_pending");
    }
    const serialized = JSON.stringify(params.input, null, 2) ?? "{}";
    const redacted = redactStructuredSecrets(
      "/.agentlink/mcp-approval.json",
      serialized,
    ).content;
    const detail =
      redacted.length > ASK_AGENT_MCP_APPROVAL_DETAIL_MAX_CHARS
        ? `${redacted.slice(0, ASK_AGENT_MCP_APPROVAL_DETAIL_MAX_CHARS)}\n… [input truncated]`
        : redacted;
    const request: ApprovalRequest = {
      kind: "mcp",
      id: `ask-agent-mcp-${randomUUID()}`,
      command: `Allow MCP tool "${params.bareToolName}" from "${params.serverName}"?`,
      mcpDetail: detail,
      mcpServerName: params.serverName,
      mcpToolName: params.bareToolName,
      toolOrigin: "mcp",
      mcpChoices: [
        { label: "Allow once", value: "allow-once", isPrimary: true },
        { label: "Always allow tool (session)", value: "always-tool-session" },
        {
          label: `Always allow ${params.serverName} (session)`,
          value: "always-server-session",
        },
        { label: "Always allow tool (global)", value: "always-tool-global" },
        {
          label: `Always allow ${params.serverName} (global)`,
          value: "always-server-global",
        },
        { label: "Deny", value: "deny", isDanger: true },
      ],
    };
    const decision = this.askAgentController.requestApproval(
      request,
      params.signal,
    );
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
    return await decision;
  }

  private async executeAskAgentMcpTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    target: BrowserGatewayInstanceRecord | null,
    signal: AbortSignal,
    standaloneMcpTurn?: StandaloneAskAgentMcpTurn,
    invocation?: { readonly sessionId: string; readonly turnId: string },
  ): Promise<AskAgentToolExecutionResult> {
    if (standaloneMcpTurn) {
      const requirement = standaloneMcpTurn.getApprovalRequirement?.(
        toolCall.name,
        toolCall.input,
      );
      const sessionId = standaloneMcpTurn.sessionId;
      const deniedKey = requirement
        ? `${requirement.serverName}__${requirement.bareToolName}`
        : "";
      const deniedTools =
        this.standaloneMcpDeniedToolsByTurn.get(standaloneMcpTurn) ?? new Set();
      let approved =
        requirement === undefined ||
        this.isStandaloneMcpSessionApproved(
          sessionId,
          requirement.serverName,
          requirement.bareToolName,
        );
      if (requirement && !approved) {
        if (deniedTools.has(deniedKey)) {
          const content = JSON.stringify({
            status: "rejected_by_user",
            error: "User denied MCP tool execution earlier in this turn",
          });
          return {
            content,
            stop: false,
            toolMessage: this.buildAskAgentToolResultMessage(
              toolCall,
              content,
              true,
            ),
          };
        }
        let decision: DecisionMessage;
        try {
          decision = await this.requestStandaloneMcpApproval({
            ...requirement,
            signal,
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : String(error);
          const cancelled =
            code === "ask_agent_approval_cancelled" || signal.aborted;
          const content = JSON.stringify({
            status: cancelled ? "cancelled" : "approval_pending",
            error: cancelled
              ? "MCP tool approval was cancelled"
              : "Another approval is already pending",
          });
          return {
            content,
            stop: cancelled,
            toolMessage: this.buildAskAgentToolResultMessage(
              toolCall,
              content,
              true,
            ),
          };
        }
        approved =
          decision.decision === "allow-once" ||
          decision.decision === "always-tool-session" ||
          decision.decision === "always-server-session" ||
          decision.decision === "always-tool-global" ||
          decision.decision === "always-server-global";
        if (!approved) {
          deniedTools.add(deniedKey);
          this.standaloneMcpDeniedToolsByTurn.set(
            standaloneMcpTurn,
            deniedTools,
          );
          const content = JSON.stringify({
            status: "rejected_by_user",
            error: "User denied MCP tool execution",
            ...(decision.rejectionReason
              ? { reason: decision.rejectionReason }
              : {}),
            ...(decision.followUp ? { follow_up: decision.followUp } : {}),
          });
          return {
            content,
            stop: false,
            toolMessage: this.buildAskAgentToolResultMessage(
              toolCall,
              content,
              true,
            ),
          };
        }
        this.approveStandaloneMcpForSession(
          sessionId,
          requirement.serverName,
          requirement.bareToolName,
          decision.decision,
        );
      }
      if (!invocation) {
        throw new Error("standalone_mcp_invocation_context_missing");
      }
      const result = await standaloneMcpTurn.execute(
        toolCall.name,
        toolCall.input,
        signal,
        invocation,
        approved,
      );
      const media = askAgentMediaFromToolResult(result);
      const content =
        media.content ||
        (media.resultImages.length > 0
          ? `[${media.resultImages.length} image${media.resultImages.length === 1 ? "" : "s"}]`
          : JSON.stringify({ error: "mcp_tool_failed" }));
      const modelContent =
        Array.isArray(media.modelContent) && !media.content
          ? [{ type: "text" as const, text: content }, ...media.modelContent]
          : media.modelContent || content;
      return {
        content,
        modelContent,
        ...(media.resultImages.length > 0
          ? { resultImages: media.resultImages }
          : {}),
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          result.isError === true,
          modelContent,
        ),
      };
    }
    if (!target) {
      const content = JSON.stringify({ error: "MCP hub not available" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    try {
      const response = await fetch(
        `${target.url}/internal/ask-agent/mcp-tool`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${target.authToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            name: toolCall.name,
            input: toolCall.input,
            sessionId: this.askAgentSessionStore.getActiveSessionId(),
          }),
          signal,
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        result?: ToolResult;
        error?: string;
      };
      const result = body.result;
      const media = askAgentMediaFromToolResult(result);
      const content =
        media.content ||
        (media.resultImages.length > 0
          ? `[${media.resultImages.length} image${media.resultImages.length === 1 ? "" : "s"}]`
          : JSON.stringify({ error: body.error ?? "mcp_tool_failed" }));
      const modelContent =
        Array.isArray(media.modelContent) && !media.content
          ? [{ type: "text" as const, text: content }, ...media.modelContent]
          : media.modelContent || content;
      this.logAskAgentEvent("ask-agent.tool.mcp", {
        ok: Boolean(response.ok && body.ok),
        toolName: toolCall.name,
        targetInstanceId: target.instanceId,
      });
      return {
        content,
        modelContent,
        ...(media.resultImages.length > 0
          ? { resultImages: media.resultImages }
          : {}),
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          !(response.ok && body.ok) || result?.isError === true,
          modelContent,
        ),
      };
    } catch (err) {
      const content = JSON.stringify({ error: String(err) });
      this.logAskAgentEvent("ask-agent.tool.mcp", {
        ok: false,
        toolName: toolCall.name,
        error: String(err),
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
  }

  private normalizeAskAgentImageInput(input: Record<string, unknown>): {
    prompt: string;
    count: number;
    imageModel: CodexImageGenerationModel;
    size?: string;
    options: CodexImageGenerationOptions;
    editImage?: CodexImageReferenceImage;
    referenceImages: CodexImageReferenceImage[];
    providerReferenceImages: CodexImageReferenceImage[];
    timeoutMs: number;
    advanced: boolean;
  } {
    for (const forbidden of [
      "output_path",
      "reference_image_paths",
      "edit_image_path",
      "mask_image_path",
    ]) {
      if (Object.hasOwn(input, forbidden)) {
        throw new Error(
          `Ask Agent generate_image does not support ${forbidden}; browser Ask Agent image generation is display-only and cannot read or write local files.`,
        );
      }
    }
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) throw new Error("prompt is required");
    const imageModel = normalizeCodexImageGenerationModel(input.image_model);
    const numericCount = Number(input.count ?? 1);
    const count =
      Number.isFinite(numericCount) && numericCount >= 1
        ? Math.min(Math.floor(numericCount), CODEX_IMAGE_GENERATION_MAX_COUNT)
        : 1;
    const size =
      typeof input.size === "string" && input.size.trim()
        ? input.size.trim()
        : undefined;
    const outputSize = this.normalizeAskAgentOutputSize(input.output_size);
    if (size && outputSize) {
      throw new Error("size and output_size cannot be combined");
    }
    const quality =
      this.normalizeAskAgentImageEnum<CodexImageGenerationQuality>(
        input.quality,
        CODEX_IMAGE_GENERATION_QUALITIES,
        "quality",
      );
    const background =
      this.normalizeAskAgentImageEnum<CodexImageGenerationBackground>(
        input.background,
        CODEX_IMAGE_GENERATION_BACKGROUNDS,
        "background",
      );
    const outputFormat =
      this.normalizeAskAgentImageEnum<CodexImageGenerationOutputFormat>(
        input.output_format,
        CODEX_IMAGE_GENERATION_OUTPUT_FORMATS,
        "output_format",
      );
    const outputCompression = this.normalizeAskAgentOutputCompression(
      input.output_compression,
    );
    const requestedAction =
      this.normalizeAskAgentImageEnum<CodexImageGenerationAction>(
        input.action,
        CODEX_IMAGE_GENERATION_ACTIONS,
        "action",
      );
    const inputFidelity =
      this.normalizeAskAgentImageEnum<CodexImageGenerationInputFidelity>(
        input.input_fidelity,
        CODEX_IMAGE_GENERATION_INPUT_FIDELITIES,
        "input_fidelity",
      );
    const complexity =
      this.normalizeAskAgentImageEnum<CodexImageGenerationComplexity>(
        input.complexity,
        CODEX_IMAGE_GENERATION_COMPLEXITIES,
        "complexity",
      );
    const editImage = this.resolveAskAgentSessionImage(
      input.edit_image_id,
      "edit_image_id",
    );
    const maskImage = this.resolveAskAgentSessionImage(
      input.mask_image_id,
      "mask_image_id",
    );
    if (requestedAction === "edit" && !editImage) {
      throw new Error("action edit requires edit_image_id");
    }
    if (requestedAction === "generate" && (editImage || maskImage)) {
      throw new Error(
        "action generate cannot be combined with an edit target or mask",
      );
    }
    if (maskImage && !editImage) {
      throw new Error("A mask requires edit_image_id");
    }
    validateCodexMaskedEdit({ editImage, maskImage });
    if (
      input.mask_composite != null &&
      typeof input.mask_composite !== "boolean"
    ) {
      throw new Error("mask_composite must be a boolean");
    }
    const maskComposite =
      typeof input.mask_composite === "boolean"
        ? input.mask_composite
        : undefined;
    assertCodexMaskCompositeSupported({
      maskImage,
      maskComposite,
      outputFormat,
    });
    if (background === "transparent" && outputFormat === "jpeg") {
      throw new Error("transparent backgrounds require PNG or WebP output");
    }
    if (
      outputCompression !== undefined &&
      !["jpeg", "webp"].includes(outputFormat ?? "")
    ) {
      throw new Error("output_compression requires JPEG or WebP output");
    }
    const action = editImage || maskImage ? "edit" : requestedAction;
    const options: CodexImageGenerationOptions = {
      ...(outputSize ? { outputSize } : {}),
      ...(quality ? { quality } : {}),
      ...(background ? { background } : {}),
      ...(outputFormat ? { outputFormat } : {}),
      ...(outputCompression !== undefined ? { outputCompression } : {}),
      ...(action ? { action } : {}),
      ...(inputFidelity ? { inputFidelity } : {}),
      ...(complexity ? { complexity } : {}),
      ...(maskImage ? { maskImage } : {}),
      ...(maskComposite !== undefined ? { maskComposite } : {}),
    };
    const numericTimeoutSeconds = Number(
      input.timeout_seconds ?? CODEX_IMAGE_GENERATION_DEFAULT_TIMEOUT_MS / 1000,
    );
    const timeoutMs =
      Number.isFinite(numericTimeoutSeconds) && numericTimeoutSeconds > 0
        ? Math.min(
            Math.floor(numericTimeoutSeconds * 1000),
            CODEX_IMAGE_GENERATION_DEFAULT_TIMEOUT_MS,
          )
        : CODEX_IMAGE_GENERATION_DEFAULT_TIMEOUT_MS;
    const referenceImages = this.resolveAskAgentSessionImages({
      referenceImageIds: Array.isArray(input.reference_image_ids)
        ? input.reference_image_ids.filter(
            (id): id is string =>
              typeof id === "string" && id.trim().length > 0,
          )
        : [],
      useRecentImages:
        input.use_recent_images === true
          ? true
          : Number.isFinite(Number(input.use_recent_images)) &&
              Number(input.use_recent_images) > 0
            ? Number(input.use_recent_images)
            : false,
    });
    const providerReferenceImages = [
      ...(editImage ? [editImage] : []),
      ...referenceImages,
    ].filter(
      (image, index, images) =>
        images.findIndex((candidate) => candidate.id === image.id) === index,
    );
    if (
      providerReferenceImages.length >
      CODEX_IMAGE_GENERATION_MAX_REFERENCE_IMAGES
    ) {
      throw new Error(
        `generate_image supports at most ${CODEX_IMAGE_GENERATION_MAX_REFERENCE_IMAGES} input images including the edit target`,
      );
    }
    return {
      prompt,
      count,
      imageModel,
      size,
      options,
      editImage,
      referenceImages,
      providerReferenceImages,
      timeoutMs,
      advanced: codexImageGenerationRequiresPerCallApproval(options),
    };
  }

  private normalizeAskAgentImageEnum<T extends string>(
    value: unknown,
    values: readonly T[],
    fieldName: string,
  ): T | undefined {
    if (value == null) return undefined;
    if (typeof value === "string" && values.includes(value as T)) {
      return value as T;
    }
    throw new Error(`${fieldName} must be one of: ${values.join(", ")}`);
  }

  private normalizeAskAgentOutputSize(value: unknown): string | undefined {
    if (value == null) return undefined;
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error("output_size must be auto or WIDTHxHEIGHT");
    }
    const normalized = value.trim().toLowerCase();
    if (normalized === "auto") return normalized;
    const match = /^(\d+)x(\d+)$/.exec(normalized);
    if (!match) throw new Error("output_size must be auto or WIDTHxHEIGHT");
    const width = Number(match[1]);
    const height = Number(match[2]);
    const pixels = width * height;
    const ratio = width / height;
    if (
      width % 16 !== 0 ||
      height % 16 !== 0 ||
      width > 3840 ||
      height > 3840 ||
      ratio < 1 / 3 ||
      ratio > 3 ||
      pixels < 655_360 ||
      pixels > 8_294_400
    ) {
      throw new Error(
        "output_size dimensions must be multiples of 16, each no larger than 3840, use an aspect ratio from 1:3 to 3:1, and contain 655360 to 8294400 pixels",
      );
    }
    return normalized;
  }

  private normalizeAskAgentOutputCompression(
    value: unknown,
  ): number | undefined {
    if (value == null) return undefined;
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 100) {
      throw new Error("output_compression must be an integer from 0 to 100");
    }
    return numeric;
  }

  private resolveAskAgentSessionImages(params: {
    referenceImageIds: string[];
    useRecentImages: boolean | number;
  }): CodexImageReferenceImage[] {
    const sessionImages = this.askAgentSessionStore.getSessionImages();
    const byId = new Map(sessionImages.map((image) => [image.id, image]));
    const selected = [];

    for (const id of params.referenceImageIds) {
      const image = byId.get(id);
      if (!image) {
        const available = sessionImages.map((item) => item.id).join(", ");
        throw new Error(
          `No prior session image found for reference_image_ids entry "${id}"${available ? `. Available image IDs: ${available}` : ""}`,
        );
      }
      selected.push(image);
    }

    if (params.useRecentImages) {
      const recentCount =
        params.useRecentImages === true ? 4 : params.useRecentImages;
      selected.push(...sessionImages.slice(-recentCount));
    }

    return selected.map((image) => {
      const extensionMimeType = (() => {
        switch (path.extname(image.name).toLowerCase()) {
          case ".png":
            return "image/png";
          case ".jpg":
          case ".jpeg":
            return "image/jpeg";
          case ".gif":
            return "image/gif";
          case ".webp":
            return "image/webp";
          default:
            return null;
        }
      })();
      const mimeType =
        toCoreModelImageMediaType(image.mimeType) ??
        (extensionMimeType
          ? toCoreModelImageMediaType(extensionMimeType)
          : null);
      if (!mimeType) {
        throw new Error(
          `Prior session image "${image.id}" (${image.name}) has an unsupported MIME type: ${image.mimeType || "unknown"}`,
        );
      }
      return {
        id: `session:${image.id}`,
        label: `${image.id} (${image.name})`,
        mimeType,
        base64: image.base64,
        source: "session",
      };
    });
  }

  private resolveAskAgentSessionImage(
    value: unknown,
    fieldName: string,
  ): CodexImageReferenceImage | undefined {
    if (value == null) return undefined;
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`${fieldName} must be a non-empty string`);
    }
    return this.resolveAskAgentSessionImages({
      referenceImageIds: [value.trim()],
      useRecentImages: false,
    })[0];
  }

  /**
   * present_images runs in the helper. Web sources use the helper's own web
   * image runtime; nothing is delegated to a VS Code instance.
   */
  private async executeAskAgentPresentImagesTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    settings: CoreWebAccessSettings,
    signal: AbortSignal,
    turnId: string | undefined,
  ): Promise<AskAgentToolExecutionResult> {
    try {
      const policy = {
        mode: effectiveCoreWebImageRetrievalMode(settings),
        allowedDomains: settings.allowedDomains,
        blockedDomains: settings.blockedDomains,
      };
      const result = await presentImages(toolCall.input, {
        getSessionImages: () => this.askAgentSessionStore.getSessionImages(),
        fetchWebImage:
          policy.mode === "disabled"
            ? undefined
            : (input) =>
                this.askAgentWebImageRuntime.fetchForModel(input, {
                  sessionId: this.askAgentSessionStore.getActiveSessionId(),
                  turnId,
                  policy,
                  signal,
                  requestApproval: (request, approvalSignal) =>
                    this.requestAskAgentWebImageApproval(
                      request,
                      approvalSignal ?? signal,
                    ),
                }),
      });
      const media = askAgentMediaFromToolResult(result);
      this.logAskAgentEvent("ask-agent.tool.present_images", {
        ok: result.isError !== true,
        imageCount: media.resultImages.length,
      });
      return {
        content: media.content,
        modelContent: media.modelContent,
        resultImages: media.resultImages,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          media.content,
          result.isError === true,
          media.modelContent,
        ),
      };
    } catch (error) {
      const content = JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      });
      this.logAskAgentEvent("ask-agent.tool.present_images", {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
  }

  /**
   * inspect_page_images runs here in the helper with the shared runtime.
   * Approvals surface in this Ask Agent tab; nothing is delegated to a VS
   * Code instance.
   */
  private async executeAskAgentWebImageTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    toolName: WebImageToolName,
    settings: CoreWebAccessSettings,
    signal: AbortSignal,
    turnId: string | undefined,
  ): Promise<AskAgentToolExecutionResult> {
    const result = await this.askAgentWebImageRuntime.execute(
      toolName,
      toolCall.input,
      {
        sessionId: this.askAgentSessionStore.getActiveSessionId(),
        turnId,
        policy: {
          mode: effectiveCoreWebImageRetrievalMode(settings),
          allowedDomains: settings.allowedDomains,
          blockedDomains: settings.blockedDomains,
        },
        signal,
        requestApproval: (request, approvalSignal) =>
          this.requestAskAgentWebImageApproval(
            request,
            approvalSignal ?? signal,
          ),
      },
    );
    const media = askAgentMediaFromToolResult(result);
    this.logAskAgentEvent(`ask-agent.tool.${toolName}`, {
      ok: result.isError !== true,
      imageCount: media.resultImages.length,
    });
    return {
      content: media.content,
      modelContent: media.modelContent,
      resultImages: media.resultImages,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(
        toolCall,
        media.content,
        result.isError === true,
        media.modelContent,
      ),
    };
  }

  private async requestAskAgentWebImageApproval(
    request: WebImageApprovalRequest,
    signal: AbortSignal,
  ): Promise<WebImageApprovalResponse> {
    if (
      this.askAgentMemoryProposalBridge.getPendingApproval() ||
      this.askAgentController.getPendingApproval()
    ) {
      throw new Error("Another Ask Agent approval is already pending");
    }
    const approval: ApprovalRequest = {
      kind: "write",
      id: `ask-agent-web-image-${randomUUID()}`,
      filePath: request.title,
      writeOperation: "modify",
      detail: request.detail,
      writeChoices: request.choices,
    };
    const decisionPromise = this.askAgentController.requestApproval(
      approval,
      signal,
    );
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
    const decision = await decisionPromise;
    return {
      decision: decision.decision,
      followUp: decision.followUp,
      rejectionReason: decision.rejectionReason,
    };
  }

  private async requestAskAgentGenerateImageApproval(params: {
    prompt: string;
    count: number;
    imageModel: CodexImageGenerationModel;
    size?: string;
    options: CodexImageGenerationOptions;
    editImage?: CodexImageReferenceImage;
    referenceImages: CodexImageReferenceImage[];
    billing: string;
    signal: AbortSignal;
    advanced: boolean;
  }): Promise<DecisionMessage> {
    if (this.askAgentMemoryProposalBridge.getPendingApproval()) {
      throw new Error("An Ask Agent memory approval is already pending");
    }
    if (this.askAgentController.getPendingApproval()) {
      throw new Error("An Ask Agent image approval is already pending");
    }
    const id = `ask-agent-generate-image-${randomUUID()}`;
    const detail = [
      `Generation prompt:\n${params.prompt}`,
      `Images: ${params.count}`,
      `Image model: ${params.imageModel}`,
      params.size ? `Best-effort size hint: ${params.size}` : undefined,
      params.options.outputSize
        ? `Output size: ${params.options.outputSize}`
        : undefined,
      params.options.quality ? `Quality: ${params.options.quality}` : undefined,
      params.options.background
        ? `Background: ${params.options.background}`
        : undefined,
      params.options.outputFormat
        ? `Output format: ${params.options.outputFormat}`
        : undefined,
      params.options.outputCompression !== undefined
        ? `Output compression: ${params.options.outputCompression}`
        : undefined,
      params.options.action ? `Action: ${params.options.action}` : undefined,
      params.options.inputFidelity
        ? `Input fidelity: ${params.options.inputFidelity}`
        : undefined,
      params.options.complexity
        ? `Complexity: ${params.options.complexity}`
        : undefined,
      params.editImage ? `Edit target: ${params.editImage.label}` : undefined,
      params.options.maskImage
        ? `Mask: ${params.options.maskImage.label}`
        : undefined,
      params.options.maskComposite === false
        ? "Mask composite: off (raw provider output)"
        : undefined,
      params.referenceImages.length > 0
        ? `Reference images (${params.referenceImages.length}):`
        : undefined,
      ...params.referenceImages.map((image) => `- ${image.label}`),
      `Billing: ${params.billing}`,
      "Output: Ask Agent chat display only (no files will be written)",
      "",
      "Image generation consumes ChatGPT/Codex image quota or OpenAI API-key billing before images are returned to chat.",
      params.advanced
        ? "This call uses xhigh/max quality or an output size above 2560x1440. Generate for Session authorizes all later display-only generate_image calls in this Ask Agent chat, including other xhigh/max quality and large-size calls, edits and masks."
        : "Generate for Session authorizes later display-only generate_image calls in this Ask Agent chat, including edits and masks. Calls using xhigh/max quality or output sizes above 2560x1440 still ask until one of them is approved for the session.",
    ]
      .filter((line): line is string => line !== undefined)
      .join("\n");
    const request: ApprovalRequest = {
      kind: "write",
      id,
      filePath: `Generate ${params.count} image${params.count === 1 ? "" : "s"}?`,
      writeOperation: "modify",
      detail,
      writeChoices: [
        { label: "Generate", value: "accept", isPrimary: true },
        { label: "Generate for Session", value: "accept-session" },
        { label: "Deny", value: "reject", isDanger: true },
      ],
    };
    const decisionPromise = this.askAgentController.requestApproval(
      request,
      params.signal,
    );
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
    return await decisionPromise;
  }

  private async executeAskAgentGenerateImageTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    _target: BrowserGatewayInstanceRecord | null,
    modelOwnerId: string,
    resolvedCredential: BrowserGatewayModelCredentialRecord | undefined,
    signal: AbortSignal,
  ): Promise<AskAgentToolExecutionResult> {
    const generatedImages: CodexGeneratedImage[] = [];
    try {
      const input = this.normalizeAskAgentImageInput(toolCall.input);
      const snapshot = this.getModelCatalogSnapshot(modelOwnerId);
      let credential = snapshot
        ? this.modelCredentialCache.getCredential({
            grantedByOwnerId: snapshot.publishedByOwnerId,
            grantedByOwnerGenerationId: snapshot.publishedByOwnerGenerationId,
            providerId: BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID,
            modelScope: BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE,
            now: Date.now(),
          })
        : (resolvedCredential ?? null);
      if (credential?.method === "oauth" && this.sharedCodexOAuth) {
        const sharedAuth = await this.sharedCodexOAuth.provider.resolveAuth({
          context: {
            sessionId: this.askAgentSessionStore.getActiveSessionId(),
          },
          modelId: this.askAgentSessionStore.getModel(),
          purpose: "complete",
        });
        if (sharedAuth?.method === "oauth") {
          credential = {
            ...credential,
            bearerToken: sharedAuth.bearerToken,
            accountId: sharedAuth.accountId,
            accountLabel:
              sharedAuth.oauthAccountLabel ?? sharedAuth.oauthAccountEmail,
            canRefresh: sharedAuth.canRefresh === true,
          };
        }
      }
      if (!credential) {
        throw new Error(
          "generate_image requires refreshed Codex/OpenAI credentials from AgentLink's shared account store or a connected owner",
        );
      }
      assertCodexImageGenerationOptionsSupported(
        credential,
        input.options,
        input.imageModel,
      );
      const billing =
        credential.method === "oauth"
          ? `ChatGPT/Codex OAuth quota (${credential.accountLabel ?? "active account"})`
          : "OpenAI API key billing";
      const approval = this.askAgentSessionStore.isGenerateImageApproved(
        input.advanced,
      )
        ? ({ decision: "accept" } as DecisionMessage)
        : await this.requestAskAgentGenerateImageApproval({
            ...input,
            billing,
            signal,
          });
      const approved =
        approval.decision === "accept" ||
        approval.decision === "accept-session";
      if (!approved) {
        const content = JSON.stringify({
          status: "rejected_by_user",
          ...(approval.rejectionReason
            ? { reason: approval.rejectionReason }
            : {}),
          ...(approval.followUp ? { follow_up: approval.followUp } : {}),
        });
        return {
          content,
          stop: false,
          toolMessage: this.buildAskAgentToolResultMessage(
            toolCall,
            content,
            true,
          ),
        };
      }
      if (approval.decision === "accept-session") {
        this.askAgentSessionStore.approveGenerateImageForSession({
          advanced: input.advanced,
        });
        await this.persistAskAgentHistory();
      }
      const result = await generateCodexImages({
        auth: credential,
        prompt: input.prompt,
        count: input.count,
        imageModel: input.imageModel,
        size: input.size,
        options: input.options,
        referenceImages: input.providerReferenceImages,
        editImage: input.editImage,
        timeoutMs: input.timeoutMs,
        generatedImages,
        sessionId: this.askAgentSessionStore.getActiveSessionId(),
        signal,
      });
      const modelContent: CoreModelContentBlock[] = [
        {
          type: "text",
          text: JSON.stringify(
            {
              status: "accepted",
              model: result.model,
              image_model: result.imageModel,
              billing,
              requested_count: input.count,
              generated_count: result.images.length,
              requested_options: {
                ...(input.options.outputSize
                  ? { output_size: input.options.outputSize }
                  : {}),
                ...(input.options.quality
                  ? { quality: input.options.quality }
                  : {}),
                ...(input.options.background
                  ? { background: input.options.background }
                  : {}),
                ...(input.options.outputFormat
                  ? { output_format: input.options.outputFormat }
                  : {}),
                ...(input.options.outputCompression !== undefined
                  ? { output_compression: input.options.outputCompression }
                  : {}),
                ...(input.options.action
                  ? { action: input.options.action }
                  : {}),
                ...(input.options.inputFidelity
                  ? { input_fidelity: input.options.inputFidelity }
                  : {}),
                ...(input.options.complexity
                  ? { complexity: input.options.complexity }
                  : {}),
                ...(input.options.maskImage
                  ? {
                      mask_image: {
                        source: input.options.maskImage.source,
                        label: input.options.maskImage.label,
                        mime_type: input.options.maskImage.mimeType,
                      },
                    }
                  : {}),
                ...(input.options.maskComposite !== undefined
                  ? { mask_composite: input.options.maskComposite }
                  : {}),
              },
              saved: false,
              reference_images: input.referenceImages.map((image) => ({
                source: image.source,
                label: image.label,
                mime_type: image.mimeType,
              })),
              images: codexGeneratedImageMetadata(result.images),
              ...imageGenerationOptionMismatchFields(
                input.options,
                result.images,
                {
                  requestedImageModel: result.imageModel,
                  tool: result.servedImageTool,
                },
              ),
              ...(result.responseId ? { response_id: result.responseId } : {}),
              ...(result.usage ? { usage: result.usage } : {}),
              event_types: Array.from(new Set(result.eventTypes)),
              ...(approval.followUp ? { follow_up: approval.followUp } : {}),
            },
            null,
            2,
          ),
        },
        ...result.images.flatMap((image) => {
          const mediaType = toCoreModelImageMediaType(image.mimeType);
          return mediaType
            ? [
                {
                  type: "image" as const,
                  source: {
                    type: "base64" as const,
                    media_type: mediaType,
                    data: image.base64,
                  },
                },
              ]
            : [];
        }),
      ];
      const resultImages = result.images.map((image) => ({
        mimeType: image.mimeType,
        data: image.base64,
      }));
      const content = (modelContent[0] as { type: "text"; text: string }).text;
      this.logAskAgentEvent("ask-agent.tool.generate_image", {
        ok: true,
        imageCount: resultImages.length,
      });
      return {
        content,
        modelContent,
        resultImages,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          false,
          modelContent,
        ),
      };
    } catch (err) {
      const content = JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
        ...codexImageGenerationErrorMetadata(err),
        ...(generatedImages.length > 0
          ? {
              generated_count: generatedImages.length,
              completed_images: codexGeneratedImageMetadata(generatedImages),
            }
          : {}),
        ...(err instanceof CodexImageGenerationError &&
        err.partialImages.length > 0
          ? {
              partial_count: err.partialImages.length,
              partial_images: codexGeneratedImageMetadata(err.partialImages),
            }
          : {}),
      });
      this.logAskAgentEvent("ask-agent.tool.generate_image", {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
  }

  /**
   * Codex OAuth credential that native web tools may borrow when the Ask Agent
   * model's provider has no hosted web: the owner-leased Codex credential, or
   * the shared Keychain pool when no owner has leased one.
   */
  private async resolveAskAgentLentCodexWebCredential(
    modelOwnerId: string,
  ): Promise<BrowserGatewayModelCredentialRecord | undefined> {
    const snapshot = this.getModelCatalogSnapshot(modelOwnerId);
    const leased = snapshot
      ? this.modelCredentialCache.getCredential({
          grantedByOwnerId: snapshot.publishedByOwnerId,
          grantedByOwnerGenerationId: snapshot.publishedByOwnerGenerationId,
          providerId: BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID,
          modelScope: BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE,
          now: Date.now(),
        })
      : null;
    if (leased?.method === "oauth") return leased;
    if (!this.sharedCodexOAuth) return undefined;
    try {
      const auth = await this.sharedCodexOAuth.provider.resolveAuth({
        context: { sessionId: this.askAgentSessionStore.getActiveSessionId() },
        modelId: CODEX_DEFAULT_MODEL,
        purpose: "nativeWeb",
      });
      if (auth?.method !== "oauth") return undefined;
      return {
        providerId: BROWSER_GATEWAY_CODEX_CREDENTIAL_PROVIDER_ID,
        method: "oauth",
        bearerToken: auth.bearerToken,
        grantedByOwnerId: modelOwnerId,
        grantedByOwnerGenerationId: "shared-codex-oauth",
        modelScopes: [BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE],
        grantedAt: Date.now(),
        accountId: auth.accountId,
        accountLabel: auth.oauthAccountLabel ?? auth.oauthAccountEmail,
        canRefresh: auth.canRefresh === true,
      };
    } catch (error) {
      logHelper(
        `[web] Shared Codex credential lookup for native web unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  private async executeAskAgentNativeWebTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    policy: Readonly<CoreResolvedWebAccessPolicy>,
    credential: BrowserGatewayModelCredentialRecord,
    model: string,
    signal: AbortSignal,
    lent = false,
  ): Promise<AskAgentToolExecutionResult> {
    const kind = toolCall.name === "web_search" ? "search" : "fetch";
    const route = policy.routes[kind];
    if (!route.available || !route.hostedTool) {
      const content = JSON.stringify({
        error: `Native web ${kind} is not available for this request.`,
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }

    const executeNativeWebTool =
      this.askAgentModelClient.executeNativeWebTool?.bind(
        this.askAgentModelClient,
      );
    if (executeNativeWebTool) {
      try {
        const directResult = await executeNativeWebTool({
          credential,
          model,
          kind,
          input: toolCall.input,
          settings: policy.settings,
          signal,
        });
        if (directResult) {
          const content = JSON.stringify(directResult, null, 2);
          this.logAskAgentEvent(`ask-agent.tool.web_${kind}`, {
            ok: true,
            provider: directResult.provider,
            transport: "standalone",
            activities: directResult.activities.length,
            citations: directResult.citations.length,
          });
          return {
            content,
            modelResult: content,
            stop: false,
            toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
          };
        }
      } catch (error) {
        if (signal.aborted) throw error;
        // A lent credential cannot delegate: hosted tools need the lender's model.
        const canDelegateHosted =
          !lent &&
          (this.askAgentModelClient.supportsHostedTools?.({
            credential,
            model,
          }) ??
            true);
        this.logAskAgentEvent(`ask-agent.tool.web_${kind}.standalone`, {
          ok: false,
          fallback: canDelegateHosted ? "delegated" : "unavailable",
          error: error instanceof Error ? error.message : String(error),
        });
        if (!canDelegateHosted) {
          const content = JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          });
          return {
            content,
            stop: false,
            toolMessage: this.buildAskAgentToolResultMessage(
              toolCall,
              content,
              true,
            ),
          };
        }
      }
    }

    const completeWithToolCalls =
      this.askAgentModelClient.completeWithToolCalls?.bind(
        this.askAgentModelClient,
      );
    if (!completeWithToolCalls) {
      const content = JSON.stringify({
        error: `Native web ${kind} is not available for this request.`,
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }

    try {
      const hostedTool = route.hostedTool;
      const prompt = buildNativeWebDelegationPrompt(kind, toolCall.input);
      const activitiesById = new Map<string, CoreWebActivity>();
      const citations: CoreWebCitation[] = [];
      const citationKeys = new Set<string>();
      const appendCitation = (citation: CoreWebCitation) => {
        const key = JSON.stringify([
          citation.url,
          citation.title ?? "",
          citation.startIndex ?? null,
          citation.endIndex ?? null,
          citation.citedText ?? "",
        ]);
        if (citationKeys.has(key)) return;
        citationKeys.add(key);
        citations.push(structuredClone(citation));
      };
      const iterationMessages: CoreModelMessage[] = [
        { role: "user", content: prompt.userPrompt },
      ];
      const textParts: string[] = [];
      let usage: CoreModelUsage | undefined;
      for (let pauseTurns = 0; ; pauseTurns += 1) {
        const result = await completeWithToolCalls({
          credential,
          model,
          reasoningEffort: "low",
          messages: [],
          instructions: prompt.systemPrompt,
          iterationMessages,
          tools: [],
          hostedTools: [hostedTool],
          maxTokens: 16_384,
          signal,
          onWebActivity: (activity) => {
            activitiesById.set(activity.id, structuredClone(activity));
            for (const citation of activity.citations ?? []) {
              appendCitation(citation);
            }
          },
          onWebCitations: (nextCitations) => {
            for (const citation of nextCitations) appendCitation(citation);
          },
        });
        if (result.text.trim()) textParts.push(result.text.trim());
        usage = mergeNativeWebUsage(usage, result.usage);
        if (result.stopReason !== "pause_turn") break;
        if (!result.assistantMessage) {
          throw new Error(
            `Provider native web ${kind} paused without replay state.`,
          );
        }
        if (pauseTurns >= CORE_NATIVE_WEB_MAX_PAUSE_TURNS) {
          throw new Error(
            `Provider native web continuation exceeded ${CORE_NATIVE_WEB_MAX_PAUSE_TURNS} pause turns.`,
          );
        }
        iterationMessages.push(result.assistantMessage);
      }
      const resultText = textParts.join("\n\n").trim();
      if (!resultText) {
        throw new Error(`Provider native web ${kind} returned no content.`);
      }
      const visibleResult: CoreNativeWebToolResult = {
        backend: "provider",
        provider: normalizeBrowserGatewayModelCredentialProviderId(
          credential.providerId,
        ),
        operation: kind,
        input: structuredClone(toolCall.input),
        activities: withoutActivityCitations([...activitiesById.values()]),
        content: resultText,
        citations,
        ...(usage ? { usage } : {}),
      };
      const content = JSON.stringify(visibleResult, null, 2);
      this.logAskAgentEvent(`ask-agent.tool.web_${kind}`, {
        ok: true,
        provider: visibleResult.provider,
        activities: visibleResult.activities.length,
        citations: visibleResult.citations.length,
      });
      return {
        content,
        modelResult: content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const content = JSON.stringify({ error: message });
      this.logAskAgentEvent(`ask-agent.tool.web_${kind}`, {
        ok: false,
        error: message,
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
  }

  /** Codex image search, run in the helper with the turn's own or lent sign-in. */
  private async executeAskAgentSearchImagesTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    preparedWebAccess: PreparedAskAgentWebAccess,
    credential: BrowserGatewayModelCredentialRecord | undefined,
    model: string,
    signal: AbortSignal,
  ): Promise<AskAgentToolExecutionResult> {
    const lentCredential = preparedWebAccess.lentWebCredential;
    const searchCredential = lentCredential ?? credential;
    let content: string;
    let error: string | undefined;
    try {
      const result =
        preparedWebAccess.policy.imageSearch && searchCredential
          ? await this.askAgentModelClient.searchImages?.({
              credential: searchCredential,
              model: lentCredential ? CODEX_DEFAULT_MODEL : model,
              input: toolCall.input,
              settings: preparedWebAccess.policy.settings,
              signal,
            })
          : undefined;
      if (!result) {
        throw new Error(
          "Image search is not available for this request. It needs a ChatGPT/Codex sign-in.",
        );
      }
      content = JSON.stringify(result, null, 2);
    } catch (caught) {
      if (signal.aborted) throw caught;
      error = caught instanceof Error ? caught.message : String(caught);
      content = JSON.stringify({ error });
    }
    this.logAskAgentEvent("ask-agent.tool.search_images", {
      ok: error === undefined,
      ...(error !== undefined ? { error } : {}),
    });
    return {
      content,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(
        toolCall,
        content,
        error !== undefined,
      ),
    };
  }

  private async executeAskAgentSafeProjectlessTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    preparedWebAccess: PreparedAskAgentWebAccess,
    credential: BrowserGatewayModelCredentialRecord | undefined,
    model: string,
    modelOwnerId: string,
    signal: AbortSignal,
    turnContext?: AskAgentToolTurnContext,
    mcpInvocation?: { readonly sessionId: string; readonly turnId: string },
  ): Promise<AskAgentToolExecutionResult> {
    const startedAt = Date.now();
    if (toolCall.name === "web_search" || toolCall.name === "web_fetch") {
      const lentCredential = preparedWebAccess.lentWebCredential;
      if (lentCredential) {
        return await this.executeAskAgentNativeWebTool(
          toolCall,
          preparedWebAccess.policy,
          lentCredential,
          CODEX_DEFAULT_MODEL,
          signal,
          true,
        );
      }
      if (!credential) {
        throw new Error(
          "browser_gateway_native_web_unavailable:credential_missing",
        );
      }
      return await this.executeAskAgentNativeWebTool(
        toolCall,
        preparedWebAccess.policy,
        credential,
        model,
        signal,
      );
    }
    if (toolCall.name === "search_images") {
      return await this.executeAskAgentSearchImagesTool(
        toolCall,
        preparedWebAccess,
        credential,
        model,
        signal,
      );
    }
    const mcpBridgeTarget = preparedWebAccess.target;
    if (
      MCP_TOOL_BRIDGE_TOOL_NAMES.includes(toolCall.name) ||
      toolCall.name.includes("__")
    ) {
      return await this.executeAskAgentMcpTool(
        toolCall,
        mcpBridgeTarget,
        signal,
        preparedWebAccess.standaloneMcpTurn,
        mcpInvocation,
      );
    }

    if (
      toolCall.name === ASK_AGENT_FOLDER_ACCESS_TOOL_NAME &&
      mcpInvocation &&
      (await this.askAgentSandbox?.isAvailable()) === true
    ) {
      return await this.executeAskAgentFolderAccessTool(toolCall, signal);
    }

    if (
      isAskAgentSandboxToolName(toolCall.name) &&
      mcpInvocation &&
      (await this.askAgentSandbox?.isAvailable()) === true
    ) {
      return await this.executeAskAgentSandboxTool(
        toolCall,
        toolCall.name,
        mcpInvocation,
        signal,
      );
    }

    if (
      !ASK_AGENT_SAFE_PROJECTLESS_TOOL_NAMES.includes(
        toolCall.name as (typeof ASK_AGENT_SAFE_PROJECTLESS_TOOL_NAMES)[number],
      )
    ) {
      const content = `Ask Agent cannot execute \`${toolCall.name}\` because it is projectless/read-only. Only safe session UI tools and explicitly granted read-only local file/list/search tools are available.`;
      this.logAskAgentEvent("ask-agent.tool.denied", {
        toolName: toolCall.name,
        ok: false,
        error: "ask_agent_tool_not_allowed",
      });
      return {
        content,
        stop: true,
        outcome: "model_final",
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }

    if (toolCall.name === "generate_image") {
      return await this.executeAskAgentGenerateImageTool(
        toolCall,
        mcpBridgeTarget,
        modelOwnerId,
        credential,
        signal,
      );
    }

    if (
      toolCall.name === "manage_memory" ||
      toolCall.name === "recall_memory"
    ) {
      return await this.executeAskAgentAutonomousMemoryTool(toolCall);
    }

    if (toolCall.name === "present_images") {
      return await this.executeAskAgentPresentImagesTool(
        toolCall,
        preparedWebAccess.policy.settings,
        signal,
        mcpInvocation?.turnId,
      );
    }

    if (isWebImageToolName(toolCall.name)) {
      return await this.executeAskAgentWebImageTool(
        toolCall,
        toolCall.name,
        preparedWebAccess.policy.settings,
        signal,
        mcpInvocation?.turnId,
      );
    }

    if (toolCall.name === "list_models") {
      const respond = (
        result: unknown,
        isError = false,
      ): AskAgentToolExecutionResult => {
        const content = JSON.stringify(result);
        return {
          content,
          stop: false,
          toolMessage: this.buildAskAgentToolResultMessage(
            toolCall,
            content,
            isError,
          ),
        };
      };
      try {
        discoverModels([], toolCall.input);
      } catch {
        return respond(
          {
            status: "invalid_model_discovery_input",
            error: "Invalid list_models input",
          },
          true,
        );
      }
      const snapshot = this.getModelCatalogSnapshot(modelOwnerId);
      if (!snapshot) {
        return respond(
          {
            status: "model_catalog_unavailable",
            error:
              "The configured model catalog could not be read. Check provider configuration and try again.",
          },
          true,
        );
      }
      return respond(discoverModels(snapshot.models, toolCall.input));
    }

    if (toolCall.name === "todo_write") {
      const { content, todos } = handleTodoWrite(
        toolCall.input as unknown as TodoToolInput,
      );
      this.askAgentController.setTodos(todos);
      this.logAskAgentEvent("ask-agent.tool.todo_write", {
        ok: true,
        todos: todos.length,
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
      };
    }

    if (toolCall.name === "read_file") {
      return await this.executeAskAgentReadFileTool(toolCall);
    }

    if (toolCall.name === "list_files") {
      return await this.executeAskAgentListFilesTool(toolCall);
    }

    if (toolCall.name === "search_files") {
      return await this.executeAskAgentSearchFilesTool(toolCall);
    }

    if (toolCall.name === "ask_user") {
      const questionRequest = this.buildAskAgentQuestionRequest(toolCall);
      if (!questionRequest || "error" in questionRequest) {
        const content = JSON.stringify({
          error:
            questionRequest?.error ??
            "ask_user requires at least one question and visible context in this tool call through top-level context or questions[].context. Preceding assistant messages are intentionally not used because the question card must remain self-contained.",
        });
        return {
          content,
          stop: false,
          toolMessage: this.buildAskAgentToolResultMessage(
            toolCall,
            content,
            true,
          ),
        };
      }
      this.askAgentController.setQuestionRequest(questionRequest);
      const content = JSON.stringify({
        ok: true,
        pendingQuestionId: toolCall.id,
      });
      this.logAskAgentEvent("ask-agent.tool.ask_user", {
        ok: true,
        questionId: toolCall.id,
        questionCount: questionRequest.questions.length,
      });
      return {
        content: "I need your input before continuing.",
        stop: true,
        outcome: "model_question",
        toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
        modelResult: content,
      };
    }

    return this.executeAskAgentFinalStatusTool(
      toolCall,
      startedAt,
      turnContext,
    );
  }

  /**
   * request_folder_access: the agent proposes a folder and the user grants
   * it on a card, instead of typing the path in the access panel. Granting
   * an existing folder can only be approved on this computer; creating a
   * new empty folder under ~/AgentLink can be approved from any signed-in
   * client, since there is nothing in it yet to read or change.
   */
  private async executeAskAgentFolderAccessTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    signal: AbortSignal,
  ): Promise<AskAgentToolExecutionResult> {
    const finish = (payload: Record<string, unknown>, isError: boolean) => {
      const content = JSON.stringify(payload);
      this.logAskAgentEvent(
        `ask-agent.tool.${ASK_AGENT_FOLDER_ACCESS_TOOL_NAME}`,
        {
          ok: !isError,
          status: String(payload.status ?? payload.error ?? ""),
        },
      );
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          isError,
        ),
      };
    };
    const input = toolCall.input;
    const access =
      input.access === undefined || input.access === "commands"
        ? ("commands" as const)
        : input.access === "read" || input.access === "read_commands"
          ? input.access
          : null;
    const reason =
      typeof input.reason === "string"
        ? input.reason.trim().slice(0, 1_000)
        : "";
    if (typeof input.path !== "string" || !input.path.trim() || !access) {
      return finish(
        {
          error:
            'invalid_input: pass path (absolute or ~/...) and access "read", "read_commands" or "commands"',
        },
        true,
      );
    }
    if (input.create !== undefined && typeof input.create !== "boolean") {
      return finish({ error: "invalid_input: create must be a boolean" }, true);
    }
    const expanded = expandHomePath(input.path);
    if (!path.isAbsolute(expanded)) {
      return finish(
        {
          error:
            "path_not_absolute: pass an absolute path or one starting with ~/",
        },
        true,
      );
    }
    const resolved = path.resolve(expanded);
    const homeReal = await fs.realpath(os.homedir()).catch(() => os.homedir());

    // The canonical target: the real path of what exists, plus any missing
    // folders below it. Links in existing parents are followed here, so a
    // link cannot make a folder look like it is under ~/AgentLink.
    let existing = resolved;
    const missing: string[] = [];
    let existingReal: string | undefined;
    for (;;) {
      existingReal = await fs.realpath(existing).catch(() => undefined);
      if (existingReal) break;
      const parent = path.dirname(existing);
      if (parent === existing) break;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
    if (!existingReal) {
      return finish({ error: "path_not_found" }, true);
    }
    const target = path.join(existingReal, ...missing);
    const create = missing.length > 0;
    if (create && input.create !== true) {
      return finish(
        {
          error: `path_not_found: ${target} does not exist; pass create: true to create it (inside the user's home folder)`,
        },
        true,
      );
    }
    if (
      create &&
      (!this.isPathInsideRoot(target, homeReal) || target === homeReal)
    ) {
      return finish(
        {
          error:
            "create_outside_home: new folders can only be created inside the user's home folder, for example ~/AgentLink/<task-name>",
        },
        true,
      );
    }
    if (!create) {
      const stat = await fs.stat(target).catch(() => null);
      const covered =
        access !== "read"
          ? (access === "commands"
              ? await this.askAgentWritableCommandRoots()
              : await this.askAgentCommandRoots()
            ).some((root) => this.isPathInsideRoot(target, root))
          : this.listAskAgentGrants().some((grant) =>
              grant.kind === "directory"
                ? this.isPathInsideRoot(target, grant.rootPath)
                : grant.rootPath === target,
            );
      if (covered && stat) {
        return finish(
          { status: "already_granted", path: target, access },
          false,
        );
      }
      // Fail before the card if the grant itself would be refused.
      const check = await this.addAskAgentGrant(target, access, {
        dryRun: true,
      });
      if (!check.ok) {
        return finish(
          {
            error: check.message
              ? `${check.error}: ${check.message}`
              : check.error,
          },
          true,
        );
      }
    } else if (
      access !== "read" &&
      (await this.askAgentSandbox?.isAvailable()) !== true
    ) {
      return finish({ error: "commands_unavailable" }, true);
    }
    if (
      this.askAgentMemoryProposalBridge.getPendingApproval() ||
      this.askAgentController.getPendingApproval()
    ) {
      return finish(
        {
          status: "approval_pending",
          error: "Another approval is already pending",
        },
        true,
      );
    }
    const agentLinkFolder = path.join(homeReal, "AgentLink");
    const anyDevice =
      create &&
      this.isPathInsideRoot(target, agentLinkFolder) &&
      target !== agentLinkFolder;
    const id = `${ASK_AGENT_ACCESS_APPROVAL_PREFIX}${randomUUID()}`;
    const displayPath = this.isPathInsideRoot(target, homeReal)
      ? `~${target.slice(homeReal.length)}`
      : target;
    const request: ApprovalRequest = {
      kind: "write",
      id,
      filePath: displayPath,
      writeOperation: create ? "create" : "modify",
      writeChoices: [
        {
          label: create ? "Create folder and allow" : "Allow access",
          value: "accept",
          isPrimary: true,
        },
      ],
      detail: [
        reason ? `Why: ${reason}` : undefined,
        create
          ? `AgentLink creates this empty folder: ${target}`
          : `Folder: ${target}`,
        access === "commands"
          ? "Ask Agent can read this folder, create and edit files in it without asking, and ask to run commands there. Agent instruction files still ask, and each command asks first unless a saved rule or Approve for Me allows it. You can turn edits without asking off in Manage access."
          : access === "read_commands"
            ? "Ask Agent can read this folder and ask to run read-only commands there. Commands cannot change anything inside the folder, and Ask Agent cannot edit files in it. Each command asks first unless a saved rule or Approve for Me allows it."
            : "Ask Agent can read, list and search this folder.",
        anyDevice
          ? undefined
          : "Only the computer running AgentLink can approve this; other devices can only reject it.",
        "Access lasts until AgentLink restarts, and you can revoke it from the local access panel.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
    if (!anyDevice) {
      this.askAgentThisMachineOnlyApprovals.set(id, {
        error: "grant_requires_this_machine",
        message:
          "Access to an existing folder can only be approved on the computer running AgentLink. From here you can only reject it.",
      });
    }
    let accepted = false;
    let rejectionReason: string | undefined;
    // Approve for Me (only turned on from this computer) covers a new empty
    // folder under ~/AgentLink, the same kind any device may approve.
    // Existing folders keep asking: they may hold anything.
    if (
      anyDevice &&
      (await this.askAgentCommandPolicy.snapshot()).approveForMe
    ) {
      this.logAskAgentEvent("ask-agent.folder-access", {
        ok: true,
        by: "approve-for-me",
        access,
      });
      accepted = true;
    } else {
      if (anyDevice) {
        this.askAgentApproveForMeRechecks.set(id, async () => "accept");
      }
      try {
        const decision = this.askAgentController.requestApproval(
          request,
          signal,
        );
        // Handled below; this only stops an unhandled rejection if publishing
        // fails first and the approval is released.
        decision.catch(() => undefined);
        const response = await this.buildAskAgentResponse();
        await this.publishAskAgentSnapshot(response.snapshot);
        const result = await decision;
        accepted = result.decision === "accept";
        if (
          typeof result.rejectionReason === "string" &&
          result.rejectionReason.trim()
        ) {
          rejectionReason = result.rejectionReason.trim();
        }
      } catch {
        // Publishing can fail after the card is registered; withdraw it so it
        // does not block later approvals with nothing left to answer it.
        this.askAgentController.releaseApproval(id);
        return finish(
          {
            status: "cancelled",
            error: "Folder access approval was cancelled",
          },
          true,
        );
      } finally {
        this.askAgentThisMachineOnlyApprovals.delete(id);
        this.askAgentApproveForMeRechecks.delete(id);
      }
    }
    if (!accepted) {
      return finish(
        {
          status: "rejected_by_user",
          error: "The user declined folder access",
          ...(rejectionReason ? { reason: rejectionReason } : {}),
        },
        true,
      );
    }
    const stopped = () =>
      finish(
        {
          status: "cancelled",
          error: "The turn was stopped before access was granted",
        },
        true,
      );
    const pathChanged = (detail = "the folder's location changed") =>
      finish(
        { error: `path_changed: ${detail} while the card was open` },
        true,
      );
    if (signal.aborted) return stopped();
    if (create) {
      // Create one level at a time. Each parent must still be the real
      // folder shown on the card, and the last level must be new: if it
      // appeared while the card was open it may hold anything, and only an
      // empty new folder can be approved from another device.
      let current = existingReal;
      for (const [index, segment] of missing.entries()) {
        if ((await fs.realpath(current).catch(() => undefined)) !== current) {
          return pathChanged();
        }
        current = path.join(current, segment);
        const last = index === missing.length - 1;
        try {
          await fs.mkdir(current, { mode: 0o755 });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "EEXIST") {
            return finish({ error: `create_failed: ${String(error)}` }, true);
          }
          if (last)
            return pathChanged("the folder was created by something else");
          const existingStat = await fs.lstat(current).catch(() => null);
          if (!existingStat?.isDirectory()) return pathChanged();
        }
      }
      if ((await fs.realpath(target).catch(() => undefined)) !== target) {
        return pathChanged();
      }
      if (signal.aborted) {
        await fs.rmdir(target).catch(() => undefined);
        return stopped();
      }
    }
    const added = await this.addAskAgentGrant(target, access, {
      expectedRealPath: target,
      signal,
      // Approving the folder approves working in it: edits there apply
      // without a card (instruction files and commands still ask).
      editsWithoutAsking: access === "commands",
    });
    if (!added.ok) {
      return finish(
        {
          error: added.message
            ? `${added.error}: ${added.message}`
            : added.error,
        },
        true,
      );
    }
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
    return finish(
      { status: "granted", path: added.realPath, access, created: create },
      false,
    );
  }

  private async executeAskAgentSandboxTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    toolName: AskAgentSandboxToolName,
    invocation: { readonly sessionId: string; readonly turnId: string },
    signal: AbortSignal,
  ): Promise<AskAgentToolExecutionResult> {
    const result = await this.askAgentSandbox!.execute({
      sessionId: invocation.sessionId,
      turnId: invocation.turnId,
      toolName,
      input: toolCall.input,
      signal,
      commandRoots: await this.askAgentCommandRoots(),
      readOnlyCommandRoots: await this.askAgentReadOnlyCommandRoots(),
      requestApproval: (proposal) =>
        this.requestAskAgentCommandApproval(proposal, signal),
      requestNetworkApproval: (proposal) =>
        this.requestAskAgentNetworkApproval(proposal, signal),
      requestEditApproval: (proposal) =>
        this.requestAskAgentEditApproval(proposal),
      isCommandRootGranted: async (root) =>
        (await this.askAgentCommandRoots()).includes(root),
    });
    this.logAskAgentEvent(`ask-agent.tool.${toolName}`, {
      ok: !result.isError,
      ...(result.resultImages ? { images: result.resultImages.length } : {}),
      ...(result.resultDocuments
        ? { documents: result.resultDocuments.length }
        : {}),
    });
    return {
      content: result.content,
      stop: false,
      ...(result.resultImages ? { resultImages: result.resultImages } : {}),
      ...(result.resultDocuments
        ? { resultDocuments: result.resultDocuments }
        : {}),
      toolMessage: this.buildAskAgentToolResultMessage(
        toolCall,
        result.content,
        result.isError,
      ),
    };
  }

  /**
   * Folders currently granted for commands, read-only or not. A grant
   * stores the canonical path it was made for; if that path now resolves
   * somewhere else (for example it was replaced with a symlink), the grant
   * no longer applies rather than moving to the new target.
   */
  private async askAgentCommandRoots(
    filter: "all" | "writable" | "read-only" = "all",
  ): Promise<string[]> {
    const roots = await Promise.all(
      this.askAgentSessionStore
        .getReadGrants()
        .filter(
          (grant) =>
            grant.kind === "directory" &&
            (filter === "writable"
              ? grant.access === "commands"
              : filter === "read-only"
                ? grant.access === "read_commands"
                : grant.access === "commands" ||
                  grant.access === "read_commands"),
        )
        .map(async (grant) =>
          (await fs.realpath(grant.rootPath).catch(() => null)) ===
          grant.rootPath
            ? grant.rootPath
            : null,
        ),
    );
    return [...new Set(roots.filter((root): root is string => Boolean(root)))];
  }

  /** Folders granted for commands that can also write and be edited. */
  private askAgentWritableCommandRoots(): Promise<string[]> {
    return this.askAgentCommandRoots("writable");
  }

  /** Folders granted for read-only commands. */
  private askAgentReadOnlyCommandRoots(): Promise<string[]> {
    return this.askAgentCommandRoots("read-only");
  }

  /** Stop command access to a folder no remaining commands grant covers. */
  private async revokeAskAgentCommandRootIfUncovered(
    root: string,
  ): Promise<void> {
    if ((await this.askAgentCommandRoots()).includes(root)) return;
    await this.askAgentSandbox
      ?.revokeCommandRoot(root)
      .catch((error: unknown) =>
        logHelper(`ask-agent command grant revoke: ${String(error)}`),
      );
  }

  /**
   * Decide a sandboxed command in a granted folder: saved rules and Approve
   * for Me can run or refuse it without a card; otherwise the user sees a
   * Run / Reject card, which any signed-in client can answer. Saving rules
   * from the card is limited to this machine by the approval route.
   *
   * A command asking to run outside the sandbox always shows a card (only
   * Forbidden rules apply), without rule rows, and the approval route only
   * accepts Run from this machine.
   */
  private async requestAskAgentCommandApproval(
    proposal: AskAgentCommandApprovalProposal,
    signal: AbortSignal,
  ): Promise<AskAgentCommandApprovalDecision> {
    const unsandboxed = proposal.sandbox === "unsandboxed";
    const policy = await this.askAgentCommandPolicy.evaluate({
      sessionId: proposal.sessionId,
      root: proposal.root,
      command: proposal.command,
    });
    if (policy.decision === "forbidden") {
      this.logAskAgentEvent("ask-agent.command-approval", {
        ok: true,
        decision: "forbidden",
      });
      return {
        decision: "deny",
        reason: "Command forbidden by a saved Ask Agent command rule",
      };
    }
    if (policy.decision === "allow" && !unsandboxed) {
      this.logAskAgentEvent("ask-agent.command-approval", {
        ok: true,
        decision: "allow",
        by: policy.by,
        network: proposal.network,
        background: proposal.background,
      });
      return { decision: "run" };
    }
    if (
      this.askAgentMemoryProposalBridge.getPendingApproval() ||
      this.askAgentController.getPendingApproval()
    ) {
      throw new Error("ask_agent_approval_pending");
    }
    const request: ApprovalRequest = {
      kind: "command",
      id: `${ASK_AGENT_COMMAND_APPROVAL_PREFIX}${randomUUID()}`,
      command: proposal.command,
      cwd: proposal.cwd,
      // Rules never approve running outside the sandbox, so offer none.
      ...(unsandboxed || policy.decision !== "ask"
        ? {}
        : { subCommands: policy.subCommands }),
      ...(proposal.reason ? { reason: proposal.reason } : {}),
      commandSandbox: {
        writableRoot: proposal.root,
        network: proposal.network,
        ...(unsandboxed ? { unsandboxed: true } : {}),
        ...(proposal.sandbox === "workspace-read" ? { readOnly: true } : {}),
        ...(proposal.background
          ? { background: true, timeoutMs: proposal.timeoutMs }
          : {}),
      },
    };
    // Turning Approve for Me on while this card is open runs it, as in
    // VS Code, when the policy would now have run it without a card.
    this.askAgentApproveForMeRechecks.set(request.id, async () =>
      !unsandboxed &&
      (
        await this.askAgentCommandPolicy.evaluate({
          sessionId: proposal.sessionId,
          root: proposal.root,
          command: proposal.command,
        })
      ).decision === "allow"
        ? "run-once"
        : null,
    );
    let answer: Awaited<ReturnType<AskAgentController["requestApproval"]>>;
    try {
      const decision = this.askAgentController.requestApproval(request, signal);
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      answer = await decision;
    } finally {
      this.askAgentApproveForMeRechecks.delete(request.id);
    }
    // Defence in depth: the card has no rule rows for an escalation.
    const result = unsandboxed ? { ...answer, rules: undefined } : answer;
    this.logAskAgentEvent("ask-agent.command-approval", {
      ok: true,
      decision: result.decision,
      sandbox: proposal.sandbox,
      network: proposal.network,
      rules: result.rules?.filter((rule) => rule.scope !== "skip").length ?? 0,
    });
    if (result.decision !== "run-once" && result.decision !== "edit") {
      return {
        decision: "reject",
        ...(typeof result.rejectionReason === "string" &&
        result.rejectionReason.trim()
          ? { reason: result.rejectionReason.trim() }
          : {}),
      };
    }
    // The approval route only lets rules through from this machine.
    if (result.rules?.length) {
      await this.askAgentCommandPolicy.saveCardRules({
        sessionId: proposal.sessionId,
        root: proposal.root,
        rules: result.rules,
      });
      await this.publishAskAgentCommandPolicy();
    }
    // "Save Rules & Run" reports run-once with the edited command.
    const edited =
      typeof result.editedCommand === "string" &&
      result.editedCommand.trim() &&
      result.editedCommand !== proposal.command
        ? result.editedCommand
        : undefined;
    // Forbidden rules apply to what will actually run, including a rule
    // saved on this card and a command edited on it.
    const after = await this.askAgentCommandPolicy.evaluate({
      sessionId: proposal.sessionId,
      root: proposal.root,
      command: edited ?? proposal.command,
    });
    if (after.decision === "forbidden") {
      return {
        decision: "deny",
        reason: "Command forbidden by a saved Ask Agent command rule",
      };
    }
    return edited ? { decision: "edit", command: edited } : { decision: "run" };
  }

  /**
   * Decide a file change in a granted folder. Approve for Me applies it
   * without a card, except for agent instruction and configuration files,
   * which always ask and which only this computer can approve. Otherwise
   * any signed-in client can apply or reject the change on a card showing
   * its diff.
   */
  private async requestAskAgentEditApproval(
    proposal: AskAgentEditApprovalProposal,
  ): Promise<AskAgentCommandApprovalDecision> {
    const { signal } = proposal;
    // read_file hides secrets in these files, so the agent only saw a
    // redacted copy. Writing it back would replace the real values, and
    // the diff would show them on the card.
    if (
      proposal.operation === "modified" &&
      isStructuredConfigPath(proposal.path)
    ) {
      const current = await fs
        .readFile(proposal.path, "utf-8")
        .catch(() => undefined);
      if (
        current === undefined ||
        getStructuredSecretRedactionMetadata(
          redactStructuredSecrets(proposal.path, current),
        )
      ) {
        return {
          decision: "deny",
          reason:
            "edit_refused_secrets: this settings file contains values hidden from you; ask the user to make this change",
        };
      }
    }
    const policy = await this.askAgentCommandPolicy.snapshot();
    if (policy.approveForMe && !proposal.protected) {
      this.logAskAgentEvent("ask-agent.edit-approval", {
        ok: true,
        decision: "allow",
        by: "approve-for-me",
      });
      return { decision: "run" };
    }
    if (
      !proposal.protected &&
      this.askAgentSessionStore
        .getReadGrants()
        .some(
          (grant) =>
            grant.access === "commands" &&
            grant.editsWithoutAsking === true &&
            this.isPathInsideRoot(proposal.path, grant.rootPath),
        )
    ) {
      this.logAskAgentEvent("ask-agent.edit-approval", {
        ok: true,
        decision: "allow",
        by: "folder-edits-without-asking",
      });
      return { decision: "run" };
    }
    if (
      this.askAgentMemoryProposalBridge.getPendingApproval() ||
      this.askAgentController.getPendingApproval()
    ) {
      throw new Error("ask_agent_approval_pending");
    }
    if (proposal.diff.length > ASK_AGENT_EDIT_DIFF_MAX_CHARS) {
      return {
        decision: "deny",
        reason: `edit_too_large_to_review: the change is too long to show on an approval card (over ${ASK_AGENT_EDIT_DIFF_MAX_CHARS} characters of diff); split it into smaller apply_diff edits`,
      };
    }
    const diff = proposal.diff;
    const id = `${ASK_AGENT_EDIT_APPROVAL_PREFIX}${randomUUID()}`;
    const request: ApprovalRequest = {
      kind: "write",
      id,
      filePath: proposal.path,
      writeOperation: proposal.operation === "created" ? "create" : "modify",
      writeChoices: [
        {
          label: proposal.operation === "created" ? "Create" : "Apply",
          value: "accept",
          isPrimary: true,
        },
      ],
      detail: [
        proposal.protected
          ? "This is an agent instruction or configuration file. Only the computer running AgentLink can approve this change; other devices can only reject it."
          : undefined,
        diff,
      ]
        .filter(Boolean)
        .join("\n\n"),
    };
    if (proposal.protected) {
      this.askAgentThisMachineOnlyApprovals.set(id, {
        error: "protected_edit_requires_this_machine",
        message:
          "Changes to agent instruction or configuration files can only be approved on the computer running AgentLink. From here you can only reject it.",
      });
    }
    // Approve for Me turned on while the card is open applies an ordinary
    // edit; instruction files keep asking.
    if (!proposal.protected) {
      this.askAgentApproveForMeRechecks.set(id, async () => "accept");
    }
    try {
      const decision = this.askAgentController.requestApproval(request, signal);
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
      const result = await decision;
      this.logAskAgentEvent("ask-agent.edit-approval", {
        ok: true,
        decision: result.decision,
        protected: proposal.protected,
      });
      if (result.decision !== "accept") {
        return {
          decision: "reject",
          ...(typeof result.rejectionReason === "string" &&
          result.rejectionReason.trim()
            ? { reason: result.rejectionReason.trim() }
            : {}),
        };
      }
      return { decision: "run" };
    } finally {
      this.askAgentThisMachineOnlyApprovals.delete(id);
      this.askAgentApproveForMeRechecks.delete(id);
    }
  }

  /**
   * Decide one public destination for a granted-folder command that asked
   * for the network. Destination rules allow it without a card; otherwise
   * destination cards are queued and shown one at a time. Any signed-in
   * client can allow once; saving a rule is limited to this machine by the
   * approval route. A destination is refused when another kind of approval
   * (such as a command card) is open, and its card is withdrawn when the
   * command ends.
   */
  private requestAskAgentNetworkApproval(
    proposal: AskAgentNetworkApprovalProposal,
    turnSignal: AbortSignal,
  ): Promise<"allow-once" | "reject"> {
    const signal = AbortSignal.any([turnSignal, proposal.signal]);
    const run = () => this.decideAskAgentNetworkDestination(proposal, signal);
    const next = this.askAgentNetworkApprovals.then(run, run);
    this.askAgentNetworkApprovals = next.catch(() => undefined);
    return next.catch(() => "reject" as const);
  }

  private async decideAskAgentNetworkDestination(
    proposal: AskAgentNetworkApprovalProposal,
    signal: AbortSignal,
  ): Promise<"allow-once" | "reject"> {
    if (signal.aborted) return "reject";
    const { destination } = proposal;
    const target = {
      sessionId: proposal.sessionId,
      root: proposal.root,
      protocol: destination.protocol,
      host: destination.host,
      port: destination.port,
    };
    // Checked after queueing, so a rule saved on an earlier card applies.
    if (await this.askAgentCommandPolicy.isDestinationAllowed(target)) {
      this.logAskAgentEvent("ask-agent.network-approval", {
        ok: true,
        decision: "allow",
        by: "rule",
      });
      return "allow-once";
    }
    if (
      this.askAgentMemoryProposalBridge.getPendingApproval() ||
      this.askAgentController.getPendingApproval()
    ) {
      this.logAskAgentEvent("ask-agent.network-approval", {
        ok: false,
        decision: "reject",
        error: "approval_pending",
      });
      return "reject";
    }
    const requestId = `${ASK_AGENT_NETWORK_APPROVAL_PREFIX}${randomUUID()}`;
    const request: ApprovalRequest = {
      kind: "network",
      id: requestId,
      managedNetwork: {
        requestId: destination.requestId,
        sessionId: proposal.sessionId,
        auditId: requestId,
        terminalId: "ask-agent",
        commandId: proposal.commandId,
        generation: 1,
        command: proposal.command,
        cwd: proposal.cwd,
        ...(proposal.reason ? { reason: proposal.reason } : {}),
        host: destination.host,
        protocol: destination.protocol,
        port: destination.port,
        address: destination.address,
        family: destination.family,
        dnsAnswers: destination.dnsAnswers.map((answer) => ({ ...answer })),
        destinationClass: "public",
      },
    };
    const decision = this.askAgentController.requestApproval(request, signal);
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
    let result: DecisionMessage;
    try {
      result = await decision;
    } catch {
      // The command ended or the turn stopped: withdraw the card.
      const withdrawn = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(withdrawn.snapshot);
      this.logAskAgentEvent("ask-agent.network-approval", {
        ok: true,
        decision: "withdrawn",
      });
      return "reject";
    }
    // An answer that lands after the command ended allows and saves nothing.
    if (signal.aborted) return "reject";
    const scope =
      result.decision === "allow-session"
        ? "session"
        : result.decision === "allow-project"
          ? "project"
          : result.decision === "allow-global"
            ? "global"
            : undefined;
    this.logAskAgentEvent("ask-agent.network-approval", {
      ok: true,
      decision: result.decision,
    });
    if (result.decision !== "allow-once" && !scope) return "reject";
    // The approval route only lets rules through from this machine.
    if (scope) {
      await this.askAgentCommandPolicy.saveDestination({ ...target, scope });
      await this.publishAskAgentCommandPolicy();
    }
    return "allow-once";
  }

  /**
   * After Approve for Me is turned on, answer the open command or edit card
   * if Approve for Me would now have let it through without a card.
   */
  private async applyApproveForMeToPendingApproval(): Promise<void> {
    const pending = this.askAgentController.getPendingApproval();
    const recheck = pending
      ? this.askAgentApproveForMeRechecks.get(pending.id)
      : undefined;
    if (!pending || !recheck) return;
    const decision = await recheck();
    if (!decision) return;
    if (
      this.askAgentController.submitApproval({
        type: "decision",
        id: pending.id,
        decision,
      })
    ) {
      this.logAskAgentEvent("ask-agent.approve-for-me.pending", {
        ok: true,
        kind: pending.kind,
      });
      const response = await this.buildAskAgentResponse();
      await this.publishAskAgentSnapshot(response.snapshot);
    }
  }

  /**
   * Publish saved command rules and Approve for Me to every client. Chat-only
   * rules are left out: they are temporary and belong to one chat.
   */
  private async publishAskAgentCommandPolicy(
    options: { readonly publish?: boolean } = {},
  ): Promise<void> {
    this.askAgentSessionStore.setCommandPolicy(
      await this.askAgentCommandPolicy.snapshot(),
    );
    if (options.publish === false) return;
    const response = await this.buildAskAgentResponse();
    await this.publishAskAgentSnapshot(response.snapshot);
  }

  /** Copy this chat's attached files into its scratch folder's inputs/. */
  private async syncAskAgentSandboxInputs(sessionId: string): Promise<void> {
    const files = this.askAgentSessionStore
      .getHistorySnapshot()
      .sessions.find((session) => session.id === sessionId)
      ?.messages.flatMap((message) => [
        ...(message.media?.images ?? []),
        ...(message.media?.documents ?? []),
      ])
      .map(({ name, base64 }) => ({ name, base64 }));
    if (!files?.length) return;
    await this.askAgentSandbox
      ?.syncInputs(sessionId, files)
      .catch((error: unknown) =>
        logHelper(`ask-agent sandbox inputs unavailable: ${String(error)}`),
      );
  }

  private async executeAskAgentAutonomousMemoryTool(
    toolCall: BrowserGatewayAskAgentToolCall,
  ): Promise<AskAgentToolExecutionResult> {
    const context = {
      sessionId: this.askAgentSessionStore.getActiveSessionId(),
      isBackground: false,
      observedAt: new Date().toISOString(),
    };
    const result =
      toolCall.name === "manage_memory"
        ? await handleManageMemory(
            toolCall.input as unknown as ManageMemoryToolInput,
            context,
            this.askAgentAutonomousMemoryRuntime,
          )
        : await handleRecallMemory(
            toolCall.input as unknown as RecallMemoryToolInput,
            context,
            this.askAgentAutonomousMemoryRuntime,
          );
    const media = askAgentMediaFromToolResult(result);
    this.logAskAgentEvent(`ask-agent.tool.${toolCall.name}`, {
      ok: result.isError !== true,
      memoryMode: this.askAgentAutonomousMemoryRuntime.getResolution().mode,
    });
    return {
      content: media.content,
      modelContent: media.modelContent,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(
        toolCall,
        media.content,
        result.isError === true,
        media.modelContent,
      ),
    };
  }

  private async resolveAskAgentGrantedPath(inputPath: unknown): Promise<{
    path: string;
    grantId: string;
    rootPath: string;
  } | null> {
    if (typeof inputPath !== "string" || !inputPath.trim()) return null;
    // The chat's sandboxed scratch folder is implicitly readable, and
    // relative paths resolve inside it.
    const scratchRoot =
      this.askAgentSandbox && (await this.askAgentSandbox.isAvailable())
        ? await this.askAgentSandbox.existingWorkDirectory(
            this.askAgentSessionStore.getActiveSessionId(),
          )
        : undefined;
    const trimmed = inputPath.trim();
    const requested =
      scratchRoot && !path.isAbsolute(trimmed)
        ? path.resolve(scratchRoot, trimmed)
        : path.resolve(trimmed);
    const requestedRealPath = await fs.realpath(requested).catch(() => null);
    if (!requestedRealPath) return null;
    if (scratchRoot && this.isPathInsideRoot(requestedRealPath, scratchRoot)) {
      return {
        path: requestedRealPath,
        grantId: "sandbox-scratch",
        rootPath: scratchRoot,
      };
    }
    const grants = this.askAgentSessionStore.getReadGrants();
    for (const grant of grants) {
      const root = await fs.realpath(grant.rootPath).catch(() => null);
      if (!root) continue;
      if (grant.kind === "file") {
        if (requestedRealPath === root) {
          return { path: requestedRealPath, grantId: grant.id, rootPath: root };
        }
        continue;
      }
      if (this.isPathInsideRoot(requestedRealPath, root)) {
        return { path: requestedRealPath, grantId: grant.id, rootPath: root };
      }
    }
    return null;
  }

  private isPathInsideRoot(candidatePath: string, rootPath: string): boolean {
    const relative = path.relative(rootPath, candidatePath);
    return (
      !relative || (!relative.startsWith("..") && !path.isAbsolute(relative))
    );
  }

  private async executeAskAgentReadFileTool(
    toolCall: BrowserGatewayAskAgentToolCall,
  ): Promise<AskAgentToolExecutionResult> {
    const resolved = await this.resolveAskAgentGrantedPath(toolCall.input.path);
    if (!resolved) {
      const content = JSON.stringify({ error: "path_not_granted" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const stat = await fs.stat(resolved.path).catch(() => null);
    if (!stat?.isFile()) {
      const content = JSON.stringify({ error: "not_a_file" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const bytes = await fs.readFile(resolved.path);
    const raw = bytes.toString("utf-8");
    const structuredRedaction = isStructuredConfigPath(resolved.path)
      ? redactStructuredSecrets(resolved.path, raw)
      : undefined;
    // The baseline write_file and apply_diff need, for files the agent can
    // edit. Left out when secrets were hidden, so a redacted copy is never
    // written back over the real file.
    const editable =
      !getStructuredSecretRedactionMetadata(structuredRedaction) &&
      (await this.askAgentWritableCommandRoots()).some((root) =>
        this.isPathInsideRoot(resolved.path, root),
      );
    const visibleRaw = structuredRedaction?.content ?? raw;
    const offset = Math.max(
      1,
      Math.floor(Number(toolCall.input.offset ?? 1)) || 1,
    );
    const limit = Math.max(
      1,
      Math.min(200, Math.floor(Number(toolCall.input.limit ?? 120)) || 120),
    );
    const lines = visibleRaw.split("\n");
    const selected = lines.slice(offset - 1, offset - 1 + limit);
    const content = JSON.stringify({
      path: resolved.path,
      offset,
      totalLines: lines.length,
      truncated: offset - 1 + limit < lines.length,
      text: selected
        .map((line, index) => `${offset + index} | ${line}`)
        .join("\n")
        .slice(0, 100_000),
      ...(editable
        ? {
            contentHash: createHash("sha256").update(bytes).digest("hex"),
          }
        : {}),
      ...(getStructuredSecretRedactionMetadata(structuredRedaction)
        ? {
            redaction:
              getStructuredSecretRedactionMetadata(structuredRedaction),
          }
        : {}),
    });
    this.logAskAgentEvent("ask-agent.tool.read_file", {
      ok: true,
      grantId: resolved.grantId,
      bytes: raw.length,
    });
    return {
      content,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
    };
  }

  private async executeAskAgentListFilesTool(
    toolCall: BrowserGatewayAskAgentToolCall,
  ): Promise<AskAgentToolExecutionResult> {
    const resolved = await this.resolveAskAgentGrantedPath(toolCall.input.path);
    if (!resolved) {
      const content = JSON.stringify({ error: "path_not_granted" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const stat = await fs.stat(resolved.path).catch(() => null);
    if (!stat?.isDirectory()) {
      const content = JSON.stringify({ error: "not_a_directory" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const recursive = toolCall.input.recursive === true;
    const maxDepth = Math.max(
      0,
      Math.min(
        5,
        Math.floor(Number(toolCall.input.depth ?? (recursive ? 2 : 0))) || 0,
      ),
    );
    const entries: string[] = [];
    const visit = async (dir: string, depth: number): Promise<void> => {
      if (entries.length >= 200) return;
      const dirRealPath = await fs.realpath(dir).catch(() => null);
      if (
        !dirRealPath ||
        !this.isPathInsideRoot(dirRealPath, resolved.rootPath)
      ) {
        return;
      }
      const children = await fs.readdir(dirRealPath, { withFileTypes: true });
      for (const child of children) {
        if (entries.length >= 200) return;
        const childPath = path.join(dirRealPath, child.name);
        const childRealPath = await fs.realpath(childPath).catch(() => null);
        if (
          !childRealPath ||
          !this.isPathInsideRoot(childRealPath, resolved.rootPath)
        ) {
          continue;
        }
        const childStat = await fs.stat(childRealPath).catch(() => null);
        if (!childStat) continue;
        const rel = path.relative(resolved.path, childRealPath) || child.name;
        entries.push(childStat.isDirectory() ? `${rel}/` : rel);
        if (recursive && childStat.isDirectory() && depth < maxDepth) {
          await visit(childRealPath, depth + 1);
        }
      }
    };
    await visit(resolved.path, 0);
    const content = JSON.stringify({
      path: resolved.path,
      entries,
      truncated: entries.length >= 200,
    });
    this.logAskAgentEvent("ask-agent.tool.list_files", {
      ok: true,
      grantId: resolved.grantId,
      entries: entries.length,
    });
    return {
      content,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
    };
  }

  private async executeAskAgentSearchFilesTool(
    toolCall: BrowserGatewayAskAgentToolCall,
  ): Promise<AskAgentToolExecutionResult> {
    const resolved = await this.resolveAskAgentGrantedPath(toolCall.input.path);
    const pattern =
      typeof toolCall.input.regex === "string" ? toolCall.input.regex : "";
    if (!resolved || !pattern) {
      const content = JSON.stringify({
        error: resolved ? "missing_regex" : "path_not_granted",
      });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    let regex: RegExp;
    try {
      regex = new RegExp(pattern, "i");
    } catch {
      const content = JSON.stringify({ error: "invalid_regex" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const stat = await fs.stat(resolved.path).catch(() => null);
    if (!stat) {
      const content = JSON.stringify({ error: "path_not_found" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const maxResults = Math.max(
      1,
      Math.min(100, Math.floor(Number(toolCall.input.max_results ?? 50)) || 50),
    );
    const filePattern =
      typeof toolCall.input.file_pattern === "string"
        ? toolCall.input.file_pattern.trim()
        : "";
    const matches: Array<{ path: string; line: number; text: string }> = [];
    const shouldInclude = (filePath: string) =>
      !filePattern || filePath.endsWith(filePattern.replace(/^\*+/, ""));
    const searchFile = async (filePath: string): Promise<void> => {
      if (matches.length >= maxResults || !shouldInclude(filePath)) return;
      const text = await fs.readFile(filePath, "utf-8").catch(() => "");
      if (!text) return;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < maxResults; i++) {
        if (regex.test(lines[i] ?? "")) {
          matches.push({
            path: filePath,
            line: i + 1,
            text: (lines[i] ?? "").slice(0, 500),
          });
        }
      }
    };
    const visit = async (targetPath: string, depth: number): Promise<void> => {
      if (matches.length >= maxResults || depth > 5) return;
      const targetRealPath = await fs.realpath(targetPath).catch(() => null);
      if (
        !targetRealPath ||
        !this.isPathInsideRoot(targetRealPath, resolved.rootPath)
      ) {
        return;
      }
      const targetStat = await fs.stat(targetRealPath).catch(() => null);
      if (!targetStat) return;
      if (targetStat.isFile()) {
        await searchFile(targetRealPath);
        return;
      }
      if (!targetStat.isDirectory()) return;
      const children = await fs.readdir(targetRealPath, {
        withFileTypes: true,
      });
      for (const child of children) {
        if (matches.length >= maxResults) return;
        await visit(path.join(targetRealPath, child.name), depth + 1);
      }
    };
    await visit(resolved.path, 0);
    const content = JSON.stringify({
      path: resolved.path,
      matches,
      truncated: matches.length >= maxResults,
    });
    this.logAskAgentEvent("ask-agent.tool.search_files", {
      ok: true,
      grantId: resolved.grantId,
      matches: matches.length,
    });
    return {
      content,
      stop: false,
      toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
    };
  }

  private executeAskAgentFinalStatusTool(
    toolCall: BrowserGatewayAskAgentToolCall,
    startedAt: number,
    turnContext?: AskAgentToolTurnContext,
  ): AskAgentToolExecutionResult {
    const status = toolCall.input.status;
    if (
      status !== "completed" &&
      status !== "waiting_for_user" &&
      status !== "blocked" &&
      status !== "cancelled"
    ) {
      const content = JSON.stringify({ error: "Invalid status" });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }

    // Ask Agent always offers ask_user, so it asks instead of waiting.
    const continuationError = validateTaskStatusContinuation(
      status,
      toolCall.input,
      { askUser: true },
    );
    if (continuationError) {
      const content = JSON.stringify({ error: continuationError });
      return {
        content,
        stop: false,
        toolMessage: this.buildAskAgentToolResultMessage(
          toolCall,
          content,
          true,
        ),
      };
    }
    const summary =
      typeof toolCall.input.summary === "string"
        ? toolCall.input.summary.trim()
        : "";
    if (status === "completed") {
      // The user sees only the turn's assistant text plus this summary. If
      // the turn produced no text and the summary is empty, a teaser ("Here
      // is the plan") or a past-tense recap ("Prepared a meeting guide…"),
      // the model is claiming a deliverable it never sent. Bounce the
      // completion back once so it writes the actual response.
      const activeTurnMessageId =
        this.askAgentController.getActiveTurnMessageId();
      const streamedText = (
        turnContext?.getVisibleAssistantText() ??
        (activeTurnMessageId
          ? this.askAgentSessionStore.getAssistantMessageText(
              activeTurnMessageId,
            )
          : "")
      ).trim();
      const summaryLacksSubstance =
        !summary ||
        isTeaserOnlyFinalSummary(summary) ||
        isRecapOnlyFinalSummary(summary);
      if (
        !streamedText &&
        summaryLacksSubstance &&
        this.askAgentController.noteFinalStatusNudge()
      ) {
        const content = JSON.stringify({
          error: "response_not_delivered",
          detail:
            "You have not sent the user any response this turn. The user sees only your streamed message text plus this summary, never tool calls or their results. Call set_task_status again with the complete answer (the actual content, not a description of it) in `summary`.",
        });
        this.logAskAgentEvent("ask-agent.tool.set_task_status", {
          ok: false,
          status,
          error: "response_not_delivered",
        });
        return {
          content,
          stop: false,
          toolMessage: this.buildAskAgentToolResultMessage(
            toolCall,
            content,
            true,
          ),
        };
      }
    }
    const continueLabel =
      typeof toolCall.input.continueLabel === "string"
        ? toolCall.input.continueLabel.trim()
        : "";
    const continuePrompt =
      typeof toolCall.input.continuePrompt === "string"
        ? toolCall.input.continuePrompt.trim()
        : "";
    const completeTodosRequested = toolCall.input.completeTodos === true;
    const completedTodos =
      status === "completed" && completeTodosRequested
        ? this.askAgentController.completeTodos()
        : undefined;
    const content = JSON.stringify({
      ok: true,
      ...(completedTodos ? { completedTodos: completedTodos.length } : {}),
      ...(completeTodosRequested && status !== "completed"
        ? {
            completeTodosIgnored:
              "completeTodos only applies when status is 'completed'",
          }
        : {}),
    });
    this.recordAskAgentSemanticDelta();
    this.askAgentController.setQuestionRequest(null);
    const marker: FinalMessageMarker = {
      status: status as FinalMessageStatus,
      source: "tool",
      ...(summary ? { summary } : {}),
      ...(continueLabel && continuePrompt
        ? { continueAction: { label: continueLabel, prompt: continuePrompt } }
        : {}),
      toolCall: {
        id: toolCall.id,
        name: "set_task_status",
        inputJson: JSON.stringify(toolCall.input),
        result: content,
        durationMs: Date.now() - startedAt,
      },
    };
    this.askAgentController.applyFinalMarker(marker);
    this.logAskAgentEvent("ask-agent.tool.set_task_status", {
      ok: true,
      status,
      completeTodos: completeTodosRequested,
    });
    return {
      content: summary || "Task status set.",
      stop: true,
      outcome: "model_final",
      toolMessage: this.buildAskAgentToolResultMessage(toolCall, content),
    };
  }

  private buildAskAgentQuestionRequest(
    toolCall: BrowserGatewayAskAgentToolCall,
  ):
    | { id: string; context: string; questions: Question[] }
    | { error: string }
    | null {
    const rawQuestions = Array.isArray(toolCall.input.questions)
      ? toolCall.input.questions
      : [];
    for (const [index, raw] of rawQuestions.entries()) {
      if (!raw || typeof raw !== "object") continue;
      const candidate = raw as Record<string, unknown>;
      if (
        candidate.type !== "confirmation" ||
        candidate.options === undefined
      ) {
        continue;
      }
      const options = candidate.options;
      if (!isConfirmationOptions(options)) {
        const id =
          typeof candidate.id === "string" && candidate.id.trim()
            ? candidate.id.trim()
            : `question-${index + 1}`;
        return {
          error: `Confirmation question "${id}" must have exactly two distinct non-empty options when custom button labels are provided`,
        };
      }
    }
    const questions: Question[] = rawQuestions.flatMap((raw, index) => {
      if (!raw || typeof raw !== "object") return [];
      const candidate = raw as Record<string, unknown>;
      const type = candidate.type;
      if (
        type !== "multiple_choice" &&
        type !== "multiple_select" &&
        type !== "yes_no" &&
        type !== "text" &&
        type !== "scale" &&
        type !== "confirmation"
      ) {
        return [];
      }
      const questionText =
        typeof candidate.question === "string" ? candidate.question.trim() : "";
      if (!questionText) return [];
      const options =
        type === "confirmation" && candidate.options !== undefined
          ? getConfirmationOptions(candidate.options)
          : Array.isArray(candidate.options)
            ? candidate.options.map(String)
            : undefined;

      return [
        {
          id:
            typeof candidate.id === "string" && candidate.id.trim()
              ? candidate.id.trim()
              : `question-${index + 1}`,
          type,
          question: questionText,
          ...(typeof candidate.context === "string" && candidate.context.trim()
            ? { context: candidate.context.trim() }
            : {}),
          ...(options ? { options } : {}),
          ...(typeof candidate.recommended === "string"
            ? { recommended: candidate.recommended }
            : {}),
          ...(typeof candidate.allowBlank === "boolean"
            ? { allowBlank: candidate.allowBlank }
            : {}),
          ...(typeof candidate.scale_min === "number"
            ? { scale_min: candidate.scale_min }
            : {}),
          ...(typeof candidate.scale_max === "number"
            ? { scale_max: candidate.scale_max }
            : {}),
          ...(typeof candidate.scale_min_label === "string"
            ? { scale_min_label: candidate.scale_min_label }
            : {}),
          ...(typeof candidate.scale_max_label === "string"
            ? { scale_max_label: candidate.scale_max_label }
            : {}),
        },
      ];
    });
    const context =
      typeof toolCall.input.context === "string"
        ? toolCall.input.context.trim()
        : "";
    const hasVisibleContext =
      Boolean(context) ||
      questions.some((question) => Boolean(question.context));
    if (questions.length === 0 || !hasVisibleContext) {
      return null;
    }
    return { id: toolCall.id, context, questions };
  }

  private buildAskAgentToolResultMessage(
    toolCall: BrowserGatewayAskAgentToolCall,
    content: string,
    isError = false,
    modelContent: string | CoreModelContentBlock[] = content,
  ): CoreModelMessage {
    return {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: toolCall.id,
          name: toolCall.name,
          input: toolCall.input,
        },
        {
          type: "tool_result",
          tool_use_id: toolCall.id,
          content: modelContent,
          ...(isError ? { is_error: true } : {}),
        },
      ],
    };
  }

  private async handleAskAgentRetryRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let activeTurn: AskAgentControllerTurn | null = null;
    try {
      const body = (await readJsonBody(req).catch((err) => {
        if (err instanceof Error && err.message === "invalid_json") throw err;
        return null;
      })) as { sessionId?: unknown; instanceId?: unknown } | null;
      const requestedSessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (!requestedSessionId) {
        this.logAskAgentEvent("ask-agent.retry", {
          ok: false,
          error: "invalid_request",
        });
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const now = Date.now();
      const theme = await this.resolveInitialTheme(null);
      if (!this.askAgentSessionStore.hasSession(requestedSessionId)) {
        this.logAskAgentEvent("ask-agent.retry", {
          sessionId: requestedSessionId,
          ok: false,
          error: "ask_agent_session_not_found",
        });
        writeJson(res, 404, { error: "ask_agent_session_not_found" });
        return;
      }
      const requestedOwnerId =
        typeof body?.instanceId === "string" ? body.instanceId.trim() : "";
      const modelContext = await this.resolveAskAgentModelExecutionContext(
        now,
        requestedOwnerId || undefined,
      );
      if (!modelContext) {
        this.logAskAgentEvent("ask-agent.retry", {
          sessionId: requestedSessionId,
          ok: false,
          error: "credential_missing",
        });
        writeJson(res, 409, { error: "credential_missing" });
        return;
      }
      if (this.hasAskAgentWork()) {
        this.logAskAgentEvent("ask-agent.retry", {
          sessionId: requestedSessionId,
          ok: false,
          error: "ask_agent_turn_in_progress",
        });
        writeJson(res, 409, { error: "ask_agent_turn_in_progress" });
        return;
      }

      const retryableTurn =
        this.askAgentSessionStore.prepareLatestRetryableTurn({
          sessionId: requestedSessionId,
          now,
        });
      if (!retryableTurn) {
        this.logAskAgentEvent("ask-agent.retry", {
          sessionId: requestedSessionId,
          ok: false,
          error: "ask_agent_retry_unavailable",
        });
        writeJson(res, 409, { error: "ask_agent_retry_unavailable" });
        return;
      }
      await this.pinAskAgentModelOwner(modelContext);

      const { userMessage } = retryableTurn;
      const retryToolResults = retryableTurn.toolResults.map((toolResult) => {
        const mediaBlocks: CoreModelContentBlock[] = [];
        for (const image of toolResult.resultImages ?? []) {
          const mediaType = toCoreModelImageMediaType(image.mimeType);
          if (!mediaType) continue;
          mediaBlocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: mediaType,
              data: image.data,
            },
          });
        }
        for (const document of toolResult.resultDocuments ?? []) {
          const mediaType = toCoreModelDocumentMediaType(document.mimeType);
          if (!mediaType) continue;
          mediaBlocks.push({
            type: "document",
            title: document.name,
            source: {
              type: "base64",
              media_type: mediaType,
              data: document.data,
            },
          });
        }
        const modelContent: CoreModelContentBlock[] | undefined =
          mediaBlocks.length
            ? [{ type: "text", text: toolResult.result }, ...mediaBlocks]
            : undefined;
        return this.buildAskAgentToolResultMessage(
          {
            id: toolResult.toolCallId,
            name: toolResult.toolName,
            input: toolResult.input,
          },
          toolResult.result,
          false,
          modelContent ?? toolResult.result,
        );
      });
      const sendLogFields = {
        sessionId: this.askAgentSessionStore.getActiveSessionId(),
        textChars: userMessage.content.trim().length,
        credential: "ready",
        model: this.askAgentSessionStore.getModel(),
        reasoning: this.askAgentSessionStore.getReasoningEffort(),
        retryToolMessages: retryToolResults.length,
      };
      logHelper(
        `ask-agent retry sessionId=${sendLogFields.sessionId} textChars=${sendLogFields.textChars} credential=ready model=${sendLogFields.model} reasoning=${sendLogFields.reasoning}`,
      );
      this.logAskAgentEvent("ask-agent.retry", {
        ...sendLogFields,
        ok: true,
        phase: "received",
      });

      const assistantMessage = this.askAgentSessionStore.startAssistantMessage({
        now,
      });
      activeTurn = this.beginAskAgentTurn(assistantMessage.id);
      if (!activeTurn) throw new Error("ask_agent_turn_in_progress");
      const streamSnapshot = this.askAgentController.projectState({
        now,
        theme,
        modelCredentialStatus: this.getAskAgentModelCredentialStatus(
          now,
          modelContext.ownerId,
        ),
        approval: this.askAgentController.getPendingApproval(),
        memoryCandidateNudge: this.askAgentController.getMemoryCandidateNudge(),
      });
      await this.publishAskAgentSnapshot(streamSnapshot.snapshot);

      let sendOutcome = "model_success";
      try {
        const transcriptMessages = this.askAgentSessionStore
          .getTranscriptMessages()
          .filter((message) => message.id !== assistantMessage.id);
        const memoryContextResult = await this.buildAskAgentMemoryContext({
          query: userMessage.content,
          activeSessionId: this.askAgentSessionStore.getActiveSessionId(),
          transcriptMessages,
        });
        const turnResult = await this.runAskAgentModelTurn({
          modelContext,
          assistantMessageId: assistantMessage.id,
          transcriptMessages,
          memoryContext: memoryContextResult?.context,
          memoryDisclosure: memoryContextResult?.disclosure,
          initialToolMessages: retryToolResults,
          theme,
          signal: activeTurn.signal,
          turn: activeTurn,
        });
        sendOutcome = turnResult.outcome;
      } catch (err) {
        const authFailed =
          err instanceof Error &&
          err.message === "browser_gateway_ask_agent_model_auth_failed";
        const stopped =
          err instanceof Error &&
          err.message === "browser_gateway_ask_agent_model_aborted";
        const alreadyStopped =
          stopped && this.askAgentController.isTurnStopped(activeTurn);
        const errorPresentation = buildAskAgentModelErrorPresentation({
          error: err,
          authFailed,
          stopped,
        });
        if (authFailed) {
          this.clearAskAgentModelCredential();
        }
        sendOutcome = stopped
          ? "model_stopped"
          : authFailed
            ? "model_auth_failed"
            : "model_error";
        this.logAskAgentEvent("ask-agent.retry.model_error", {
          ...sendLogFields,
          ...getSanitizedModelErrorFields(err),
          ok: false,
          error: sendOutcome,
        });
        if (!alreadyStopped) {
          this.askAgentController.finishAssistantError({
            messageId:
              this.askAgentController.getActiveTurnMessageId() ??
              assistantMessage.id,
            text: errorPresentation.message,
            code: errorPresentation.code ?? sendOutcome,
            retryable: errorPresentation.retryable,
            actions: errorPresentation.actions,
          });
        }
      }

      await this.persistAskAgentHistory();
      this.askAgentController.recordTurnOutcome(
        this.askAgentSessionStore.getActiveSessionId(),
        sendOutcome,
      );
      const response = this.buildAskAgentSnapshotResponse(Date.now(), theme);
      this.logAskAgentEvent("ask-agent.retry.complete", {
        ...sendLogFields,
        ok: true,
        outcome: sendOutcome,
        messageCount:
          response.snapshot.session.foreground.projectedMessages.length,
      });
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.retry", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    } finally {
      if (activeTurn) {
        this.askAgentController.completeTurn(activeTurn);
        // Messages queued while the retried turn ran are sent next.
        void this.drainAskAgentMessageQueue();
      }
    }
  }

  private async handleAskAgentSendRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let activeTurn: AskAgentControllerTurn | null = null;
    let responseWritten = false;
    let acknowledgementEntry:
      | {
          readonly key: string;
          readonly promise: Promise<AskAgentAcknowledgement>;
          readonly resolve: (acknowledgement: AskAgentAcknowledgement) => void;
        }
      | undefined;
    const respond = (status: number, payload: unknown): void => {
      acknowledgementEntry?.resolve({ status, payload });
      if (responseWritten || res.writableEnded || res.destroyed) return;
      responseWritten = true;
      writeJson(res, status, payload);
    };
    try {
      if (this.shuttingDown) {
        respond(503, { error: "ask_agent_helper_shutting_down" });
        return;
      }
      const body = (await readJsonBody(req)) as {
        id?: unknown;
        text?: unknown;
        sessionId?: unknown;
        attachments?: unknown;
        images?: unknown;
        documents?: unknown;
        instanceId?: unknown;
        queueDrainToken?: unknown;
        interject?: unknown;
        acknowledge?: unknown;
      } | null;
      const images = parseAskAgentMediaItems(body?.images);
      const documents = parseAskAgentMediaItems(body?.documents);
      const hasMedia = images.length > 0 || documents.length > 0;
      if (
        !body ||
        typeof body.text !== "string" ||
        (!body.text.trim() && !hasMedia)
      ) {
        this.logAskAgentEvent("ask-agent.send", {
          ok: false,
          error: "invalid_request",
        });
        respond(400, { error: "invalid_request" });
        return;
      }
      const requestedSessionId =
        typeof body.sessionId === "string" ? body.sessionId.trim() : "";
      if (
        requestedSessionId &&
        !this.askAgentSessionStore.hasSession(requestedSessionId) &&
        !isBrowserGatewayAskAgentSessionId(requestedSessionId)
      ) {
        this.logAskAgentEvent("ask-agent.send", {
          sessionId: requestedSessionId,
          ok: false,
          error: "ask_agent_session_not_found",
        });
        respond(404, { error: "ask_agent_session_not_found" });
        return;
      }
      if (Array.isArray(body.attachments) && body.attachments.length > 0) {
        this.logAskAgentEvent("ask-agent.send", {
          sessionId: typeof body.sessionId === "string" ? body.sessionId : null,
          textChars: body.text.trim().length,
          ok: false,
          error: "ask_agent_path_attachments_unavailable",
        });
        respond(400, {
          error: "ask_agent_path_attachments_unavailable",
        });
        return;
      }

      const acknowledge = body.acknowledge === true;
      const requestId = typeof body.id === "string" ? body.id.trim() : "";
      if (acknowledge && requestedSessionId && requestId) {
        const key = `${requestedSessionId}\u0000${requestId}`;
        const existing = this.askAgentSendAcknowledgements.get(key);
        if (existing) {
          const acknowledgement = await existing.promise;
          respond(acknowledgement.status, acknowledgement.payload);
          return;
        }
        if (this.askAgentSendAcknowledgements.size >= 128) {
          respond(503, { error: "ask_agent_send_dedup_capacity" });
          return;
        }
        let resolve!: (acknowledgement: AskAgentAcknowledgement) => void;
        const promise = new Promise<AskAgentAcknowledgement>(
          (resolvePromise) => {
            resolve = resolvePromise;
          },
        );
        acknowledgementEntry = { key, promise, resolve };
        this.askAgentSendAcknowledgements.set(key, acknowledgementEntry);
      }

      const now = Date.now();
      const theme = await this.resolveInitialTheme(null);
      if (
        requestedSessionId &&
        requestedSessionId !== this.askAgentSessionStore.getActiveSessionId()
      ) {
        // The browser is authoritative about which session it is sending to:
        // switch to (or re-create) the requested session instead of appending
        // to whatever the helper currently considers active. A helper restart
        // discards nothing user-visible this way — a new chat started in the
        // browser is materialized here by its first message.
        if (this.hasAskAgentWork()) {
          this.logAskAgentEvent("ask-agent.send", {
            sessionId: requestedSessionId,
            activeSessionId: this.askAgentSessionStore.getActiveSessionId(),
            ok: false,
            error: "ask_agent_turn_in_progress",
          });
          respond(409, { error: "ask_agent_turn_in_progress" });
          return;
        }
        const targeted = this.askAgentSessionStore.targetSession(
          requestedSessionId,
          now,
        );
        this.logAskAgentEvent("ask-agent.session.target", {
          sessionId: requestedSessionId,
          created: targeted.created,
          ok: true,
        });
      }
      const activeSessionId = this.askAgentSessionStore.getActiveSessionId();
      const priorUserTexts =
        this.askAgentSessionStore.getActiveUserMessageTexts();
      const requestedOwnerId =
        typeof body.instanceId === "string" ? body.instanceId.trim() : "";
      const modelContext = await this.resolveAskAgentModelExecutionContext(
        now,
        requestedOwnerId || undefined,
      );
      if (requestedOwnerId && !modelContext) {
        this.logAskAgentEvent("ask-agent.send", {
          instanceId: requestedOwnerId,
          ok: false,
          error: "credential_missing",
        });
        respond(409, { error: "credential_missing" });
        return;
      }
      let response: AskAgentSessionResponse | null = null;
      const sendLogFields = {
        sessionId: typeof body.sessionId === "string" ? body.sessionId : "none",
        textChars: body.text.trim().length,
        imageCount: images.length,
        documentCount: documents.length,
        credential: modelContext
          ? modelContext.credential
            ? "ready"
            : "no-auth"
          : "missing",
        model: this.askAgentSessionStore.getModel(),
        reasoning: this.askAgentSessionStore.getReasoningEffort(),
      };
      logHelper(
        `ask-agent send sessionId=${sendLogFields.sessionId} textChars=${sendLogFields.textChars} credential=${sendLogFields.credential} model=${sendLogFields.model} reasoning=${sendLogFields.reasoning}`,
      );
      this.logAskAgentEvent("ask-agent.send", {
        ...sendLogFields,
        ok: true,
        phase: "received",
      });
      const queueDrain = body.queueDrainToken === this.askAgentQueueDrainToken;
      const interject = body.interject === true;
      const duplicateCommittedMessage =
        typeof body.id === "string" &&
        this.askAgentSessionStore.hasActiveUserMessageId(body.id);
      const duplicateQueuedMessage =
        typeof body.id === "string" &&
        this.askAgentSessionStore.hasQueuedMessageId(body.id);
      const duplicateDrainingMessage =
        typeof body.id === "string" &&
        this.drainingAskAgentMessageIds.has(body.id) &&
        !queueDrain;
      const duplicateUserMessage =
        duplicateCommittedMessage ||
        duplicateQueuedMessage ||
        duplicateDrainingMessage;
      let sendOutcome = modelContext ? "model_success" : "credential_missing";
      if (duplicateUserMessage) {
        response = this.buildAskAgentSnapshotResponse(now, theme);
        sendOutcome = "duplicate_ignored";
      } else if (modelContext && this.hasAskAgentWork()) {
        const id =
          typeof body.id === "string" && body.id.trim()
            ? body.id
            : randomUUID();
        const queuedMessage: BrowserGatewayAskAgentQueuedMessage = {
          id,
          text: body.text,
          ...(images.length > 0 ? { images } : {}),
          ...(documents.length > 0 ? { documents } : {}),
          ...(requestedOwnerId ? { instanceId: requestedOwnerId } : {}),
          source: "browser",
          // Taken into the running turn at its next break (VS Code's
          // "Interject at next break") instead of waiting for it to end.
          ...(interject ? { interjectionReady: true } : {}),
        };
        if (!this.askAgentSessionStore.enqueueMessage(queuedMessage)) {
          respond(409, { error: "queue_full" });
          return;
        }
        response = this.buildAskAgentSnapshotResponse(now, theme);
        const queuedPayload = {
          ok: true,
          queued: true,
          ...(interject ? { interjected: true } : {}),
          snapshot: response.snapshot,
        };
        if (acknowledge) respond(200, queuedPayload);
        await this.persistAskAgentHistory();
        if (!acknowledge) respond(200, queuedPayload);
        void this.publishAskAgentSnapshot(response.snapshot).catch((error) => {
          this.logAskAgentEvent("ask-agent.queue.publish", {
            queueId: id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        this.logAskAgentEvent("ask-agent.send", {
          ...sendLogFields,
          ok: true,
          outcome: "queued",
          queueId: id,
          interject,
        });

        return;
      }
      if (!duplicateUserMessage && modelContext) {
        await this.pinAskAgentModelOwner(modelContext);
        this.askAgentSessionStore.appendUserMessage({
          id: typeof body.id === "string" ? body.id : undefined,
          text: body.text,
          now,
          displayMedia: askAgentMediaToDisplayMedia({ images, documents }),
          media: { images, documents },
        });
        const assistantMessage =
          this.askAgentSessionStore.startAssistantMessage({
            now,
          });
        activeTurn = this.beginAskAgentTurn(assistantMessage.id);
        if (!activeTurn) throw new Error("ask_agent_turn_in_progress");
        if (acknowledge) {
          const acknowledgement = {
            ok: true,
            snapshot: this.buildAskAgentSnapshotResponse(now, theme).snapshot,
          };
          respond(200, acknowledgement);
        }
        const streamSnapshot = this.askAgentController.projectState({
          now,
          theme,
          modelCredentialStatus: this.getAskAgentModelCredentialStatus(
            now,
            modelContext.ownerId,
          ),
          approval: this.askAgentController.getPendingApproval(),
          memoryCandidateNudge:
            this.askAgentController.getMemoryCandidateNudge(),
        });
        await this.publishAskAgentSnapshot(streamSnapshot.snapshot);
        try {
          const transcriptMessages = this.askAgentSessionStore
            .getTranscriptMessages()
            .filter((message) => message.id !== assistantMessage.id);
          const memoryContextResult = await this.buildAskAgentMemoryContext({
            query: body.text,
            activeSessionId: this.askAgentSessionStore.getActiveSessionId(),
            transcriptMessages,
          });
          const turnResult = await this.runAskAgentModelTurn({
            modelContext,
            assistantMessageId: assistantMessage.id,
            transcriptMessages,
            memoryContext: memoryContextResult?.context,
            memoryDisclosure: memoryContextResult?.disclosure,
            theme,
            signal: activeTurn.signal,
            turn: activeTurn,
          });
          sendOutcome = turnResult.outcome;
        } catch (err) {
          const authFailed =
            err instanceof Error &&
            err.message === "browser_gateway_ask_agent_model_auth_failed";
          const stopped =
            err instanceof Error &&
            err.message === "browser_gateway_ask_agent_model_aborted";
          const alreadyStopped =
            stopped && this.askAgentController.isTurnStopped(activeTurn);
          const errorPresentation = buildAskAgentModelErrorPresentation({
            error: err,
            authFailed,
            stopped,
          });
          if (authFailed) {
            this.clearAskAgentModelCredential();
          }
          sendOutcome = stopped
            ? "model_stopped"
            : authFailed
              ? "model_auth_failed"
              : "model_error";
          this.logAskAgentEvent("ask-agent.send.model_error", {
            ...sendLogFields,
            ...getSanitizedModelErrorFields(err),
            ok: false,
            error: sendOutcome,
          });
          if (!alreadyStopped) {
            this.askAgentController.finishAssistantError({
              messageId:
                this.askAgentController.getActiveTurnMessageId() ??
                assistantMessage.id,
              text: errorPresentation.message,
              code: errorPresentation.code ?? sendOutcome,
              retryable: errorPresentation.retryable,
              actions: errorPresentation.actions,
            });
          }
        }
        await this.persistAskAgentHistory();
        this.askAgentController.recordTurnOutcome(activeSessionId, sendOutcome);
        this.maybeCreateAskAgentMemoryCandidateNudge({
          text: body.text,
          priorUserTexts,
          sessionId: activeSessionId,
          now: Date.now(),
        });
        response = this.buildAskAgentSnapshotResponse(Date.now(), theme);
      } else if (!duplicateUserMessage) {
        response = this.askAgentSessionStore.sendMessage({
          id: typeof body.id === "string" ? body.id : undefined,
          text: body.text,
          now,
          theme,
          modelCredentialStatus: this.getAskAgentModelCredentialStatus(now),
          media: { images, documents },
        });
        this.maybeCreateAskAgentMemoryCandidateNudge({
          text: body.text,
          priorUserTexts,
          sessionId: activeSessionId,
          now: Date.now(),
        });
        response = this.buildAskAgentSnapshotResponse(Date.now(), theme);
        await this.persistAskAgentHistory();
      }
      response ??= this.buildAskAgentSnapshotResponse(Date.now(), theme);
      this.logAskAgentEvent("ask-agent.send.complete", {
        ...sendLogFields,
        ok: true,
        outcome: sendOutcome,
        messageCount:
          response.snapshot.session.foreground.projectedMessages.length,
      });
      // Return the snapshot for the sender's immediate UI update and broadcast
      // the same full snapshot for any other connected Ask Agent browser tabs.
      await this.publishAskAgentSnapshot(response.snapshot);
      const duplicateQueuedMessageDetails = duplicateQueuedMessage
        ? response.snapshot.session.foreground.messageQueue.find(
            (message) => message.id === body.id,
          )
        : undefined;
      respond(200, {
        ok: true,
        ...(duplicateQueuedMessageDetails
          ? {
              queued: true,
              ...(duplicateQueuedMessageDetails.interjectionReady
                ? { interjected: true }
                : {}),
            }
          : {}),
        snapshot: response.snapshot,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "browser_gateway_ask_agent_empty_message") {
        this.logAskAgentEvent("ask-agent.send", {
          ok: false,
          error: "invalid_request",
        });
        respond(400, { error: "invalid_request" });
        return;
      }
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.send", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      respond(invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    } finally {
      if (acknowledgementEntry) {
        this.askAgentSendAcknowledgements.delete(acknowledgementEntry.key);
      }
      if (activeTurn) {
        this.askAgentController.completeTurn(activeTurn);
        void this.drainAskAgentMessageQueue();
      }
    }
  }

  private drainAskAgentMessageQueue(): Promise<void> {
    if (this.askAgentQueueDrainPromise) return this.askAgentQueueDrainPromise;
    this.askAgentQueueDrainPromise = this.runAskAgentMessageQueue().finally(
      () => {
        this.askAgentQueueDrainPromise = undefined;
      },
    );
    return this.askAgentQueueDrainPromise;
  }

  private async runAskAgentMessageQueue(): Promise<void> {
    while (!this.shuttingDown && !this.hasAskAgentWork()) {
      const queued = this.askAgentSessionStore.dequeueMessage();
      if (!queued) return;
      const modelContext = await this.resolveAskAgentModelExecutionContext(
        Date.now(),
        queued.instanceId,
      );
      if (!modelContext) {
        this.askAgentSessionStore.enqueueMessage(queued, "front");
        await this.persistAskAgentHistory();
        return;
      }
      this.drainingAskAgentMessageIds.add(queued.id);
      try {
        const result = await invokeJsonHandlerInProcess(
          {
            id: queued.id,
            sessionId: this.askAgentSessionStore.getActiveSessionId(),
            text: queued.text,
            images: queued.images ?? [],
            documents: queued.documents ?? [],
            instanceId: queued.instanceId,
            queueDrainToken: this.askAgentQueueDrainToken,
          },
          (req, res) => this.handleAskAgentSendRequest(req, res),
        );
        if (result.status < 200 || result.status >= 300) {
          this.askAgentSessionStore.enqueueMessage(queued, "front");
          await this.persistAskAgentHistory();
          this.logAskAgentEvent("ask-agent.queue.drain", {
            queueId: queued.id,
            ok: false,
            status: result.status,
          });
          return;
        }
        await this.persistAskAgentHistory();
      } catch (error) {
        this.askAgentSessionStore.enqueueMessage(queued, "front");
        await this.persistAskAgentHistory().catch(() => undefined);
        this.logAskAgentEvent("ask-agent.queue.drain", {
          queueId: queued.id,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      } finally {
        this.drainingAskAgentMessageIds.delete(queued.id);
      }
    }
  }

  /**
   * Queue controls matching the VS Code chat queue: remove, edit, steer
   * (stop the running turn and send this message next), or interject (the
   * running turn takes it in at its next break) and pause that again.
   */
  private async handleAskAgentQueueRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(req)) as {
        action?: unknown;
        id?: unknown;
        sessionId?: unknown;
        text?: unknown;
      } | null;
      const action = typeof body?.action === "string" ? body.action : "";
      const id = typeof body?.id === "string" ? body.id.trim() : "";
      const sessionId =
        typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (
        !id ||
        (action !== "remove" &&
          action !== "update" &&
          action !== "steer" &&
          action !== "interject" &&
          action !== "pause-interjection")
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      if (
        sessionId &&
        sessionId !== this.askAgentSessionStore.getActiveSessionId()
      ) {
        writeJson(res, 409, { error: "ask_agent_session_not_active" });
        return;
      }
      let applied = false;
      if (action === "remove") {
        applied = this.askAgentSessionStore.removeQueuedMessage(id);
      } else if (action === "update") {
        const text = typeof body?.text === "string" ? body.text : "";
        if (!text.trim()) {
          writeJson(res, 400, { error: "invalid_request" });
          return;
        }
        applied = this.askAgentSessionStore.updateQueuedMessageText(id, text);
      } else if (action === "interject" || action === "pause-interjection") {
        applied = this.askAgentSessionStore.setQueuedMessageInterjectionReady(
          id,
          action === "interject",
        );
      } else {
        applied = this.askAgentSessionStore.promoteQueuedMessage(id);
      }
      this.logAskAgentEvent("ask-agent.queue.action", {
        action,
        queueId: id,
        ok: applied,
        ...(applied ? {} : { error: "queue_item_not_found" }),
      });
      if (!applied) {
        writeJson(res, 404, { error: "queue_item_not_found" });
        return;
      }
      await this.persistAskAgentHistory();
      if (action === "steer") {
        // Stopping the running turn lets its completion drain the promoted
        // message next. With no running turn, drain immediately.
        if (this.hasAskAgentWork()) await this.cancelActiveTurn();
        void this.drainAskAgentMessageQueue();
      } else if (action === "interject" && !this.hasAskAgentWork()) {
        // Nothing running to take it in: send it now instead.
        this.askAgentSessionStore.promoteQueuedMessage(id);
        void this.drainAskAgentMessageQueue();
      }
      const response = this.buildAskAgentSnapshotResponse(
        Date.now(),
        await this.resolveInitialTheme(null),
      );
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, { ok: true, snapshot: response.snapshot });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      this.logAskAgentEvent("ask-agent.queue.action", {
        ok: false,
        error: invalidJson ? "invalid_json" : "internal_error",
      });
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleAskAgentStopRequest(
    res: http.ServerResponse,
  ): Promise<void> {
    const publication = await this.cancelActiveTurn();
    if (!publication) {
      writeJson(res, 200, { ok: true, stopped: false });
      return;
    }
    writeJson(res, 200, {
      ok: true,
      stopped: true,
      snapshot: publication.snapshot,
    });
  }

  cancelActiveTurn(): Promise<AskAgentControllerPublication | null> {
    this.standaloneMcpFormElicitation.cancelSession(
      this.askAgentSessionStore.getActiveSessionId(),
    );
    return this.askAgentController.cancelActiveTurn((messageId) =>
      this.commitAskAgentCancellation(messageId),
    );
  }

  private async commitAskAgentCancellation(
    messageId: string,
  ): Promise<AskAgentControllerPublication> {
    this.logAskAgentEvent("ask-agent.stop", {
      messageId,
      ok: true,
    });
    const errorPresentation = buildAskAgentModelErrorPresentation({
      error: new Error("browser_gateway_ask_agent_model_aborted"),
      authFailed: false,
      stopped: true,
    });
    this.askAgentController.finishAssistantError({
      messageId,
      text: errorPresentation.message,
      code: errorPresentation.code ?? "model_stopped",
      retryable: errorPresentation.retryable,
      actions: errorPresentation.actions,
    });
    const now = Date.now();
    await this.persistAskAgentHistory();
    const response = this.buildAskAgentSnapshotResponse(
      now,
      await this.resolveInitialTheme(null),
    );
    return await this.askAgentController.publishSnapshot(response.snapshot);
  }

  private serializeAskAgentSnapshot(
    snapshot: AskAgentControllerSnapshot,
  ): string {
    const startedAt = this.streamingMetrics.enabled ? performance.now() : 0;
    const serialized = JSON.stringify(snapshot);
    if (this.streamingMetrics.enabled) {
      this.streamingMetrics.record({
        type: "serialization",
        surface: "ask-agent-helper",
        durationMs: performance.now() - startedAt,
        bytes: utf8ByteLength(serialized),
      });
    }
    return serialized;
  }

  private publishAskAgentSnapshot(
    snapshot: AskAgentControllerSnapshot,
  ): Promise<AskAgentControllerPublication> {
    return this.askAgentController.publishSnapshot(snapshot);
  }

  async dispose(): Promise<void> {
    this.standaloneMcpManagerOperations.dispose();
    this.standaloneMcpLegacyReauth?.abort();
    if (this.standaloneMcpConfigDebounce)
      clearTimeout(this.standaloneMcpConfigDebounce);
    for (const file of this.standaloneMcpWatchedPaths) fsSync.unwatchFile(file);
    this.standaloneMcpWatchedPaths.clear();
    this.standaloneMcpFormElicitation.dispose();
    for (const state of this.askAgentConversationStates.values()) {
      state.dispose();
    }
    this.askAgentConversationStates.clear();
    await this.standaloneMcpRuntime?.dispose?.();
    await this.askAgentSandbox?.dispose().catch(() => undefined);
    this.standaloneMcpOAuthRuntime?.dispose();
    await this.askAgentController.dispose();
    await this.askAgentOwnerAdapter.dispose();
    await this.askAgentDerivedSessionRuntime.dispose();
    await this.askAgentAutonomousMemoryRuntime.dispose();
  }

  private broadcastAskAgentPublication(
    publication: AskAgentControllerPublication,
  ): void {
    const result = this.askAgentSseHub.broadcast(
      this.toAskAgentSsePublication(publication),
    );
    if (this.streamingMetrics.enabled) {
      this.streamingMetrics.record({
        type: "broadcast",
        surface: "ask-agent-helper",
        clientCount: result.attempted,
        deliveredClientCount: result.delivered,
        bytes: publication.bytes,
      });
    }
  }

  private toAskAgentSsePublication(
    publication: AskAgentControllerPublication,
  ): SsePublication<AskAgentControllerSnapshot> {
    return {
      revision: publication.revision,
      value: publication.snapshot,
      serialized: publication.serialized,
      bytes: publication.bytes,
    };
  }

  private recordAskAgentSnapshotBuild(
    snapshot: AskAgentControllerSnapshot,
    durationMs: number,
  ): void {
    if (!this.streamingMetrics.enabled) return;
    const messageCount = snapshot.session.foreground.projectedMessages.length;
    this.streamingMetrics.record({
      type: "snapshot_build",
      surface: "ask-agent-helper",
      durationMs,
      messageCount,
    });
    this.streamingMetrics.record({
      type: "message_projection",
      surface: "ask-agent-helper",
      durationMs,
      messageCount,
    });
  }

  private recordAskAgentSemanticDelta(): void {
    if (!this.streamingMetrics.enabled) return;
    this.streamingMetrics.record({
      type: "delta",
      surface: "ask-agent-helper",
      kind: "semantic",
      chars: 0,
    });
  }

  /** Mirror a reasoning stream event into the reply's Thinking blocks. */
  private applyAskAgentThinkingEvent(
    messageId: string,
    event: AskAgentThinkingEvent,
  ): void {
    if (event.type === "thinking_start") {
      this.recordAskAgentSemanticDelta();
      this.askAgentController.startAssistantThinking({
        messageId,
        thinkingId: event.thinkingId,
      });
    } else if (event.type === "thinking_delta") {
      this.askAgentController.appendAssistantThinkingDelta({
        messageId,
        thinkingId: event.thinkingId,
        text: event.text,
      });
    } else {
      this.recordAskAgentSemanticDelta();
      this.askAgentController.finishAssistantThinking({
        messageId,
        thinkingId: event.thinkingId,
      });
    }
  }

  private recordAskAgentClientCount(clientCount: number): void {
    if (!this.streamingMetrics.enabled) return;
    this.streamingMetrics.record({
      type: "sse_clients",
      surface: "ask-agent-helper",
      clientCount,
    });
  }

  private recordAskAgentClientRemoval(reason: SseClientRemovalReason): void {
    if (!this.streamingMetrics.enabled) return;
    this.streamingMetrics.record({
      type: "sse_client_removed",
      surface: "ask-agent-helper",
      reason,
    });
  }

  private recordAskAgentFirstDelivery(sample: {
    durationMs: number;
    bytes: number;
  }): void {
    if (!this.streamingMetrics.enabled) return;
    this.streamingMetrics.record({
      type: "sse_first_delivery",
      surface: "ask-agent-helper",
      ...sample,
    });
  }

  private async handleProxyRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestUrl: URL,
  ): Promise<void> {
    const requestedInstanceId = requestUrl.searchParams
      .get("instanceId")
      ?.trim();
    const instances = requestedInstanceId
      ? await listBrowserGatewayInstances()
      : await listHealthyBrowserGatewayInstances();
    const instance = requestedInstanceId
      ? (instances.find(
          (candidate) =>
            candidate.instanceId === requestedInstanceId &&
            isBrowserGatewayInstanceProcessAlive(candidate),
        ) ?? null)
      : this.selectInstance(instances);

    if (!instance) {
      this.writeInstancesJson(
        res,
        "",
        instances,
        requestedInstanceId ? 404 : 503,
        requestedInstanceId ? "instance_not_found" : "no_instances_available",
      );
      return;
    }

    await this.proxyToInstance(req, res, requestUrl, instance);
  }

  private async resolveInitialTheme(
    selectedInstance: BrowserGatewayInstanceRecord | null,
  ): Promise<BrowserGatewayThemeSnapshot> {
    if (selectedInstance?.theme) return selectedInstance.theme;
    return (
      (await readBrowserGatewayThemeCache()) ?? BAKED_BROWSER_GATEWAY_THEME
    );
  }

  private selectInstance(
    instances: BrowserGatewayInstanceRecord[],
    requestedInstanceId?: string,
  ): BrowserGatewayInstanceRecord | null {
    if (instances.length === 0) return null;
    if (requestedInstanceId) {
      const exact = instances.find((i) => i.instanceId === requestedInstanceId);
      if (exact) return exact;
    }
    return instances[0] ?? null;
  }

  private async buildInstanceListItems(
    instances: BrowserGatewayInstanceRecord[],
  ): Promise<BrowserGatewayInstanceListItem[]> {
    const snapshots = await Promise.all(
      instances.map((instance) => this.fetchInstanceStatus(instance)),
    );

    return instances.map(
      ({ authToken: _authToken, theme: _theme, ...instance }, index) => {
        const snapshot = snapshots[index];
        return {
          ...instance,
          status: snapshot?.status,
          ...(snapshot && snapshot.chatWorkspace !== undefined
            ? { chatWorkspace: snapshot.chatWorkspace }
            : {}),
        };
      },
    );
  }

  private fetchInstanceStatus(
    instance: BrowserGatewayInstanceRecord,
  ): Promise<InstanceStatusSnapshot | undefined> {
    const key = `${instance.instanceId}:${instance.pid}:${instance.port}:${instance.startedAt}`;
    const existing = this.instanceStatusInFlight.get(key);
    if (existing) return existing;
    const request = this.fetchInstanceStatusUncached(instance).finally(() => {
      if (this.instanceStatusInFlight.get(key) === request) {
        this.instanceStatusInFlight.delete(key);
      }
    });
    this.instanceStatusInFlight.set(key, request);
    return request;
  }

  private async fetchInstanceStatusUncached(
    instance: BrowserGatewayInstanceRecord,
  ): Promise<InstanceStatusSnapshot | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1_500);
    try {
      const response = await fetch(`${instance.url}/api/instance-status`, {
        headers: {
          authorization: `Bearer ${instance.authToken}`,
          "x-agentlink-include-workspace": "1",
        },
        signal: controller.signal,
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as
        | (BrowserGatewayInstanceStatusSummary & {
            chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
          })
        | null;
      if (!body || typeof body !== "object") return undefined;
      const { chatWorkspace, ...status } = body;
      return {
        status,
        ...(chatWorkspace !== undefined ? { chatWorkspace } : {}),
      };
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private writeInstancesJson(
    res: http.ServerResponse,
    currentInstanceId: string,
    instances: BrowserGatewayInstanceListItem[],
    status = 200,
    error?: string,
    dataPlaneMode = this.resolveEffectiveDataPlaneModeFromInstances(instances),
  ): void {
    const body = error
      ? { currentInstanceId, instances, error }
      : { currentInstanceId, instances, dataPlaneMode, error };
    writeJson(res, status, body);
  }

  private async proxyToInstance(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestUrl: URL,
    instance: BrowserGatewayInstanceRecord,
  ): Promise<void> {
    const isEventStream = requestUrl.pathname === "/events";
    if (isEventStream) {
      req.socket.setTimeout(0);
      res.socket?.setTimeout(0);
    }
    const targetBase = new URL(instance.url);
    const forwardedUrl = new URL(requestUrl.pathname, targetBase);

    for (const [key, value] of requestUrl.searchParams.entries()) {
      if (key === "instanceId") continue;
      forwardedUrl.searchParams.append(key, value);
    }

    const headers: http.OutgoingHttpHeaders = { ...req.headers };
    delete headers.host;
    if (instance.authToken && instance.authToken.trim()) {
      headers.authorization = `Bearer ${instance.authToken}`;
    } else {
      delete headers.authorization;
    }

    await new Promise<void>((resolve) => {
      let proxyResponse: http.IncomingMessage | undefined;
      const proxyReq = http.request(
        {
          protocol: targetBase.protocol,
          hostname: targetBase.hostname,
          port: targetBase.port,
          method: req.method,
          path: `${forwardedUrl.pathname}${forwardedUrl.search}`,
          headers,
          timeout: isEventStream ? 0 : undefined,
        },
        (proxyRes) => {
          proxyResponse = proxyRes;
          if (isEventStream) {
            proxyRes.socket.setTimeout(0);
          }
          const statusCode = proxyRes.statusCode ?? 502;
          const responseHeaders = { ...proxyRes.headers };
          res.writeHead(statusCode, responseHeaders);
          proxyRes.pipe(res);
          proxyRes.on("end", () => resolve());
          proxyRes.on("close", () => resolve());
        },
      );
      if (isEventStream) {
        this.lifecycle.trackStream(res, () => {
          proxyReq.destroy();
          proxyResponse?.destroy();
          if (!res.destroyed && !res.writableEnded) res.end();
        });
      }

      proxyReq.on("error", (error) => {
        invalidateBrowserGatewayInstanceHealth(instance.instanceId);
        this.invalidateInstancesCatalogCache();
        if (!res.headersSent) {
          writeJson(res, 502, {
            error: "proxy_error",
            detail: String(error),
          });
        }
        resolve();
      });

      req.on("aborted", () => {
        proxyReq.destroy();
      });
      res.on("close", () => {
        proxyReq.destroy();
        resolve();
      });

      if (req.method === "GET" || req.method === "HEAD") {
        proxyReq.end();
      } else {
        req.pipe(proxyReq);
      }
    });
  }

  private async closeStartupServers(): Promise<void> {
    if (this.mdnsAdvertiser) {
      try {
        await this.mdnsAdvertiser.stop();
      } catch {
        // Best effort: startup failed before the helper became discoverable.
      }
      this.mdnsAdvertiser = null;
    }
    if (this.httpsServer?.listening) {
      this.httpsServer.closeAllConnections?.();
      await new Promise<void>((resolve) =>
        this.httpsServer?.close(() => resolve()),
      );
    }
    this.httpsServer = null;
    if (this.server.listening) {
      this.server.closeAllConnections?.();
      await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }
  }

  private async startSecureLanServer(): Promise<void> {
    const certificate = await ensureBrowserGatewayLocalCertificateAuthority();
    this.localCaCertificatePath = certificate.caCertificatePath;
    this.httpsServer = https.createServer(
      {
        cert: certificate.certificatePem,
        key: certificate.privateKeyPem,
      },
      this.handleRequest,
    );
    this.httpsServer.timeout = 0;
    this.httpsServer.keepAliveTimeout = 0;
    this.httpsServer.headersTimeout = 0;
    await new Promise<void>((resolve, reject) => {
      const server = this.httpsServer!;
      const onError = (error: Error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.secureLanPort!, this.bindHost);
    });
  }

  private isAllowedRelayHost(host: string): boolean {
    if (!/^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::\d{1,5})?$/.test(host)) {
      return false;
    }
    let requestedOrigin: string;
    try {
      requestedOrigin = new URL(
        `${this.options.secureLanAccess ? "https" : "http"}://${host}`,
      ).origin;
    } catch {
      return false;
    }
    const protocol = this.options.secureLanAccess ? "https" : "http";
    const allowedOrigins = new Set([
      `http://localhost:${this.options.port}`,
      `http://127.0.0.1:${this.options.port}`,
      `http://[::1]:${this.options.port}`,
      `https://localhost:${this.secureLanPort ?? this.options.port}`,
      `https://127.0.0.1:${this.secureLanPort ?? this.options.port}`,
      `https://[::1]:${this.secureLanPort ?? this.options.port}`,
      ...listLanIpv4UrlsForPort(
        this.secureLanPort ?? this.options.port,
        protocol,
      ).map((url) => new URL(url).origin),
      ...(this.mdnsState.url ? [new URL(this.mdnsState.url).origin] : []),
    ]);
    return allowedOrigins.has(requestedOrigin);
  }

  private isInternalClientAuthorized(req: http.IncomingMessage): boolean {
    const auth = req.headers.authorization;
    return auth === `Bearer ${this.clientSharedSecret}`;
  }

  private buildBootstrapCookie(req: http.IncomingMessage): string {
    return `${BROWSER_SESSION_COOKIE_NAME}=${encodeURIComponent(this.browserBootstrapToken)}; Path=/; HttpOnly; SameSite=Lax${(req.socket as import("tls").TLSSocket).encrypted ? "; Secure" : ""}`;
  }

  private buildDeviceCookie(token: string, req: http.IncomingMessage): string {
    // Persist across restarts — a year. Pairing is revocable server-side.
    const maxAge = 60 * 60 * 24 * 365;
    return `${BROWSER_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${(req.socket as import("tls").TLSSocket).encrypted ? "; Secure" : ""}`;
  }

  private readCookie(req: http.IncomingMessage, name: string): string | null {
    const cookieHeader = req.headers.cookie;
    if (!cookieHeader) return null;
    const pairs = cookieHeader.split(";");
    for (const pair of pairs) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const [rawName, ...rawValueParts] = trimmed.split("=");
      if (rawName !== name) continue;
      const rawValue = rawValueParts.join("=");
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
    return null;
  }

  private async authenticateRequest(
    req: http.IncomingMessage,
  ): Promise<AuthResult> {
    const cookieToken = this.readCookie(req, BROWSER_SESSION_COOKIE_NAME);
    if (!cookieToken) return { kind: "none" };
    if (cookieToken === this.browserBootstrapToken) {
      return { kind: "bootstrap" };
    }
    const device = await this.deviceStore.matchToken(cookieToken);
    if (device) {
      return {
        kind: "device",
        deviceId: device.id,
        deviceLabel: device.label,
      };
    }
    return { kind: "none" };
  }

  private recordDeviceActivity(auth: AuthResult): Promise<void> {
    if (auth.kind !== "device") return Promise.resolve();
    return this.deviceStore.touchLastSeen(auth.deviceId).catch(() => undefined);
  }

  private async handleLeaseRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayClientLeaseRequest;
      if (!body || typeof body.clientId !== "string" || !body.clientId.trim()) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }

      const now = Date.now();
      const ttlMs =
        typeof body.ttlMs === "number" && Number.isFinite(body.ttlMs)
          ? Math.max(5_000, Math.min(body.ttlMs, 120_000))
          : 30_000;
      const leaseExpiresAtMs = now + ttlMs;
      const clientId = body.clientId.trim();
      this.activeClientLeases.set(clientId, leaseExpiresAtMs);
      this.lastLeaseActivityAtMs = now;
      logHelper(
        `lease clientId=${clientId} ttlMs=${ttlMs} activeLeases=${this.getActiveLeaseCount()} expiresAt=${new Date(leaseExpiresAtMs).toISOString()}`,
      );

      await this.writeDiscovery();

      writeJson(res, 200, {
        ok: true,
        clientId,
        leaseExpiresAt: new Date(leaseExpiresAtMs).toISOString(),
      });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleReleaseRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayClientReleaseRequest;
      if (!body || typeof body.clientId !== "string" || !body.clientId.trim()) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }

      const clientId = body.clientId.trim();
      this.activeClientLeases.delete(clientId);
      let ownerRegistration;
      if (
        typeof body.ownerId === "string" &&
        body.ownerId.trim() &&
        typeof body.ownerGenerationId === "string" &&
        body.ownerGenerationId.trim()
      ) {
        const current = this.coreOwnerRegistry.get(body.ownerId.trim());
        if (current?.ownerGenerationId === body.ownerGenerationId.trim()) {
          ownerRegistration = this.coreOwnerRegistry.markDisconnected(
            body.ownerId.trim(),
          );
          this.invalidateInstancesCatalogCache();
        }
      }
      this.lastLeaseActivityAtMs = Date.now();
      logHelper(
        `release clientId=${clientId} activeLeases=${this.getActiveLeaseCount()}`,
      );
      await this.writeDiscovery();

      writeJson(res, 200, { ok: true, ownerRegistration });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleCoreOwnerRegisterRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayCoreOwnerLeaseRegistration | null;
      if (!this.isValidCoreOwnerRegistration(body)) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const now = Date.now();
      const registration = this.coreOwnerRegistry.registerWithCollisionPolicy({
        ...body,
        ownerId: body.ownerId.trim(),
        displayName: body.displayName.trim(),
        ownerGenerationId: body.ownerGenerationId.trim(),
        instanceId: body.instanceId?.trim() || undefined,
        processId: body.processId,
        now,
      });
      const previousUpdate = this.productUpdateStatus.get(
        registration.effectiveOwnerId,
        registration.registration.ownerGenerationId,
        now,
      );
      if (!previousUpdate)
        this.productUpdateStatus.removeOwner(registration.effectiveOwnerId);
      const productUpdatePublished = Boolean(
        body.productUpdatesSupported === true &&
        body.productUpdate &&
        this.productUpdateStatus.publish(
          registration.effectiveOwnerId,
          registration.registration.ownerGenerationId,
          body.productUpdate.state,
          body.productUpdate.requestId,
          now,
        ),
      );
      this.dataPlaneRoutes.ownerRegistered(
        registration.effectiveOwnerId,
        registration.registration.ownerGenerationId,
      );
      this.commandRoutes.ownerRegistered(
        registration.effectiveOwnerId,
        registration.registration.ownerGenerationId,
      );
      this.relayStore.ownerRegistered(
        registration.effectiveOwnerId,
        registration.registration.ownerGenerationId,
      );
      this.relayRoutes.ownerRegistered(
        registration.effectiveOwnerId,
        registration.registration.ownerGenerationId,
      );
      this.invalidateInstancesCatalogCache();
      this.lastLeaseActivityAtMs = now;
      logHelper(
        `core-owner register requestedOwnerId=${registration.requestedOwnerId} effectiveOwnerId=${registration.effectiveOwnerId} resolution=${registration.resolution} generation=${registration.registration.ownerGenerationId} kind=${registration.registration.owner.ownerKind}`,
      );
      writeJson(res, 200, {
        ok: true,
        helperGenerationId: this.helperGenerationId,
        requestedOwnerId: registration.requestedOwnerId,
        effectiveOwnerId: registration.effectiveOwnerId,
        resolution: registration.resolution,
        ownerRegistration: registration.registration,
        dataPlaneFeatures: [...BROWSER_GATEWAY_DATA_PLANE_FEATURES],
        productUpdatesSupported: productUpdatePublished,
        ...(productUpdatePublished
          ? {
              productUpdateRequest: this.productUpdateStatus.getPending(
                registration.effectiveOwnerId,
                registration.registration.ownerGenerationId,
                now,
              ),
            }
          : {}),
      });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleCoreOwnerHeartbeatRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayCoreOwnerHeartbeatRequest | null;
      if (
        !body ||
        typeof body.ownerId !== "string" ||
        !body.ownerId.trim() ||
        typeof body.ownerGenerationId !== "string" ||
        !body.ownerGenerationId.trim() ||
        !this.isCoreCapabilities(body.capabilities) ||
        !this.isMemoryRuntimeDescriptor(body.memoryRuntime)
      ) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const now = Date.now();
      const ownerRegistration = this.coreOwnerRegistry.heartbeat({
        ownerId: body.ownerId.trim(),
        ownerGenerationId: body.ownerGenerationId.trim(),
        capabilities: body.capabilities,
        now,
      });
      if (!ownerRegistration) {
        writeJson(res, 404, { error: "owner_not_registered" });
        return;
      }
      const productUpdatePublished = Boolean(
        body.productUpdatesSupported === true &&
        body.productUpdate &&
        this.productUpdateStatus.publish(
          body.ownerId.trim(),
          body.ownerGenerationId.trim(),
          body.productUpdate.state,
          body.productUpdate.requestId,
          now,
        ),
      );
      const productUpdateRequest = productUpdatePublished
        ? this.productUpdateStatus.getPending(
            body.ownerId.trim(),
            body.ownerGenerationId.trim(),
            now,
          )
        : undefined;
      this.relayRoutes.ownerCatalogChanged();
      writeJson(res, 200, {
        ok: true,
        ownerRegistration,
        productUpdatesSupported: productUpdatePublished,
        ...(productUpdateRequest ? { productUpdateRequest } : {}),
      });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private handleCoreOwnersListRequest(res: http.ServerResponse): void {
    const now = Date.now();
    writeJson(res, 200, {
      now,
      owners: this.coreOwnerRegistry.list(now),
    });
  }

  private isValidCoreOwnerRegistration(
    body: BrowserGatewayCoreOwnerLeaseRegistration | null,
  ): body is BrowserGatewayCoreOwnerLeaseRegistration {
    return Boolean(
      body &&
      typeof body.ownerId === "string" &&
      body.ownerId.trim() &&
      this.isCoreHostKind(body.ownerKind) &&
      typeof body.displayName === "string" &&
      body.displayName.trim() &&
      typeof body.ownerGenerationId === "string" &&
      body.ownerGenerationId.trim() &&
      this.isCoreSessionScope(body.scope) &&
      this.isCoreCapabilities(body.capabilities) &&
      this.isMemoryRuntimeDescriptor(body.memoryRuntime),
    );
  }

  private isMemoryRuntimeDescriptor(
    value: unknown,
  ): value is BrowserGatewayMemoryRuntimeDescriptor | undefined {
    if (value === undefined) return true;
    if (!value || typeof value !== "object") return false;
    const descriptor = value as Partial<BrowserGatewayMemoryRuntimeDescriptor>;
    return Boolean(
      (descriptor.mode === "off" || descriptor.mode === "autonomous") &&
      typeof descriptor.retrievalStoreRoot === "string" &&
      descriptor.retrievalStoreRoot.trim() &&
      path.isAbsolute(descriptor.retrievalStoreRoot),
    );
  }

  private isCoreCapabilities(
    value: unknown,
  ): value is CoreCapabilityStatusDto[] | undefined {
    if (value === undefined) return true;
    if (!Array.isArray(value)) return false;
    return value.every(
      (capability) =>
        capability !== null &&
        typeof capability === "object" &&
        typeof capability.capabilityId === "string" &&
        Boolean(capability.capabilityId.trim()) &&
        (capability.state === "enabled" ||
          capability.state === "disabled" ||
          capability.state === "requires_approval" ||
          capability.state === "unavailable") &&
        (capability.reason === undefined ||
          typeof capability.reason === "string"),
    );
  }

  private isCoreHostKind(value: unknown): value is CoreHostKind {
    return (
      typeof value === "string" && CORE_HOST_KINDS.has(value as CoreHostKind)
    );
  }

  private isCoreSessionScope(value: unknown): value is CoreSessionScopeDto {
    if (!value || typeof value !== "object") return false;
    const scope = value as Partial<CoreSessionScopeDto>;
    if (scope.kind === "workspace") {
      return Boolean(
        typeof scope.workspaceId === "string" &&
        scope.workspaceId.trim() &&
        typeof scope.displayName === "string" &&
        scope.displayName.trim(),
      );
    }
    if (scope.kind === "projectless") {
      return Boolean(
        typeof scope.scopeId === "string" &&
        scope.scopeId.trim() &&
        typeof scope.displayName === "string" &&
        scope.displayName.trim(),
      );
    }
    return false;
  }

  private async handleModelCatalogPublishRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayModelCatalogPublishRequest | null;
      if (!this.isValidModelCatalogPublishRequest(body)) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      if (body.helperGenerationId !== this.helperGenerationId) {
        writeJson(res, 409, { error: "helper_generation_mismatch" });
        return;
      }
      const owner = this.coreOwnerRegistry.get(body.publishedByOwnerId.trim());
      if (!owner) {
        writeJson(res, 409, { error: "owner_not_registered" });
        return;
      }
      if (
        owner.status !== "connected" ||
        owner.ownerGenerationId !== body.publishedByOwnerGenerationId.trim()
      ) {
        writeJson(res, 409, { error: "owner_generation_mismatch" });
        return;
      }
      const decodedProfiles = this.decodePublishedPromptProfiles(body);
      if (decodedProfiles.status !== "valid") {
        writeJson(res, decodedProfiles.status === "version" ? 409 : 400, {
          error:
            decodedProfiles.status === "version"
              ? "prompt_profile_version_mismatch"
              : "invalid_request",
          ...(decodedProfiles.status === "version"
            ? {
                message:
                  "Prompt profile publication is incompatible. Update AgentLink and reload the model owner and browser helper, then republish the catalog.",
              }
            : {}),
        });
        return;
      }
      const publishedAt = Date.now();
      const candidateSnapshot: BrowserGatewayPrivateModelCatalogSnapshot = {
        publishedByOwnerId: body.publishedByOwnerId.trim(),
        publishedByOwnerGenerationId: body.publishedByOwnerGenerationId.trim(),
        publishedAt,
        models: body.models.map((model) => ({
          ...model,
          id: model.id.trim(),
          displayName: model.displayName.trim(),
          providerId: model.providerId.trim(),
        })),
        openAiCompatibleRuntimeProfiles: Object.fromEntries(
          Object.entries(body.openAiCompatibleRuntimeProfiles ?? {}).map(
            ([providerId, profile]) => [
              providerId,
              {
                ...profile,
                reasoningEffortMode: profile.reasoningEffortMode ?? "none",
              },
            ],
          ),
        ),
        promptProfileResolutions: decodedProfiles.resolutions,
      };
      this.modelCatalogSnapshots.set(
        candidateSnapshot.publishedByOwnerId,
        candidateSnapshot,
      );
      this.latestModelCatalogOwnerId = candidateSnapshot.publishedByOwnerId;
      if (
        !this.askAgentModelOwnerId ||
        this.askAgentModelOwnerId === candidateSnapshot.publishedByOwnerId
      ) {
        this.applyModelCatalogForOwner(candidateSnapshot.publishedByOwnerId);
      }
      this.logAskAgentEvent("model-catalog.published", {
        ownerId: candidateSnapshot.publishedByOwnerId,
        modelCount: candidateSnapshot.models.length,
      });
      const response = this.buildAskAgentSnapshotResponse(
        publishedAt,
        await this.resolveInitialTheme(null),
      );
      await this.publishAskAgentSnapshot(response.snapshot);
      writeJson(res, 200, {
        ok: true,
        publishedAt,
        modelCount: candidateSnapshot.models.length,
      });
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private isValidModelCatalogPublishRequest(
    body: BrowserGatewayModelCatalogPublishRequest | null,
  ): body is BrowserGatewayModelCatalogPublishRequest {
    return Boolean(
      body &&
      typeof body.publishedByOwnerId === "string" &&
      body.publishedByOwnerId.trim() &&
      typeof body.publishedByOwnerGenerationId === "string" &&
      body.publishedByOwnerGenerationId.trim() &&
      typeof body.helperGenerationId === "string" &&
      body.helperGenerationId.trim() &&
      Array.isArray(body.models) &&
      body.models.length > 0 &&
      body.models.every((model) => this.isValidModelCatalogEntry(model)) &&
      new Set(body.models.map((model) => model.id.trim())).size ===
        body.models.length &&
      this.isValidOpenAiCompatibleRuntimeProfiles(
        body.openAiCompatibleRuntimeProfiles,
        body.models,
      ),
    );
  }

  private isValidModelCatalogEntry(
    value: unknown,
  ): value is CoreModelCatalogEntry {
    if (!value || typeof value !== "object") return false;
    const model = value as Partial<CoreModelCatalogEntry>;
    return Boolean(
      typeof model.id === "string" &&
      model.id.trim() &&
      typeof model.displayName === "string" &&
      model.displayName.trim() &&
      typeof model.providerId === "string" &&
      model.providerId.trim() &&
      typeof model.contextWindow === "number" &&
      Number.isFinite(model.contextWindow) &&
      model.contextWindow > 0 &&
      typeof model.authenticated === "boolean" &&
      this.isValidModelCatalogReadiness(model) &&
      (model.reasoningEfforts === undefined ||
        (Array.isArray(model.reasoningEfforts) &&
          model.reasoningEfforts.every(isCoreReasoningEffort))) &&
      (model.defaultReasoningEffort === undefined ||
        isCoreReasoningEffort(model.defaultReasoningEffort)),
    );
  }

  private isValidModelCatalogReadiness(
    model: Partial<CoreModelCatalogEntry>,
  ): boolean {
    const readiness = model.readiness;
    if (readiness === undefined) return true;
    if (!readiness || typeof readiness !== "object") return false;
    if (readiness.status === "ready" || readiness.status === "checking") {
      return true;
    }
    if (readiness.status === "unavailable") {
      return (
        readiness.reason === undefined || typeof readiness.reason === "string"
      );
    }
    const action = readiness.action;
    if (readiness.status === "configuration_required") {
      return Boolean(
        action?.kind === "configure_provider" &&
        typeof action.providerId === "string" &&
        action.providerId.trim() === model.providerId?.trim(),
      );
    }
    if (readiness.status !== "credentials_required") return false;
    return Boolean(
      (action === undefined ||
        ((action.kind === "oauth" ||
          action.kind === "api_key" ||
          action.kind === "configure_provider") &&
          typeof action.providerId === "string" &&
          action.providerId.trim() === model.providerId?.trim())) &&
      (readiness.reason === undefined || typeof readiness.reason === "string"),
    );
  }

  private decodePublishedPromptProfiles(
    body: BrowserGatewayModelCatalogPublishRequest,
  ):
    | { status: "valid"; resolutions: BrowserGatewayPromptProfileResolutions }
    | { status: "invalid" | "version" } {
    const value = body.promptProfileResolutions;
    if (value === undefined) return { status: "valid", resolutions: {} };
    if (!value || typeof value !== "object" || Array.isArray(value))
      return { status: "invalid" };
    const advertisedProviders = new Map(
      body.models.map((model) => [
        model.id,
        normalizeBrowserGatewayModelCredentialProviderId(model.providerId),
      ]),
    );
    const resolutions = new Map<string, PromptProfileResolution>();
    let unsupportedVersion = false;
    for (const [modelId, evidence] of Object.entries(value)) {
      if (!evidence || typeof evidence !== "object" || Array.isArray(evidence))
        return { status: "invalid" };
      const resolution = evidence as unknown as Record<string, unknown>;
      if (
        !isPromptProfile(resolution.profile) ||
        resolution.modelId !== modelId ||
        !advertisedProviders.has(modelId) ||
        advertisedProviders.get(modelId) !== resolution.providerId ||
        typeof resolution.source !== "string" ||
        !resolution.source ||
        resolution.source.length > 128 ||
        typeof resolution.policyRevision !== "string" ||
        !resolution.policyRevision ||
        resolution.policyRevision.length > 128
      ) {
        return { status: "invalid" };
      }
      const legacy = resolution.policyRevision === "prompt-profile-policy-v1";
      const knownSource = [
        "exact-model-override",
        "evaluated-model",
        "compatibility-default",
        ...(!legacy ? ["configured-model", "automatic-model"] : []),
      ].includes(resolution.source);
      if (
        !knownSource ||
        (!legacy &&
          resolution.policyRevision !== PROMPT_PROFILE_POLICY_REVISION)
      ) {
        unsupportedVersion = true;
        continue;
      }
      const currentEvidence = {
        ...resolution,
        policyRevision: PROMPT_PROFILE_POLICY_REVISION,
      };
      if (!isCurrentPromptProfileResolution(currentEvidence))
        return { status: "invalid" };
      const providerId = advertisedProviders.get(modelId)!;
      resolutions.set(
        modelId,
        resolvePromptProfile({
          providerId,
          modelId,
          configuredProfile:
            body.openAiCompatibleRuntimeProfiles?.[providerId]?.models[modelId]
              ?.promptProfile ??
            (currentEvidence.source === "configured-model"
              ? currentEvidence.profile
              : undefined),
          overrides:
            currentEvidence.source === "exact-model-override"
              ? { [modelId]: currentEvidence.profile }
              : undefined,
        }),
      );
    }
    return unsupportedVersion
      ? { status: "version" }
      : { status: "valid", resolutions: Object.fromEntries(resolutions) };
  }

  private isValidOpenAiCompatibleRuntimeProfiles(
    value: BrowserGatewayOpenAiCompatibleRuntimeProfiles | undefined,
    models: readonly CoreModelCatalogEntry[],
  ): boolean {
    if (value === undefined) {
      return !models.some((model) =>
        model.providerId.startsWith("openai-compatible:"),
      );
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const modelProviders = new Map(
      models.map((model) => [model.id, model.providerId] as const),
    );
    const customProviderIds = new Set(
      models
        .filter((model) => model.providerId.startsWith("openai-compatible:"))
        .map((model) => model.providerId),
    );
    if (
      Object.keys(value).some(
        (providerId) => !customProviderIds.has(providerId),
      )
    ) {
      return false;
    }
    for (const providerId of customProviderIds) {
      const profile = value[providerId];
      if (!profile || !this.isValidOpenAiCompatibleRuntimeProfile(profile)) {
        return false;
      }
      if (profile.providerId !== providerId) return false;
      const expectedModelIds = models
        .filter((model) => model.providerId === providerId)
        .map((model) => model.id)
        .sort();
      const profileModelIds = Object.keys(profile.models).sort();
      if (
        expectedModelIds.length !== profileModelIds.length ||
        expectedModelIds.some(
          (modelId, index) =>
            modelId !== profileModelIds[index] ||
            modelProviders.get(modelId) !== providerId,
        )
      ) {
        return false;
      }
    }
    return true;
  }

  private isValidOpenAiCompatibleRuntimeProfile(
    value: unknown,
  ): value is OpenAiCompatibleRuntimeProfile {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const profile = value as Partial<OpenAiCompatibleRuntimeProfile>;
    const allowedKeys = new Set([
      "providerId",
      "baseUrl",
      "profile",
      "reasoningEffortMode",
      "headers",
      "timeoutMs",
      "authRequired",
      "supportsStoreFalse",
      "meridianSessionAffinity",
      "sessionId",
      "models",
    ]);
    if (Object.keys(value).some((key) => !allowedKeys.has(key))) return false;
    if (
      (profile.supportsStoreFalse !== undefined &&
        typeof profile.supportsStoreFalse !== "boolean") ||
      (profile.meridianSessionAffinity !== undefined &&
        typeof profile.meridianSessionAffinity !== "boolean") ||
      (profile.sessionId !== undefined &&
        !this.isValidOpenAiCompatibleSessionIdMapping(profile.sessionId))
    ) {
      return false;
    }
    let baseUrl: URL;
    try {
      baseUrl = new URL(String(profile.baseUrl));
    } catch {
      return false;
    }
    if (
      (baseUrl.protocol !== "https:" && baseUrl.protocol !== "http:") ||
      baseUrl.username ||
      baseUrl.password ||
      baseUrl.search ||
      baseUrl.hash
    ) {
      return false;
    }
    if (
      typeof profile.providerId !== "string" ||
      !profile.providerId.startsWith("openai-compatible:") ||
      (profile.profile !== "generic" && profile.profile !== "openrouter") ||
      (profile.reasoningEffortMode !== undefined &&
        profile.reasoningEffortMode !== "none" &&
        profile.reasoningEffortMode !== "reasoning_effort" &&
        profile.reasoningEffortMode !== "reasoning.effort" &&
        profile.reasoningEffortMode !== "output_config.effort") ||
      typeof profile.timeoutMs !== "number" ||
      !Number.isFinite(profile.timeoutMs) ||
      profile.timeoutMs < 1_000 ||
      profile.timeoutMs > 600_000 ||
      typeof profile.authRequired !== "boolean" ||
      !profile.models ||
      typeof profile.models !== "object" ||
      Array.isArray(profile.models)
    ) {
      return false;
    }
    if (profile.headers !== undefined) {
      if (
        !profile.headers ||
        typeof profile.headers !== "object" ||
        Array.isArray(profile.headers) ||
        Object.keys(profile.headers).length > 32
      ) {
        return false;
      }
      const forbidden =
        /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i;
      for (const [name, headerValue] of Object.entries(profile.headers)) {
        if (
          !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(name) ||
          forbidden.test(name) ||
          typeof headerValue !== "string" ||
          headerValue.length > 8_192 ||
          headerValue.includes("\r") ||
          headerValue.includes("\n") ||
          headerValue.includes("\0")
        ) {
          return false;
        }
      }
    }
    for (const [modelId, model] of Object.entries(profile.models)) {
      if (
        !model ||
        typeof model !== "object" ||
        Array.isArray(model) ||
        Object.keys(model).some(
          (key) =>
            ![
              "id",
              "model",
              "modelFamily",
              "promptProfile",
              "capabilities",
            ].includes(key),
        ) ||
        model.id !== modelId ||
        typeof model.model !== "string" ||
        !model.model.trim() ||
        model.model.length > 1_024 ||
        (model.promptProfile !== undefined &&
          !isPromptProfile(model.promptProfile)) ||
        (model.modelFamily !== undefined &&
          model.modelFamily !== "anthropic" &&
          model.modelFamily !== "openai") ||
        !model.capabilities ||
        typeof model.capabilities !== "object"
      ) {
        return false;
      }
    }
    return true;
  }

  private isValidOpenAiCompatibleSessionIdMapping(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const mapping = value as { location?: unknown; name?: unknown };
    if (
      Object.keys(value).some((key) => key !== "location" && key !== "name") ||
      typeof mapping.name !== "string"
    ) {
      return false;
    }
    if (mapping.location === "header") {
      return (
        /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,128}$/.test(mapping.name) &&
        !/^(authorization|proxy-authorization|cookie|set-cookie|x-api-key)$/i.test(
          mapping.name,
        )
      );
    }
    return (
      mapping.location === "body" &&
      /^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(mapping.name)
    );
  }

  private async handleModelCredentialGrantRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayModelCredentialGrantRequest | null;
      if (!this.isValidModelCredentialGrantRequest(body)) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      if (body.helperGenerationId !== this.helperGenerationId) {
        writeJson(res, 409, { error: "helper_generation_mismatch" });
        return;
      }
      const owner = this.coreOwnerRegistry.get(body.grantedByOwnerId.trim());
      if (
        !owner ||
        owner.status !== "connected" ||
        owner.ownerGenerationId !== body.grantedByOwnerGenerationId.trim()
      ) {
        writeJson(res, 409, { error: "owner_generation_mismatch" });
        return;
      }
      const now = Date.now();
      const ttlMs =
        typeof body.ttlMs === "number" && Number.isFinite(body.ttlMs)
          ? Math.max(5_000, Math.min(body.ttlMs, 24 * 60 * 60_000))
          : 24 * 60 * 60_000;
      const credential = this.modelCredentialCache.grant({
        providerId: body.providerId.trim(),
        method: body.method,
        bearerToken: body.bearerToken.trim(),
        grantedByOwnerId: body.grantedByOwnerId.trim(),
        grantedByOwnerGenerationId: body.grantedByOwnerGenerationId.trim(),
        modelScopes: body.modelScopes.map((scope) => scope.trim()),
        helperGenerationId: body.helperGenerationId.trim(),
        ttlMs,
        accountId: body.accountId?.trim() || undefined,
        accountLabel: body.accountLabel?.trim() || undefined,
        canRefresh: body.canRefresh === true,
        now,
      });
      writeJson(res, 200, {
        ok: true,
        credential: {
          providerId: credential.providerId,
          method: credential.method,
          modelScopes: credential.modelScopes,
          grantedByOwnerId: credential.grantedByOwnerId,
          grantedAt: credential.grantedAt,
          expiresAt: credential.expiresAt,
          accountLabel: credential.accountLabel,
          canRefresh: credential.canRefresh,
        },
      });
      const response = this.buildAskAgentSnapshotResponse(
        now,
        await this.resolveInitialTheme(null),
      );
      await this.publishAskAgentSnapshot(response.snapshot);
      void this.drainAskAgentMessageQueue();
    } catch (err) {
      const invalidJson =
        err instanceof Error && err.message === "invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleModelCredentialClearRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const body = (await readJsonBody(req).catch(
      () => null,
    )) as BrowserGatewayModelCredentialClearRequest | null;
    if (
      !body ||
      typeof body.grantedByOwnerId !== "string" ||
      !body.grantedByOwnerId.trim() ||
      typeof body.grantedByOwnerGenerationId !== "string" ||
      !body.grantedByOwnerGenerationId.trim() ||
      (body.providerId !== undefined &&
        (typeof body.providerId !== "string" || !body.providerId.trim()))
    ) {
      writeJson(res, 400, { error: "invalid_request" });
      return;
    }
    const owner = this.coreOwnerRegistry.get(body.grantedByOwnerId.trim());
    if (
      !owner ||
      owner.status !== "connected" ||
      owner.ownerGenerationId !== body.grantedByOwnerGenerationId.trim()
    ) {
      writeJson(res, 409, { error: "owner_generation_mismatch" });
      return;
    }
    const providerId = body.providerId?.trim();
    const removed =
      this.modelCredentialCache.clear({
        grantedByOwnerId: body.grantedByOwnerId.trim(),
        grantedByOwnerGenerationId: body.grantedByOwnerGenerationId.trim(),
        providerId,
      }) !== null;
    const payload: BrowserGatewayModelCredentialClearResponse = {
      ok: true,
      removed,
      ...(providerId ? { providerId } : {}),
    };
    writeJson(res, 200, payload);
    const now = Date.now();
    const response = this.buildAskAgentSnapshotResponse(
      now,
      await this.resolveInitialTheme(null),
    );
    await this.publishAskAgentSnapshot(response.snapshot);
  }

  private async handleModelAuthLeaseRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayModelAuthLeaseRequest | null;
      if (!this.isValidModelAuthLeaseRequest(body)) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      if (
        body.helperGenerationId &&
        body.helperGenerationId !== this.helperGenerationId
      ) {
        writeJson(res, 409, { error: "helper_generation_mismatch" });
        return;
      }
      const ttlMs =
        typeof body.ttlMs === "number" && Number.isFinite(body.ttlMs)
          ? Math.max(5_000, Math.min(body.ttlMs, 5 * 60_000))
          : 60_000;
      const lease = this.modelAuthLeaseStore.requestLease({
        providerId: body.providerId.trim(),
        method: body.method,
        grantedByOwnerId: body.grantedByOwnerId.trim(),
        grantedToOwnerId: body.grantedToOwnerId.trim(),
        grantedToOwnerGenerationId: body.grantedToOwnerGenerationId.trim(),
        modelScopes: body.modelScopes.map((scope) => scope.trim()),
        ttlMs,
        auditId: body.auditId?.trim() || undefined,
        now: Date.now(),
      });
      writeJson(res, 200, { ok: true, lease });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === "browser_gateway_core_owner_unavailable") {
        writeJson(res, 404, { error: "owner_not_connected" });
        return;
      }
      if (
        message === "browser_gateway_model_auth_lease_owner_generation_mismatch"
      ) {
        writeJson(res, 409, { error: "owner_generation_mismatch" });
        return;
      }
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleModelAuthLeaseValidateRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayModelAuthLeaseValidationRequest | null;
      if (!this.isValidModelAuthLeaseValidationRequest(body)) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const validation = this.modelAuthLeaseStore.validateLease({
        leaseId: body.leaseId.trim(),
        ownerId: body.ownerId.trim(),
        ownerGenerationId: body.ownerGenerationId.trim(),
        modelScope: body.modelScope.trim(),
        now: Date.now(),
      });
      writeJson(res, 200, { ok: true, validation });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handleModelAuthLeaseRevokeRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayModelAuthLeaseRevokeRequest | null;
      if (!body || typeof body.leaseId !== "string" || !body.leaseId.trim()) {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const lease = this.modelAuthLeaseStore.revokeLease(
        body.leaseId.trim(),
        Date.now(),
      );
      writeJson(res, 200, { ok: true, lease });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private isValidModelCredentialGrantRequest(
    body: BrowserGatewayModelCredentialGrantRequest | null,
  ): body is BrowserGatewayModelCredentialGrantRequest {
    return Boolean(
      body &&
      typeof body.providerId === "string" &&
      body.providerId.trim() &&
      (body.method === "oauth" || body.method === "apiKey") &&
      typeof body.bearerToken === "string" &&
      body.bearerToken.trim() &&
      typeof body.grantedByOwnerId === "string" &&
      body.grantedByOwnerId.trim() &&
      typeof body.grantedByOwnerGenerationId === "string" &&
      body.grantedByOwnerGenerationId.trim() &&
      typeof body.helperGenerationId === "string" &&
      body.helperGenerationId.trim() &&
      Array.isArray(body.modelScopes) &&
      body.modelScopes.some(
        (scope) => typeof scope === "string" && scope.trim(),
      ),
    );
  }

  private isValidModelAuthLeaseRequest(
    body: BrowserGatewayModelAuthLeaseRequest | null,
  ): body is BrowserGatewayModelAuthLeaseRequest {
    return Boolean(
      body &&
      typeof body.providerId === "string" &&
      body.providerId.trim() &&
      (body.method === "oauth" || body.method === "apiKey") &&
      typeof body.grantedByOwnerId === "string" &&
      body.grantedByOwnerId.trim() &&
      typeof body.grantedToOwnerId === "string" &&
      body.grantedToOwnerId.trim() &&
      typeof body.grantedToOwnerGenerationId === "string" &&
      body.grantedToOwnerGenerationId.trim() &&
      typeof body.helperGenerationId === "string" &&
      body.helperGenerationId.trim() &&
      Array.isArray(body.modelScopes) &&
      body.modelScopes.some(
        (scope) => typeof scope === "string" && scope.trim(),
      ),
    );
  }

  private isValidModelAuthLeaseValidationRequest(
    body: BrowserGatewayModelAuthLeaseValidationRequest | null,
  ): body is BrowserGatewayModelAuthLeaseValidationRequest {
    return Boolean(
      body &&
      typeof body.leaseId === "string" &&
      body.leaseId.trim() &&
      typeof body.ownerId === "string" &&
      body.ownerId.trim() &&
      typeof body.ownerGenerationId === "string" &&
      body.ownerGenerationId.trim() &&
      typeof body.modelScope === "string" &&
      body.modelScope.trim(),
    );
  }

  private async handlePairingCreate(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayPairingCreateRequest | null;
      const label =
        body && typeof body.label === "string"
          ? body.label.trim().slice(0, 200)
          : undefined;
      const pairing = this.pairingBroker.create({ label });

      const urls = this.buildPairingUrls();
      const response: BrowserGatewayPairingCreateResponse = {
        pairingId: pairing.pairingId,
        code: pairing.code,
        expiresAt: new Date(pairing.expiresAt).toISOString(),
        pairingUrls: urls,
      };
      writeJson(res, 200, response);
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handlePairingCancel(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayPairingCancelRequest | null;
      if (!body || typeof body.pairingId !== "string") {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      this.pairingBroker.cancel(body.pairingId);
      writeJson(res, 200, { ok: true });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handlePairingStatus(
    requestUrl: URL,
    res: http.ServerResponse,
  ): Promise<void> {
    const id = requestUrl.searchParams.get("id");
    if (!id) {
      writeJson(res, 400, { error: "missing_id" });
      return;
    }
    const status = this.pairingBroker.getStatus(id);
    if (!status) {
      const notFound: BrowserGatewayPairingStatusResponse = {
        pairingId: id,
        status: "expired",
        expiresAt: new Date(0).toISOString(),
      };
      writeJson(res, 200, notFound);
      return;
    }
    writeJson(res, 200, status);
  }

  private async handleDevicesList(res: http.ServerResponse): Promise<void> {
    const devices = await this.deviceStore.list();
    const response: BrowserGatewayDevicesListResponse = { devices };
    writeJson(res, 200, response);
  }

  private async handleDevicesRevoke(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const body = (await readJsonBody(
        req,
      )) as BrowserGatewayDeviceRevokeRequest | null;
      if (!body || typeof body.deviceId !== "string") {
        writeJson(res, 400, { error: "invalid_request" });
        return;
      }
      const removed = await this.deviceStore.revoke(body.deviceId);
      if (removed) {
        this.relayRoutes.closeDevice(body.deviceId);
        this.commandRoutes.closeSession(`device:${body.deviceId}`);
      }
      writeJson(res, 200, { ok: true, removed });
    } catch (err) {
      const invalidJson = String(err) === "Error: invalid_json";
      writeJson(res, invalidJson ? 400 : 500, {
        error: invalidJson ? "invalid_json" : "internal_error",
      });
    }
  }

  private async handlePairingPageGet(
    res: http.ServerResponse,
    errorMessage: string | null,
  ): Promise<void> {
    writeHtml(res, 200, this.renderPairingHtml(errorMessage));
  }

  private async handlePairingPagePost(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    let code = "";
    const contentType = req.headers["content-type"] ?? "";
    try {
      if (contentType.includes("application/json")) {
        const body = (await readJsonBody(req)) as { code?: unknown };
        code = typeof body?.code === "string" ? body.code : "";
      } else {
        const form = await readFormBody(req);
        code = form.code ?? "";
      }
    } catch {
      writeHtml(res, 400, this.renderPairingHtml("Invalid request."));
      return;
    }

    const remote = req.socket.remoteAddress ?? "unknown";
    const attemptResult = this.pairingBroker.attempt(code, remote);
    if (!attemptResult.ok) {
      const reasonText =
        attemptResult.reason === "rate_limited"
          ? "Too many attempts. Try again in a few minutes."
          : attemptResult.reason === "expired"
            ? "That code has expired. Generate a new one in the AgentLink chat."
            : "That code isn't valid. Check the characters and try again.";
      writeHtml(res, 401, this.renderPairingHtml(reasonText));
      return;
    }

    const deviceLabel =
      attemptResult.label ??
      this.buildDefaultDeviceLabel(
        req.headers["user-agent"] ?? "Unknown device",
        remote,
      );
    const { token, device } = await this.deviceStore.register(deviceLabel);
    this.pairingBroker.markConsumed(
      attemptResult.pairingId,
      device.id,
      device.label,
    );

    const destination = "/";
    res.writeHead(303, {
      Location: destination,
      "Set-Cookie": this.buildDeviceCookie(token, req),
      "Cache-Control": "no-store",
    });
    res.end();
  }

  private buildDefaultDeviceLabel(userAgent: string, remote: string): string {
    const shortened = userAgent.slice(0, 80);
    const normalizedRemote = remote.startsWith("::ffff:")
      ? remote.slice(7)
      : remote;
    return `${shortened} (${normalizedRemote})`;
  }

  private buildPairingUrls(): string[] {
    const urls = new Set<string>();
    if (this.mdnsState.enabled && this.mdnsState.url) {
      urls.add(`${this.mdnsState.url}/pair`);
    }
    const protocol = this.options.secureLanAccess ? "https" : "http";
    if (!this.options.secureLanAccess) {
      for (const url of listLanIpv4UrlsForPort(
        this.secureLanPort ?? this.options.port,
        protocol,
      )) {
        urls.add(`${url}/pair`);
      }
    }
    // Always include loopback as a last-resort debug URL.
    urls.add(`http://127.0.0.1:${this.options.port}/pair`);
    return Array.from(urls);
  }

  private async startMdnsAdvertiser(): Promise<void> {
    const advertiser =
      this.mdnsAdvertiser ??
      new MdnsAdvertiser({
        desiredName: this.options.mdnsName ?? DEFAULT_MDNS_NAME,
        port: this.secureLanPort ?? this.options.port,
        protocol: this.options.secureLanAccess ? "https" : "http",
        log: (message) => process.stdout.write(`${message}\n`),
      });
    this.mdnsAdvertiser = advertiser;
    try {
      const state = await advertiser.start();
      this.mdnsState = {
        enabled: true,
        hostName: state.hostName,
        url: state.urls[0],
      };
    } catch (err) {
      process.stderr.write(
        `[mdns] failed to start — falling back to IP access only: ${String(err)}\n`,
      );
      this.mdnsState = { enabled: false };
      this.mdnsAdvertiser = null;
    }
  }

  private handleAskAgentTurnChanged(active: boolean): void {
    if (active) {
      this.releaseAskAgentTurnLiveness?.();
      this.releaseAskAgentTurnLiveness =
        this.lifecycle.acquireLiveness("ask_agent_turn");
      return;
    }
    if (this.standaloneMcpTurnOwner) {
      this.standaloneMcpRuntime?.releaseTurn?.(
        this.standaloneMcpTurnOwner.sessionId,
        this.standaloneMcpTurnOwner.turnId,
      );
      this.standaloneMcpTurnOwner = undefined;
    }
    this.releaseAskAgentTurnLiveness?.();
    this.releaseAskAgentTurnLiveness = undefined;
  }

  private handleLivenessChanged(
    reasons: readonly HelperLivenessReason[],
  ): void {
    this.lastLeaseActivityAtMs = Date.now();
    this.logAskAgentEvent("helper.liveness.changed", {
      reasons: reasons.join(","),
      activeBrowserStreams: this.lifecycle.activeStreamCount,
    });
  }

  private getActiveLeaseCount(nowMs = Date.now()): number {
    for (const [clientId, expiresAt] of this.activeClientLeases) {
      if (expiresAt <= nowMs) {
        this.activeClientLeases.delete(clientId);
      }
    }
    return this.activeClientLeases.size;
  }

  private shouldShutdownForIdle(nowMs: number): boolean {
    if (this.shuttingDown) return false;
    if (this.getActiveLeaseCount(nowMs) > 0) return false;
    if (this.lifecycle.hasLivenessReasons()) return false;
    return nowMs - this.lastLeaseActivityAtMs >= this.options.idleShutdownMs;
  }

  private async maybeShutdownForIdle(): Promise<void> {
    if (!this.shouldShutdownForIdle(Date.now())) return;
    await this.stop("idle");
    process.exit(0);
  }

  private async resolveEffectiveDataPlaneMode(): Promise<BrowserGatewayDataPlaneMode> {
    return this.resolveEffectiveDataPlaneModeFromInstances(
      await listRegisteredBrowserGatewayInstances(),
    );
  }

  private resolveEffectiveDataPlaneModeFromInstances(
    instances: readonly Pick<BrowserGatewayInstanceRecord, "dataPlaneMode">[],
  ): BrowserGatewayDataPlaneMode {
    const { mode, missingCount, invalidCount } =
      resolveRegisteredBrowserGatewayDataPlaneModes(
        instances.map((instance) => instance.dataPlaneMode),
      );
    const fallbackFingerprint = `${missingCount}:${invalidCount}`;
    if (
      (missingCount > 0 || invalidCount > 0) &&
      fallbackFingerprint !== this.dataPlaneModeFallbackFingerprint
    ) {
      logHelper(
        `data-plane mode fallback effective=off missing=${missingCount} invalid=${invalidCount} reason=version-skew-or-stale-registry`,
      );
    }
    this.dataPlaneModeFallbackFingerprint =
      missingCount > 0 || invalidCount > 0 ? fallbackFingerprint : undefined;
    return mode;
  }

  private async writeDiscovery(): Promise<void> {
    const lanUrls =
      this.options.lanAccess && !this.options.secureLanAccess
        ? listLanIpv4UrlsForPort(this.options.port)
        : [];
    const dataPlaneMode = await this.resolveEffectiveDataPlaneMode();
    const record: BrowserGatewayHelperDiscoveryRecord = {
      pid: process.pid,
      port: this.options.port,
      url: `http://127.0.0.1:${this.options.port}`,
      protocolVersion: BROWSER_GATEWAY_HELPER_PROTOCOL_VERSION,
      startedAt: this.startedAt.toISOString(),
      lastHeartbeatAt: new Date().toISOString(),
      helperVersion: this.options.helperVersion,
      helperGenerationId: this.helperGenerationId,
      dataPlaneMode,
      dataPlaneFeatures: [...BROWSER_GATEWAY_DATA_PLANE_FEATURES],
      browserBootstrapToken: this.browserBootstrapToken,
      clientSharedSecret: this.clientSharedSecret,
      lanAccess: Boolean(this.options.lanAccess),
      mdnsHostName: this.mdnsState.hostName,
      mdnsUrl: this.mdnsState.url,
      lanUrls,
      secureLanAccess: Boolean(this.options.secureLanAccess),
      localCaCertificatePath: this.localCaCertificatePath,
    };
    await writeBrowserGatewayHelperDiscovery(record);
  }

  private async handleAppIconRequest(
    req: http.IncomingMessage,
    requestUrl: URL,
    res: http.ServerResponse,
  ): Promise<void> {
    return this.handleStaticAssetRequest(
      req,
      requestUrl,
      "media/icon.png",
      "image/png",
      res,
    );
  }

  private handleWebManifestRequest(res: http.ServerResponse): void {
    writeJson(
      res,
      200,
      {
        name: "AgentLink Remote",
        short_name: "AgentLink",
        description: "Remote control surface for AgentLink.",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#1e1e1e",
        theme_color: "#4EC9B0",
        icons: [
          {
            src: AGENTLINK_ICON_SVG_PATH,
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
          {
            src: AGENTLINK_ICON_PATH,
            sizes: AGENTLINK_ICON_SIZES,
            type: "image/png",
            purpose: "any",
          },
        ],
      },
      {
        "Content-Type": "application/manifest+json; charset=utf-8",
      },
    );
  }

  private async handleStaticAssetRequest(
    req: http.IncomingMessage,
    requestUrl: URL,
    relativePath: string,
    contentType: string,
    res: http.ServerResponse,
    cacheControl?: string,
  ): Promise<void> {
    const etag = JSON.stringify(
      `${this.options.helperVersion}:${relativePath}`,
    );
    const effectiveCacheControl =
      cacheControl ??
      (requestUrl.searchParams.get("v") === this.options.helperVersion
        ? "public, max-age=31536000, immutable"
        : "no-cache");
    const compressibleType = isCompressibleContentType(contentType);

    if (ifNoneMatchMatches(req.headers["if-none-match"], etag)) {
      const notModifiedHeaders: http.OutgoingHttpHeaders = {
        "Cache-Control": effectiveCacheControl,
        ETag: etag,
        "X-AgentLink-Helper-Version": this.options.helperVersion,
      };
      if (compressibleType) {
        notModifiedHeaders.Vary = "Accept-Encoding";
      }
      res.writeHead(304, notModifiedHeaders);
      res.end();
      return;
    }

    try {
      const assetPath = path.join(this.options.extensionRootPath, relativePath);
      const stat = await fs.stat(assetPath);
      let entry = this.staticAssetCache.get(relativePath);
      if (
        !entry ||
        entry.mtimeMs !== stat.mtimeMs ||
        entry.size !== stat.size
      ) {
        const raw = await fs.readFile(assetPath);
        entry = {
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          raw,
        };
        this.staticAssetCache.set(relativePath, entry);
      }

      const compressible =
        compressibleType && entry.raw.byteLength >= COMPRESSION_MIN_BYTES;
      const encoding = compressible
        ? negotiateContentEncoding(req.headers["accept-encoding"])
        : null;
      let payload = entry.raw;
      const responseHeaders: http.OutgoingHttpHeaders = {
        "Content-Type": contentType,
        "Cache-Control": effectiveCacheControl,
        ETag: etag,
        "X-AgentLink-Helper-Version": this.options.helperVersion,
      };
      if (compressible) {
        responseHeaders.Vary = "Accept-Encoding";
      }
      if (encoding === "br") {
        entry.br ??= compressBuffer(entry.raw, "br", { staticAsset: true });
        payload = entry.br;
        responseHeaders["Content-Encoding"] = "br";
      } else if (encoding === "gzip") {
        entry.gzip ??= compressBuffer(entry.raw, "gzip", { staticAsset: true });
        payload = entry.gzip;
        responseHeaders["Content-Encoding"] = "gzip";
      }
      responseHeaders["Content-Length"] = payload.byteLength;
      res.writeHead(200, responseHeaders);
      res.end(req.method === "HEAD" ? undefined : payload);
    } catch {
      writeJson(res, 404, { error: "not_found" });
    }
  }

  private renderIndexHtml(
    currentInstanceId: string,
    workspaceName: string,
    initialTheme: BrowserGatewayThemeSnapshot,
    dataPlaneMode: BrowserGatewayDataPlaneMode,
    askAgentOnly = false,
  ): string {
    return renderBrowserGatewayIndexHtml({
      assetVersion: this.options.helperVersion,
      config: {
        currentInstanceId,
        workspaceName,
        routeByInstance: true,
        askAgentOnly,
        initialTheme,
        dataPlaneMode,
      },
    });
  }

  private renderPairingHtml(errorMessage: string | null): string {
    return renderBrowserGatewayPairingHtml({ errorMessage });
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const server = http.createServer();
  const helper = new BrowserGatewayHelper(options, server);
  server.on("request", helper.handleRequest);

  process.on("SIGINT", () => {
    void helper.stop("sigint").finally(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void helper.stop("sigterm").finally(() => process.exit(0));
  });

  try {
    await helper.start();
  } catch (error) {
    process.stderr.write(
      `[browser-gateway-helper] failed to start: ${String(error)}\n`,
    );
    process.exit(1);
  }
}

function isDirectHelperEntry(): boolean {
  const entry = process.argv[1] ?? "";
  return (
    entry.endsWith("/browser-gateway-helper.js") ||
    entry.endsWith("\\browser-gateway-helper.js") ||
    entry.endsWith("/browserGatewayHelper.ts") ||
    entry.endsWith("\\browserGatewayHelper.ts")
  );
}

if (isDirectHelperEntry()) {
  void main();
}
