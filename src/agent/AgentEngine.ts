import { createHash, randomUUID } from "crypto";
import {
  decideResponsesRecovery,
  isResponsesInterruption,
  isResponsesFatalRecoveryError,
  isNonReplayableResponsesError,
  CodexTurnState,
} from "@agentlink/core/codex";
import { isContextTooLongError } from "@agentlink/core";
import { buildModeSwitchSkippedPayload } from "@agentlink/core/interaction-tools";
import * as fs from "fs/promises";
import * as path from "path";
import type { AgentSession } from "./AgentSession.js";
import { normalizeSkillToolNames } from "./skillToolAliases.js";
import { workHistoryRegistry } from "./WorkHistoryRegistry.js";
import {
  skillAdmissionMessageText,
  formatExplicitSkillContextBlock,
  isSkillSelectionError,
  toExplicitSkillActivationView,
  verifyPreparedSkillSelections,
  type ExplicitSkillAdmission,
  type PreparedSkillAdmissionEntry,
} from "./explicitSkillSelection.js";
import type { SkillSelectionFailure } from "@agentlink/protocol/chat-catalog";
import { isReviewTaskClass } from "./background/reviewTaskClass.js";
import { ToolResultArtifactManager } from "./toolResultArtifacts.js";
import { formatCodexRetryWarning } from "./codexRetryWarning.js";
import type {
  AgentEvent,
  AgentMessage,
  PreservedRuntimeContext,
} from "./types.js";
import {
  buildAgentErrorMessage,
  getAgentErrorActions,
  getAgentErrorCode,
  getAgentRetryDecision,
  isProviderUsageLimit,
  hasAgentRetryableErrorFlag,
  isAgentAuthError,
  isMalformedToolCallError,
  type AgentRetryCategory,
} from "../shared/agentErrors.js";
import type {
  AgentToolRuntime,
  AgentToolExecutionContext,
  ResolvedAgentToolCall,
  SkillAuthoritySnapshot,
} from "../core/tools/types.js";
import { ToolCallBudget } from "../core/tools/toolCallBudget.js";
import { getReadFileOperationName } from "../core/tools/readFileViews.js";
import { createNativeToolDisclosureSnapshot } from "../core/tools/nativeToolDisclosure.js";
import { nativeWebToolKindsForPolicy } from "../core/capabilities/web.js";
import { measureComposeRequestOccupancy } from "./composeEfficiency.js";
import { getTargetWindowScale } from "./condenseTargetWindow.js";
import {
  appendPreCondenseNudge,
  buildPreCondenseNudgeText,
  hasPreCondenseNudge,
  shouldIssuePreCondenseNudge,
} from "./preCondenseNudge.js";
import {
  buildContextLedger,
  DEFAULT_CONTEXT_SAFETY_BUFFER_RATIO,
  getContextLedgerLayer,
  ORDINARY_TURN_RETRIEVED_MEMORY_TOKEN_BUDGET,
  type ContextLedgerSnapshot,
} from "@agentlink/protocol/context-ledger";
import { BUILT_IN_MODES, buildUnionAgentMode } from "./modes.js";
import { parseMcpToolName } from "@agentlink/protocol/mcp-tool-identity";
import { isProjectlessSessionScope } from "@agentlink/protocol/workspace-project";

import { buildToolContextBreakdown } from "./contextBreakdown.js";
import { partitionMcpToolsForDisclosure } from "./mcpToolDisclosure.js";
import type { CoreResolvedWebAccessPolicy } from "@agentlink/protocol/web-access-policy";
import {
  appendNativeWebToolPreference,
  CORE_NATIVE_WEB_MAX_PAUSE_TURNS,
  CORE_NATIVE_WEB_TOOL_DEFINITIONS,
} from "../core/nativeWebTools.js";
import type { FinalMessageMarker } from "@agentlink/protocol/final-status";
import {
  handleToolError,
  type McpApprovalPromotionMeta,
  type ToolResult,
} from "@agentlink/protocol/tool-result";
import type {
  CondenseTiming,
  CondenseTrigger,
} from "../telemetry/ContextUsageTelemetry.js";
import type { PostCondenseProjection } from "@agentlink/protocol/context-diagnostics";
import {
  TODO_TOOL_NAME,
  todoTool,
  handleTodoWrite,
  completeTodos,
  getLatestTodoState,
  hasPendingTodos,
  type TodoItem,
  type TodoToolInput,
} from "./todoTool.js";
import {
  summarizeConversation,
  injectSyntheticToolResults,
  rebindSummaryRuntimeContext,
  type SummarizeResult,
} from "./condense.js";
import {
  getCondensePreparation,
  getPrepareThresholdTokens,
} from "./condensePreparation.js";
import type {
  ModelProvider,
  ContentBlock,
  ToolUseBlock,
  ToolDefinition,
  MessageParam,
  ImageBlock,
  ModelCapabilities,
  ProviderStreamEvent,
  ReasoningEffort,
} from "./providers/types.js";
import { toSupportedImageMediaType } from "./providers/types.js";
import {
  toCoreModelDocumentMediaType,
  type CoreModelMessage,
  type CoreModelStopReason,
  type CoreModelToolResultBlock,
} from "../core/modelRuntime.js";
import {
  DEFAULT_PROVIDER_FIRST_EVENT_TIMEOUT_MS,
  DEFAULT_PROVIDER_INACTIVITY_TIMEOUT_MS,
  DEFAULT_PROVIDER_NO_PROGRESS_TIMEOUT_MS,
  DEFAULT_PROVIDER_SILENT_WORK_TIMEOUT_MS,
  ProviderStreamActivityMonitor,
  ProviderStreamTimeoutError,
} from "../core/providerStreamWatchdog.js";
import { sleep } from "../util/sleep.js";
import { buildSessionTranscriptSnapshot } from "@agentlink/core/session-transcript-recall";
import { truncateMiddle } from "../util/truncateMiddle.js";
import { estimateTokensFromChars } from "../util/tokenEstimation.js";
import type { AutomaticMemoryContext } from "@agentlink/protocol/autonomous-memory";
import { getAgentLinkHttpDiagnostics } from "../util/httpDispatcher.js";
import { collectStoredSessionImages } from "./sessionImages.js";
import { resolveProjectAttachments } from "./attachmentResolver.js";
import type { ProviderRegistry } from "./providers/index.js";
import type { ModelRequestPermit } from "../core/modelRequestScheduler.js";
/** Shared with every AgentLink agent through `@agentlink/core/session-transcript-recall`. */
export { buildSessionTranscriptSnapshot };

const MAX_REQUEST_RETRIES = 4;
// Provider-side transient failures (5xx/429/529) get a much larger budget:
// they resolve on their own, and exhausting retries fails background tasks
// outright, so waiting out ~60s of provider outage is the cheaper outcome.
const MAX_TRANSIENT_REQUEST_RETRIES = 8;
const MAX_STREAM_RETRIES = 5;
/**
 * A no-progress timeout with a live transport usually reproduces on replay
 * (the retry regenerates the same output from scratch), so each extra attempt
 * costs another full watchdog window. Allow one retry for a genuinely wedged
 * stream, then surface the error instead of spending up to an hour retrying.
 */
const MAX_NO_PROGRESS_RETRIES = 1;
/** Each retry regenerates the whole response, so only cover a one-off slip. */
const MAX_MALFORMED_TOOL_CALL_RETRIES = 1;
const MAX_RETRY_DELAY_MS = 8_000;
const MAX_TRANSIENT_RETRY_DELAY_MS = 16_000;
const TRANSIENT_RETRY_CATEGORIES: ReadonlySet<AgentRetryCategory> = new Set([
  "rate_limit",
  "overloaded",
  "server",
]);
const MAX_EMPTY_RESPONSE_RETRIES = 2;
const MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS = 3;

const buildErrorMessage = buildAgentErrorMessage;

function calculateProviderRetryDelayMs(
  category: AgentRetryCategory,
  attempt: number,
  retryAfterMs?: number,
): number {
  if (retryAfterMs !== undefined) return Math.ceil(retryAfterMs);
  const transient = TRANSIENT_RETRY_CATEGORIES.has(category);
  const baseMs = transient ? 500 : 200;
  const capMs = transient ? MAX_TRANSIENT_RETRY_DELAY_MS : MAX_RETRY_DELAY_MS;
  const exponential = Math.min(baseMs * 2 ** (attempt - 1), capMs);
  const jitter = 0.9 + Math.random() * 0.2;
  return Math.max(1, Math.floor(exponential * jitter));
}

function extractAgentDisplayArgs(
  toolName: string,
  input: Record<string, unknown>,
): string {
  switch (toolName) {
    case "execute_command":
      return String(input.command ?? "").slice(0, 80);
    case "get_terminal_output":
      return String(input.terminal_id ?? "");
    case "get_background_result":
      return String(input.sessionId ?? "");
    case "close_terminals":
      return Array.isArray(input.names)
        ? (input.names as string[]).join(", ")
        : "all";
    case "read_file":
    case "list_files":
    case "get_diagnostics":
    case "open_file":
    case "write_file":
    case "apply_diff":
      return String(input.path ?? "");
    case "search_files":
      return String(input.regex ?? "").slice(0, 60);
    case "show_notification":
      return String(input.message ?? "").slice(0, 60);
    case "rename_symbol":
      return String(input.new_name ?? "");
    case "find_and_replace":
      return `${String(input.find ?? "").slice(0, 30)} → ${String(input.replace ?? "").slice(0, 30)}`;
    default:
      return "";
  }
}

function buildProviderCacheKey(
  session: AgentSession,
  model = session.model,
): string {
  const projectHash = createHash("sha1")
    .update(session.projectScope.projectId)
    .digest("hex")
    .slice(0, 12);
  return `codex:${projectHash}:${session.id}:${model}`;
}

/** Custom error for auth failures, so the outer catch can mark them specially. */
class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthenticationError";
  }
}

const isAuthError = isAgentAuthError;

/**
 * Safety buffer percentage subtracted from the context window when computing
 * the hard-fit budget. This mirrors Roo Code's buffer concept and absorbs
 * mismatch between our local estimate and the provider's real token accounting.
 */
const CONTEXT_WINDOW_SAFETY_BUFFER = DEFAULT_CONTEXT_SAFETY_BUFFER_RATIO;

function normalizeReasoningEffort(
  effort: ReasoningEffort,
  capabilities: ModelCapabilities,
): ReasoningEffort {
  if (!capabilities.supportsThinking) return "none";
  const supported = capabilities.reasoningEfforts;
  if (!supported?.length || supported.includes(effort)) return effort;
  const defaultEffort = capabilities.defaultReasoningEffort ?? "high";
  if (supported.includes(defaultEffort)) return defaultEffort;
  return supported[0] ?? "none";
}

function estimateContentCharsForTokens(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (value === null || value === undefined) return 0;
  if (typeof value !== "object") return String(value).length;

  if (Array.isArray(value)) {
    return value.reduce(
      (n, item) => n + estimateContentCharsForTokens(item),
      0,
    );
  }

  const record = value as Record<string, unknown>;
  if (record.type === "image" || record.type === "document") {
    return 1_024;
  }

  return Object.entries(record).reduce(
    (n, [key, nested]) =>
      n + key.length + estimateContentCharsForTokens(nested),
    0,
  );
}

/** Estimate the character size of a set of tool result contents. */
function estimateToolResultContentChars(
  contents: Array<string | ContentBlock[]>,
): number {
  return contents.reduce(
    (n, content) => n + estimateContentCharsForTokens(content),
    0,
  );
}

export function measureToolResultContentForAttribution(
  content: string | ContentBlock[],
): { retainedContent: string; estimatedTokens: number } {
  return {
    retainedContent:
      typeof content === "string" ? content : JSON.stringify(content),
    estimatedTokens: estimateTokensFromChars(
      estimateToolResultContentChars([content]),
    ),
  };
}

/**
 * Compute the effective output-token reservation for a model.
 *
 * Reserve the actual request budget (clamped to the model cap). This keeps the
 * hard-fit guardrail aligned with what the provider request is expected to
 * enforce server-side.
 */
function getOutputReservation(
  session: AgentSession,
  provider: ModelProvider,
  model = session.model,
): number {
  const caps = provider.getCapabilities(model);
  return Math.min(
    Math.max(session.maxTokens, session.thinkingBudget + 4096),
    caps.maxOutputTokens,
  );
}

function estimateProviderMessageTokens(messages: MessageParam[]): number {
  return estimateTokensFromChars(
    messages.reduce(
      (chars, message) =>
        chars + estimateContentCharsForTokens(message.content),
      0,
    ),
  );
}

function appendProviderText(message: MessageParam, text: string): void {
  if (typeof message.content === "string") {
    message.content = message.content ? `${message.content}\n\n${text}` : text;
  } else {
    message.content = [...message.content, { type: "text", text }];
  }
}

/**
 * Inject host-validated skill instructions after the selecting user text.
 * Context whose owning message was condensed away this turn is carried onto
 * the latest user text while its skill is still active, so a same-turn
 * condense cannot leave restrictions active without their instructions.
 */
function injectExplicitSkillContext(
  apiMessages: MessageParam[],
  effectiveMessages: AgentMessage[],
  allMessages: readonly AgentMessage[],
  isSkillActive: (skillId: string, revision: string) => boolean,
): void {
  const presentActivationIds = new Set<string>();
  effectiveMessages.forEach((message, index) => {
    const target = apiMessages[index];
    if (message.role !== "user" || !message.skillContext || !target) return;
    for (const context of message.skillContext) {
      presentActivationIds.add(context.activationId);
      appendProviderText(target, formatExplicitSkillContextBlock(context));
    }
  });
  // Carry only the latest selection of each active owner. Older turns may
  // contain the same skill and revision, but must not multiply its context.
  const latestContexts = new Map<
    string,
    NonNullable<AgentMessage["skillContext"]>[number]
  >();
  for (const message of allMessages) {
    for (const context of message.skillContext ?? [])
      latestContexts.set(context.skillId, context);
  }
  const carried = [...latestContexts.values()].filter(
    (context) =>
      !presentActivationIds.has(context.activationId) &&
      isSkillActive(context.skillId, context.revision),
  );
  if (carried.length === 0) return;
  for (let index = apiMessages.length - 1; index >= 0; index--) {
    const message = apiMessages[index]!;
    if (message.role !== "user" || isToolResultCarrier(message)) continue;
    for (const context of carried) {
      appendProviderText(message, formatExplicitSkillContextBlock(context));
    }
    return;
  }
}

function buildProviderMessages(
  effectiveMessages: AgentMessage[],
  modeInsertions: Array<{ beforeIndex: number; blockText: string }>,
  log?: (message: string) => void,
): MessageParam[] {
  const apiMessages: MessageParam[] = effectiveMessages.map(
    (msg, effectiveIdx) => {
      const { role, content, media, providerReplay } = msg;
      if (media) {
        log?.(
          `[media] found attached media at effectiveIdx=${effectiveIdx} role=${role} contentType=${typeof content === "string" ? "string" : Array.isArray(content) ? `array(${content.length})` : "other"} images=${media.images.length} documents=${media.documents.length}`,
        );
      }
      if (media && role === "user") {
        const imageBlocks: ImageBlock[] = media.images
          .map((img) => {
            let mediaType = toSupportedImageMediaType(img.mimeType);
            if (!mediaType && img.name) {
              const ext = img.name.split(".").pop()?.toLowerCase();
              const extMap: Record<string, string> = {
                png: "image/png",
                jpg: "image/jpeg",
                jpeg: "image/jpeg",
                gif: "image/gif",
                webp: "image/webp",
              };
              if (ext && extMap[ext]) {
                mediaType = toSupportedImageMediaType(extMap[ext]);
                log?.(
                  `[media] inferred mimeType="${extMap[ext]}" from filename "${img.name}" (original mimeType="${img.mimeType}")`,
                );
              }
            }
            if (!mediaType) {
              log?.(
                `[media] skipping unsupported image type: "${img.mimeType}" name="${img.name}"`,
              );
              return null;
            }
            return {
              type: "image" as const,
              source: {
                type: "base64" as const,
                media_type: mediaType,
                data: img.base64,
              },
            };
          })
          .filter((block): block is ImageBlock => block !== null);
        const textContent =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content
                  .filter(
                    (block): block is { type: "text"; text: string } =>
                      block.type === "text",
                  )
                  .map((block) => block.text)
                  .join("\n")
              : "";
        const existingBlocks: ContentBlock[] = Array.isArray(content)
          ? (content.filter((block) => block.type !== "text") as ContentBlock[])
          : [];
        const blocks: ContentBlock[] = [
          ...(textContent
            ? [{ type: "text" as const, text: textContent }]
            : []),
          ...imageBlocks,
          ...media.documents.flatMap((doc) => {
            const mediaType = toCoreModelDocumentMediaType(doc.mimeType);
            if (!mediaType) {
              log?.(
                `[media] skipping unsupported document type: "${doc.mimeType}" name="${doc.name}"`,
              );
              return [];
            }
            return [
              {
                type: "document" as const,
                source: {
                  type: "base64" as const,
                  media_type: mediaType,
                  data: doc.base64,
                },
                title: doc.name,
              },
            ];
          }),
          ...existingBlocks,
        ];
        log?.(
          `[media] injected media into user message: blockTypes=[${blocks.map((block) => block.type).join(",")}] imageBlocks=${imageBlocks.length} existingBlocks=${existingBlocks.length}`,
        );
        return { role, content: blocks };
      }
      return {
        role,
        content,
        ...(role === "assistant" && providerReplay ? { providerReplay } : {}),
      };
    },
  );
  for (const insertion of modeInsertions) {
    const message = apiMessages[insertion.beforeIndex];
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") {
      message.content = `${insertion.blockText}\n\n${message.content}`;
    } else {
      const textIndex = message.content.findIndex(
        (block) => block.type === "text",
      );
      message.content =
        textIndex >= 0
          ? message.content.map((block, index) =>
              index === textIndex && block.type === "text"
                ? { ...block, text: `${insertion.blockText}\n\n${block.text}` }
                : block,
            )
          : [{ type: "text", text: insertion.blockText }, ...message.content];
    }
  }
  return apiMessages;
}

function isToolResultCarrier(message: AgentMessage): boolean {
  return (
    message.role === "user" &&
    Array.isArray(message.content) &&
    message.content.some((block) => block.type === "tool_result")
  );
}

function insertAutomaticMemoryContext(
  apiMessages: MessageParam[],
  effectiveMessages: AgentMessage[],
  automaticMemoryContext: Readonly<AutomaticMemoryContext>,
  logicalTurnUserMessage?: AgentMessage,
): void {
  let sourceIndex = logicalTurnUserMessage
    ? effectiveMessages.indexOf(logicalTurnUserMessage)
    : -1;
  if (sourceIndex < 0) {
    for (let index = effectiveMessages.length - 1; index >= 0; index -= 1) {
      const message = effectiveMessages[index]!;
      if (message.role === "user" && !isToolResultCarrier(message)) {
        sourceIndex = index;
        break;
      }
    }
  }
  if (sourceIndex < 0) sourceIndex = 0;
  apiMessages.splice(sourceIndex, 0, {
    role: "user",
    content: automaticMemoryContext.rendering,
  });
}

function buildRequestContextLedger(
  session: AgentSession,
  capabilities: ModelCapabilities,
  messageTokens: number,
  modeInstructionTokens: number,
  toolTokens: number,
  retrievedMemoryTokens: number,
): Readonly<ContextLedgerSnapshot> {
  return buildContextLedger({
    capabilities,
    outputReservationTokens: Math.min(
      Math.max(session.maxTokens, session.thinkingBudget + 4096),
      capabilities.maxOutputTokens,
    ),
    safetyBufferRatio: CONTEXT_WINDOW_SAFETY_BUFFER,
    layers: [
      {
        layer: "system_prompt",
        requestedTokens: session.contextBreakdown.prompt.estimatedTokens,
      },
      { layer: "workspace_instructions", requestedTokens: 0 },
      { layer: "mode_instructions", requestedTokens: modeInstructionTokens },
      { layer: "pinned_memory", requestedTokens: 0 },
      { layer: "tool_definitions", requestedTokens: toolTokens },
      {
        layer: "conversation_history",
        requestedTokens: Math.max(0, messageTokens - modeInstructionTokens),
      },
      { layer: "working_set", requestedTokens: 0 },
      {
        layer: "retrieved_context",
        requestedTokens: retrievedMemoryTokens,
        budgetTokens: ORDINARY_TURN_RETRIEVED_MEMORY_TOKEN_BUDGET,
        required: false,
        allOrNothing: true,
      },
    ],
  });
}

function buildCurrentRequestContextLedger(
  session: AgentSession,
  provider: ModelProvider,
  model: string,
  tools?: ToolDefinition[],
  automaticMemoryContext?: Readonly<AutomaticMemoryContext>,
): {
  ledger: Readonly<ContextLedgerSnapshot>;
  toolBreakdown: ReturnType<typeof buildToolContextBreakdown>;
} {
  const effectiveMessages = session.getMessages();
  const modeInsertions =
    session.buildModeInstructionInsertions?.(effectiveMessages) ?? [];
  const modeInstructionTokens = estimateProviderMessageTokens(
    modeInsertions.map((insertion) => ({
      role: "user",
      content: insertion.blockText,
    })),
  );
  const providerMessages = buildProviderMessages(
    effectiveMessages,
    modeInsertions,
  );
  injectExplicitSkillContext(
    providerMessages,
    effectiveMessages,
    session.getAllMessages(),
    (id, revision) =>
      session.isSkillActive(id) &&
      session
        .getAdvertisedSkills()
        .some((skill) => skill.id === id && skill.revision === revision),
  );
  const providerMessageTokens = estimateProviderMessageTokens(providerMessages);
  const toolBreakdown = tools
    ? buildToolContextBreakdown(tools)
    : (session.contextBreakdown.tools ?? buildToolContextBreakdown(undefined));
  return {
    ledger: buildRequestContextLedger(
      session,
      provider.getCapabilities(model),
      providerMessageTokens,
      modeInstructionTokens,
      toolBreakdown.estimatedTokens,
      automaticMemoryContext?.estimatedTokens ?? 0,
    ),
    toolBreakdown,
  };
}

function buildPostCondenseProjection(
  session: AgentSession,
  provider: ModelProvider,
  model: string,
  tools?: ToolDefinition[],
  automaticMemoryContext?: Readonly<AutomaticMemoryContext>,
): PostCondenseProjection {
  const { ledger, toolBreakdown } = buildCurrentRequestContextLedger(
    session,
    provider,
    model,
    tools,
    automaticMemoryContext,
  );
  const allocated = (layer: Parameters<typeof getContextLedgerLayer>[1]) =>
    getContextLedgerLayer(ledger, layer)?.allocatedTokens ?? 0;

  return {
    estimatedInputTokens: ledger.allocatedInputTokens,
    promptTokens: allocated("system_prompt"),
    historyTokens: allocated("conversation_history"),
    modeInstructionTokens: allocated("mode_instructions"),
    toolTokens: allocated("tool_definitions"),
    nativeToolTokens: toolBreakdown.native.estimatedTokens,
    mcpToolTokens: toolBreakdown.mcp.estimatedTokens,
    pinnedMemoryTokens: allocated("pinned_memory"),
    retrievedMemoryTokens: allocated("retrieved_context"),
    outputReservationTokens: ledger.outputReservationTokens,
    safetyBufferTokens: ledger.safetyBufferTokens,
    contextLedger: ledger,
  };
}

function hasVisibleOrActionableOutput(blocks: ContentBlock[]): boolean {
  return blocks.some((block) => {
    if (block.type === "text") return block.text.trim().length > 0;
    if (block.type === "thinking") return block.thinking.trim().length > 0;
    if (block.type === "tool_use") return true;
    return true;
  });
}

function getCondenseBudgetSnapshot(
  session: AgentSession,
  provider: ModelProvider,
  model = session.model,
  projectedLedger?: Readonly<ContextLedgerSnapshot>,
): {
  usedTokens: number;
  contextWindow: number;
  maxInputTokens: number;
  outputReservation: number;
  safetyBufferTokens: number;
  softThresholdBudget: number;
  hardBudget: number;
  effectiveThreshold: number;
  triggerReason: "soft_threshold" | "hard_budget" | null;
} {
  const caps = provider.getCapabilities(model);
  const outputReservation = getOutputReservation(session, provider, model);
  const derivedInputLimit = Math.max(
    0,
    caps.contextWindow - caps.maxOutputTokens,
  );
  const maxInputTokens = caps.maxInputTokens ?? derivedInputLimit;
  const safetyBufferTokens = Math.floor(
    maxInputTokens * CONTEXT_WINDOW_SAFETY_BUFFER,
  );
  // Providers reject oversized prompts based on request input, not previous output.
  // For fixed-envelope models, usable input is contextWindow - maxOutputTokens.
  const usedTokens = Math.max(
    session.estimatedInputUsed,
    projectedLedger?.allocatedInputTokens ?? 0,
  );
  const cacheHitRatio =
    session.lastInputTokens > 0
      ? session.lastCacheReadTokens / session.lastInputTokens
      : 0;
  // The warm-cache bonus is relative to the model's target window (256k by
  // default), not the real one, so a 1M model gets the same absolute headroom.
  const effectiveThreshold = Math.min(
    session.autoCondenseThreshold +
      cacheHitRatio * 0.1 * getTargetWindowScale(caps, model),
    0.95,
  );
  const softThresholdBudget = Math.floor(maxInputTokens * effectiveThreshold);
  const hardBudget = Math.max(0, maxInputTokens - safetyBufferTokens);
  const triggerReason =
    usedTokens >= hardBudget
      ? "hard_budget"
      : usedTokens >= softThresholdBudget
        ? "soft_threshold"
        : null;

  return {
    usedTokens,
    contextWindow: caps.contextWindow,
    maxInputTokens,
    outputReservation,
    safetyBufferTokens,
    softThresholdBudget,
    hardBudget,
    effectiveThreshold,
    triggerReason,
  };
}

function isOverCondenseThresholdInternal(
  session: AgentSession,
  provider: ModelProvider,
  model = session.model,
  projectedLedger?: Readonly<ContextLedgerSnapshot>,
): boolean {
  if (!session.autoCondense || session.lastInputTokens === 0) return false;
  return (
    getCondenseBudgetSnapshot(session, provider, model, projectedLedger)
      .triggerReason !== null
  );
}

function hasUnansweredUserTurn(session: AgentSession): boolean {
  const msgs = session.getAllMessages();
  const last = msgs[msgs.length - 1];
  const hasAnyAssistant = msgs.some((m) => m.role === "assistant");
  return (
    hasAnyAssistant &&
    !!last &&
    last.role === "user" &&
    typeof last.content === "string" &&
    !last.isSummary
  );
}

/** Internal result from a single tool call execution. */
interface ResolvedToolUseBlock extends ToolUseBlock {
  providerName: string;
  providerInput: Record<string, unknown>;
}

interface ToolCallResult {
  tool_use_id: string;
  toolName: string;
  /** Internal operation used for result budgets when a view selects it. */
  budgetToolName?: string;
  result: ToolResult;
  historyContent?: CoreModelToolResultBlock["content"];
  durationMs: number;
  humanQuestionAnswer?: import("@agentlink/protocol/structured-question").HumanQuestionAnswer;
  mcpApprovalPromotion?: McpApprovalPromotionMeta;
  authorizationAudit?: import("@agentlink/protocol/tool-result").AuthorizationAudit;
  composeTrace?: import("@agentlink/protocol/compose").ComposeTrace;
  mcpInteractions?: import("@agentlink/protocol/mcp-elicitation").McpElicitationInteraction[];
}

function parseToolResultPayload(
  result: ToolResult,
): Record<string, unknown> | null {
  const text = result.content.find(
    (c): c is { type: "text"; text: string } => c.type === "text",
  )?.text;
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function getSuccessfulModeSwitch(
  result: ToolCallResult,
): { mode?: string } | null {
  if (result.toolName === "switch_mode") {
    const payload = parseToolResultPayload(result.result);
    if (!payload || payload.ok !== true) return null;
    return {
      mode: typeof payload.mode === "string" ? payload.mode : undefined,
    };
  }
  // ask_user can also perform a silent mode switch when the user picks an
  // answer mapped to a mode (per-question `modeSwitch` map). Treat that the
  // same as a successful switch_mode so the turn ends at the same boundary.
  if (result.toolName === "ask_user") {
    const payload = parseToolResultPayload(result.result);
    if (!payload) return null;
    const mode = payload.modeSwitched;
    if (typeof mode !== "string" || mode === "") return null;
    return { mode };
  }
  return null;
}

function buildModeSwitchSkippedResult(
  call: ToolUseBlock,
  switchedMode?: string,
): ToolCallResult {
  const payload = buildModeSwitchSkippedPayload(switchedMode);
  return {
    tool_use_id: call.id,
    toolName: call.name,
    result: {
      content: [{ type: "text", text: JSON.stringify(payload) }],
    },
    durationMs: 0,
  };
}

function buildFinalStatusSkippedResult(call: ToolUseBlock): ToolCallResult {
  return {
    tool_use_id: call.id,
    toolName: call.name,
    result: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "skipped",
            skipped_by: "set_task_status",
            reason: "Skipped because final task status was set for this turn.",
          }),
        },
      ],
    },
    durationMs: 0,
  };
}

// Per-tool character limits for tool results kept in conversation history.
// Tools that self-paginate (read_file) get more headroom; repetitive/noisy
// tools get tighter caps. At ~4 chars/token:
const TOOL_RESULT_CHAR_LIMITS: Record<string, number> = {
  read_file: 80_000, // ~20k tokens — self-paginating; every line is high-value
  execute_command: 40_000, // ~10k tokens — VS Code terminal already caps at 200 lines
  search_files: 20_000, // ~5k tokens — results can be repetitive; agent can refine
  list_files: 12_000, // ~3k tokens — just file paths
};
const DEFAULT_TOOL_RESULT_CHARS = 32_000; // ~8k tokens
const TOOL_RESULT_RETENTION_MIN_CHARS = 8_000; // ~2k tokens

// Legacy fire-and-forget truncated outputs are saved here. Awaited retained
// history and compose artifacts use ToolResultArtifactManager's private
// os.tmpdir() run root. Both roots are allowlisted for read_file recovery.
const AGENTLINK_TMP_DIR = "/tmp/agentlink-results";
interface RetainedToolResultArtifact {
  hash: string;
  path: string;
  originalToolCallId: string;
  originalToolName: string;
  chars: number;
}

type ToolResultRetentionIndex = Map<
  string,
  Promise<RetainedToolResultArtifact | null>
>;

/**
 * Head+tail truncation with line-boundary snapping. Keeps the first and last
 * portions so both the start and end of output are visible (critical for
 * terminal output where errors appear at the end). Reports omitted tokens so
 * the agent can gauge how much was dropped. Saves full content to a tmp file
 * if toolUseId is provided so the agent can read_file the complete result.
 */
export function truncateToolText(
  text: string,
  maxChars: number,
  toolUseId?: string,
): string {
  if (text.length <= maxChars) return text;

  let omissionSuffix: string | undefined;
  if (toolUseId) {
    const tmpPath = path.join(AGENTLINK_TMP_DIR, `${toolUseId}.txt`);
    // Fire-and-forget — save full content without blocking the response
    fs.mkdir(AGENTLINK_TMP_DIR, { recursive: true })
      .then(() => fs.writeFile(tmpPath, text, "utf-8"))
      .catch(() => {});
    omissionSuffix = `\nFull output saved to: ${tmpPath} — use read_file to access the complete result.`;
  }

  return truncateMiddle(text, maxChars, {
    lineBoundarySnapRatio: 0.15,
    omissionSuffix,
  });
}

function getRetainableToolResultText(result: ToolResult): string | null {
  if (
    result.content.some(
      (content) => content.type === "image" || content.type === "document",
    )
  ) {
    return null;
  }
  const text = result.content
    .filter((content) => content.type === "text")
    .map((content) => content.text)
    .join("\n");
  return text.length >= TOOL_RESULT_RETENTION_MIN_CHARS ? text : null;
}

function buildRetainedToolResultReference(
  artifact: RetainedToolResultArtifact,
): string {
  return [
    `[Unchanged large tool result; exact content retained from ${artifact.originalToolName} call ${artifact.originalToolCallId}.]`,
    `SHA-256: ${artifact.hash}`,
    `Original size: ${artifact.chars} characters`,
    `Full output: ${artifact.path} — use read_file to access the exact result.`,
  ].join("\n");
}

async function retainToolResultHistoryContent(
  result: ToolResult,
  canonicalContent: CoreModelToolResultBlock["content"],
  toolCallId: string,
  toolName: string,
  artifactManager: ToolResultArtifactManager,
  index: ToolResultRetentionIndex,
): Promise<CoreModelToolResultBlock["content"]> {
  if (typeof canonicalContent !== "string") return canonicalContent;
  const exactText = getRetainableToolResultText(result);
  if (exactText === null) return canonicalContent;

  const hash = createHash("sha256").update(exactText).digest("hex");
  const existing = index.get(hash);
  if (existing) {
    const artifact = await existing;
    return artifact
      ? buildRetainedToolResultReference(artifact)
      : canonicalContent;
  }

  const write = (async (): Promise<RetainedToolResultArtifact | null> => {
    const artifact = await artifactManager.writeText(exactText, "txt");
    return artifact
      ? {
          hash,
          path: artifact.path,
          originalToolCallId: toolCallId,
          originalToolName: toolName,
          chars: exactText.length,
        }
      : null;
  })();
  index.set(hash, write);
  const artifact = await write;
  if (!artifact && index.get(hash) === write) index.delete(hash);
  return canonicalContent;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries.map(([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`).join(",")}}`;
}

function intersectToolAllowlist(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!left) return right ? [...new Set(right)].sort() : undefined;
  if (!right) return [...new Set(left)].sort();
  const rightSet = new Set(right);
  return [...new Set(left)].filter((tool) => rightSet.has(tool)).sort();
}

function buildSkillAuthoritySnapshot(
  inherited: Readonly<SkillAuthoritySnapshot> | undefined,
  activeState: ReturnType<AgentSession["getActiveSkillState"]>,
  activeAllowedTools: readonly string[] | undefined,
): Readonly<SkillAuthoritySnapshot> | undefined {
  if (!inherited && !activeState && !activeAllowedTools) return undefined;
  const sources = [
    ...(inherited?.sources ?? []),
    ...(activeState
      ? [
          {
            catalogRevision: activeState.catalogRevision,
            activations: activeState.activations.map((activation) => ({
              ...activation,
            })),
            policyRevision: activeState.policy.revision,
          },
        ]
      : []),
  ];
  // Inherited allowlists may come from persisted fleet metadata, but they are
  // authority only as a narrowing ceiling: intersection can never grant a tool
  // that the active skill, mode, or permission profile would otherwise deny.
  const allowedTools = intersectToolAllowlist(
    normalizeSkillToolNames(inherited?.allowedTools),
    normalizeSkillToolNames(activeAllowedTools),
  );
  return Object.freeze({
    schemaVersion: 1 as const,
    sources: Object.freeze(
      sources.map((source) =>
        Object.freeze({
          ...source,
          activations: Object.freeze(
            source.activations.map((activation) =>
              Object.freeze({ ...activation }),
            ),
          ),
        }),
      ),
    ),
    ...(allowedTools ? { allowedTools: Object.freeze([...allowedTools]) } : {}),
  });
}

function buildToolFingerprint(tools: ToolDefinition[] | undefined): string {
  if (!tools) return "none";
  if (tools.length === 0) return "empty";
  return tools
    .map(
      (tool, index) =>
        `${index}:${tool.name}:${tool.description ?? ""}:${stableStringify(tool.input_schema)}`,
    )
    .join("|");
}

/** Convert our ToolResult content to provider-agnostic tool_result content. */
export function toolResultToContent(
  result: ToolResult,
  toolUseId: string | undefined,
  toolName: string,
): string | ContentBlock[] {
  const maxChars =
    TOOL_RESULT_CHAR_LIMITS[toolName] ?? DEFAULT_TOOL_RESULT_CHARS;
  const hasMedia = result.content.some(
    (content) => content.type === "image" || content.type === "document",
  );
  if (!hasMedia) {
    // Simple case: all text — join into a single string, then cap size.
    const joined = result.content
      .filter((c) => c.type === "text")
      .map((c) => (c as { type: "text"; text: string }).text)
      .join("\n");
    return truncateToolText(joined, maxChars, toolUseId);
  }
  // Mixed content: pass blocks so media is preserved; cap text blocks.
  return result.content
    .map((content): ContentBlock | null => {
      if (content.type === "text") {
        return {
          type: "text" as const,
          text: truncateToolText(content.text, maxChars, toolUseId),
        };
      }
      if (content.type === "document") {
        const mediaType = toCoreModelDocumentMediaType(content.mimeType);
        if (!mediaType) {
          return {
            type: "text" as const,
            text: `[Document with unsupported format: ${content.mimeType}]`,
          };
        }
        return {
          type: "document" as const,
          title: content.name,
          source: {
            type: "base64" as const,
            media_type: mediaType,
            data: content.data,
          },
        };
      }
      const mediaType = toSupportedImageMediaType(content.mimeType);
      if (!mediaType) {
        return {
          type: "text" as const,
          text: `[Image with unsupported format: ${content.mimeType}]`,
        };
      }
      return {
        type: "image" as const,
        source: {
          type: "base64" as const,
          media_type: mediaType,
          data: content.data,
        },
        ...(content.attribution ? { attribution: content.attribution } : {}),
      };
    })
    .filter((b): b is ContentBlock => b !== null);
}

/**
 * Freeze the session's captured file changes into an accepted final marker.
 * Capture failures leave the marker unchanged.
 */
async function attachWorkSummary(
  session: AgentSession,
  marker: FinalMessageMarker,
  log?: (msg: string) => void,
): Promise<FinalMessageMarker> {
  if (marker.workSummary) return marker;
  try {
    const earlierSummaryExists = session
      .getAllMessages()
      .some((message) => message.uiHint?.finalMarker?.source === "tool");
    const workSummary = await workHistoryRegistry.freeze(session.id, {
      id: marker.toolCall?.id ?? randomUUID(),
      hasEarlierSummaries: earlierSummaryExists,
    });
    return workSummary ? { ...marker, workSummary } : marker;
  } catch (error) {
    log?.(`[agent] work summary capture failed: ${String(error)}`);
    return marker;
  }
}

export class AgentEngine {
  private registry: ProviderRegistry;
  private log?: (msg: string) => void;
  private toolRuntime: AgentToolRuntime | null = null;

  constructor(registry: ProviderRegistry, log?: (msg: string) => void) {
    this.registry = registry;
    this.log = log;
  }

  setToolRuntime(runtime: AgentToolRuntime | null): void {
    this.toolRuntime = runtime;
  }

  async *run(
    session: AgentSession,
    opts?: {
      isBackground?: boolean;
      toolProfile?: string;
      maxApiTurns?: number;
      maxToolCalls?: number;
      /** An external-only run must not continue an old task if its first update is revoked. */
      requireMcpResourceUpdate?: boolean;
      /** Immutable low-authority memory evidence prepared once for this logical invocation. */
      automaticMemoryContext?: Readonly<AutomaticMemoryContext>;
      /** Immutable web backend/tool selection prepared at the logical turn boundary. */
      webAccessPolicy?: Readonly<CoreResolvedWebAccessPolicy>;
      /** MCP disclosure prepared from the same immutable tool-catalog snapshot. */
      mcpToolDisclosure?: Readonly<
        ReturnType<typeof partitionMcpToolsForDisclosure>
      >;
      /** Exact cloned MCP catalog used to build the prepared disclosure/policy. */
      mcpToolDefinitions?: readonly ToolDefinition[];
      /** Startup-frozen foreground Compose rollout gate. */
      composeEnabled?: boolean;
      /** Immutable skill authority inherited from the spawning request. */
      inheritedSkillAuthority?: Readonly<SkillAuthoritySnapshot>;
      /** Immutable lifecycle hook runtime captured at the logical turn boundary. */
      hookRuntime?: import("../core/hooks/HookRuntime.js").HookRuntime;
      hookTurnId?: string;
      /**
       * Persists a provider-complete assistant tool turn before dispatch starts.
       * The turn remains outside canonical live history until every tool result
       * is available, but can be recovered if the host reloads mid-dispatch.
       */
      onPendingToolTurn?: (
        assistantMessage: AgentMessage,
      ) => void | Promise<void>;
      /**
       * Signals that an assistant message and any paired tool-result carrier
       * are now present in canonical session history.
       */
      onAssistantTurnCommitted?: () => void;
      /** Reports transient foreground provider admission without persisting it as run recovery state. */
      onProviderAdmissionPhase?: (
        phase: "queued_for_provider" | "running",
      ) => void;
      /**
       * Reconciles trusted provider/profile/prompt state after a transport-owned
       * model fallback and before this run can issue another provider request.
       */
      onModelFallback?: (fallback: {
        requestedModel: string;
        effectiveModel: string;
      }) => void | Promise<void>;
      resolveUsageFallback?: (request: {
        providerId: string;
        inputTokens: number;
        requiresImages: boolean;
        requiresDocuments: boolean;
      }) => Promise<string | undefined>;
      /** Time to first raw transport activity (normally response headers). */
      providerFirstEventTimeoutMs?: number;
      /** Maximum silence between raw response body chunks/provider events. */
      providerInactivityTimeoutMs?: number;
      /**
       * Maximum time between parsed provider stream events, regardless of raw
       * transport activity. Bounds "warm but dead" streams that keepalives
       * would otherwise keep alive forever.
       */
      providerNoProgressTimeoutMs?: number;
      /**
       * Bounded replacement for providerNoProgressTimeoutMs while the provider
       * announces silent work (provider_progress with silentWork, e.g. long
       * reasoning without summary deltas).
       */
      providerSilentWorkTimeoutMs?: number;
      /** Resolves the linked predecessor transcript for an eligible handoff successor. */
      getHandoffSourceTranscript?: import("../core/tools/types.js").AgentToolExecutionContext["getHandoffSourceTranscript"];
      /** Validates and stages explicitly selected skills on queued input. */
      explicitSkillAdmission?: ExplicitSkillAdmission;
    },
  ): AsyncGenerator<AgentEvent> {
    const ac = session.createAbortController();
    // The first run after a natural stop opens the ask clock; later runs in
    // the same ask (stop and resend, retry, automatic resume) keep it.
    session.askStartedAt ??= Date.now();
    // Capture signal locally — a subsequent run() call on the same session would
    // replace session._abortSignal via createAbortController(), causing session.isAborted
    // to return false in this (still-running) loop and allowing spurious API calls.
    const { signal } = ac;
    let codexTurnState = new CodexTurnState();
    let lastProviderAttempt:
      | import("../core/modelRuntime.js").CoreModelProviderRequestAttempt
      | undefined;

    // Model selection updates are adopted between provider requests. An in-flight
    // stream completes under the provider/model pair that started it.
    await session.waitForModelSelectionUpdate();
    let activeModel = session.model;
    let provider = this.registry.resolveProvider(activeModel);
    let modelSelectionRevision = session.modelSelectionRevision;
    const logicalTurnUserMessage = [...session.getMessages()]
      .reverse()
      .find(
        (message) => message.role === "user" && !isToolResultCarrier(message),
      );

    // Cache assembled tool list across turns — rebuild only when the tool set changes.
    let cachedTools: ToolDefinition[] | undefined;
    let cachedToolContextBreakdown: ReturnType<
      typeof buildToolContextBreakdown
    > = buildToolContextBreakdown(undefined);
    let cachedToolFingerprint = "";

    const maxApiTurns = opts?.maxApiTurns ?? 0; // 0 = unlimited
    const maxToolCalls = opts?.maxToolCalls ?? 0; // 0 = unlimited
    const toolCallBudget = new ToolCallBudget(maxToolCalls);
    let apiTurnCount = 0;
    let externalDataSubmitted = false;
    let providerPauseTurnCount = 0;
    let outputContinuationAttempts = 0;
    let pendingOutputContinuation = false;
    const MAX_OUTPUT_CONTINUATION_ATTEMPTS = 2;
    let wrapUpAttempts = 0; // Track wrap-up injections to prevent infinite loops
    const MAX_WRAP_UP_ATTEMPTS = 2;
    let pendingFinalMarker: FinalMessageMarker | null = null;
    let finalMarkerApplied = false;
    let finalStatusNudgeAttempts = 0;
    let pendingFinalStatusNudge = false;
    let pendingCompletedTodoUpdate: TodoItem[] | null = null;
    let currentTodos: TodoItem[] = getLatestTodoState(session.getAllMessages());
    const retainedToolResults: ToolResultRetentionIndex = new Map();
    const toolResultArtifactManager = new ToolResultArtifactManager();

    try {
      let requestRetryCount = 0;
      let streamRetryCount = 0;
      let noProgressTimeoutCount = 0;
      let malformedToolCallCount = 0;
      let responsesRetriesInPhase = 0;
      let responsesRetriesUsed = 0;
      let responsesDispatches = 0;
      let visibleTextFromRetriedStream = "";
      let emptyResponseRetryCount = 0;
      let pendingEmptyResponseNudge = false;
      let emptyResponseCondenseAttempted = false;
      let contextTooLongCondenseAttempted = false;
      let toolPairingRepairAttempts = 0;
      let modelFallbackRestarts = 0;
      const MAX_MODEL_FALLBACK_RESTARTS = 4;
      const MAX_TOOL_PAIRING_REPAIR_ATTEMPTS = 2;
      // Sticky for the whole user turn: once we fall back from remote response
      // state to full local replay, keep reporting that on the eventual
      // successful api_request for this turn.
      let previousResponseIdFallback = false;
      let lastLoggedEffortDowngrade = "";
      const logTiming = (label: string, startedAt: number, details = "") => {
        this.log?.(
          `[perf] ${label} ${Date.now() - startedAt}ms${details ? ` ${details}` : ""}`,
        );
      };
      requestLoop: while (true) {
        if (signal.aborted) break;
        // External data is staged below, never admitted through human interjections.
        // Input can arrive while the continuation warning is being published.
        // Hand control back to the owner instead of nudging past a new request.
        if (
          pendingOutputContinuation &&
          (session.hasPendingInterjections || session.hasQueuedUiMessages)
        ) {
          break;
        }

        const driftedSkill = session.takeActiveSkillCatalogDrift();
        if (driftedSkill) {
          yield {
            type: "error",
            error: `The active ${driftedSkill} skill changed or was disabled since this session was saved, so its restrictions could not be restored. AgentLink stopped before the next model request so they are not silently dropped. Send a new message to continue.`,
            retryable: false,
            code: "skill_catalog_drift",
          };
          return;
        }

        await session.waitForModelSelectionUpdate();
        if (signal.aborted) break;
        if (session.modelSelectionRevision !== modelSelectionRevision) {
          activeModel = session.model;
          provider = this.registry.resolveProvider(activeModel);
          codexTurnState.dispose();
          codexTurnState = new CodexTurnState();
          modelSelectionRevision = session.modelSelectionRevision;
          requestRetryCount = 0;
          streamRetryCount = 0;
          visibleTextFromRetriedStream = "";
          session.resetProviderResponseState();
          this.log?.(
            `[model] adopted live selection ${provider.id}/${activeModel} at provider request boundary`,
          );
        }

        const requestModelSelectionRevision = modelSelectionRevision;
        const requestSystemPrompt = session.requestSystemPrompt;
        const toolSetupStartedAt = Date.now();
        // Include tools when dispatch context is available, filtered by mode.
        // Compute this before any condense path so both automatic and retry-triggered
        // condenses see the same preserved runtime context that future requests will use.
        const connectedMcpToolDefs = opts?.mcpToolDefinitions
          ? [...opts.mcpToolDefinitions]
          : (this.toolRuntime?.getConnectedMcpToolDefs?.() ?? []);
        if (opts?.mcpToolDisclosure) {
          session.mcpToolDisclosure = {
            inlineTools: [...opts.mcpToolDisclosure.inlineTools],
            deferredTools: [...opts.mcpToolDisclosure.deferredTools],
            catalog: [...opts.mcpToolDisclosure.catalog],
          };
        } else if (this.toolRuntime && connectedMcpToolDefs.length > 0) {
          const serverNames = new Set(
            connectedMcpToolDefs
              .map((tool) => parseMcpToolName(tool.name)?.serverName)
              .filter((name): name is string => name !== undefined),
          );
          session.mcpToolDisclosure = partitionMcpToolsForDisclosure(
            connectedMcpToolDefs,
            {
              serverConfigs: [...serverNames].map((serverName) => ({
                serverName,
                mode: this.toolRuntime?.getMcpToolDisclosureMode?.(serverName),
              })),
            },
          );
        } else {
          session.mcpToolDisclosure = undefined;
        }
        const providerMcpToolDefs =
          session.mcpToolDisclosure?.inlineTools ?? connectedMcpToolDefs;
        const backgroundExpectedResult = opts?.isBackground
          ? session.fleetMetadata?.delegation?.expectedResult
          : undefined;
        const isBackgroundReview =
          opts?.isBackground === true &&
          (backgroundExpectedResult === "review_findings" ||
            isReviewTaskClass(session.fleetMetadata?.taskClass));
        const narrowedExpectedResult:
          | "text"
          | "review_findings"
          | "patch"
          | "verification"
          | undefined =
          backgroundExpectedResult === "text" ||
          backgroundExpectedResult === "review_findings" ||
          backgroundExpectedResult === "patch" ||
          backgroundExpectedResult === "verification"
            ? backgroundExpectedResult
            : undefined;
        const activeSkillAllowedTools = session.getActiveSkillAllowedTools();
        const requestSkillAuthority = buildSkillAuthoritySnapshot(
          opts?.inheritedSkillAuthority,
          session.getActiveSkillState(),
          activeSkillAllowedTools,
        );
        const requestSkillAllowedTools = requestSkillAuthority?.allowedTools;
        const listToolsRequestBase = {
          mcpToolDefs: providerMcpToolDefs,
          nativeWebToolKinds: opts?.webAccessPolicy
            ? nativeWebToolKindsForPolicy(opts.webAccessPolicy)
            : undefined,
          isBackground: opts?.isBackground,
          toolProfile: opts?.toolProfile,
          skillAllowedTools: requestSkillAllowedTools,
          allMcpToolDefsForSkillAllowlist: connectedMcpToolDefs,
          backgroundExpectedResult: narrowedExpectedResult,
          composeEnabled: opts?.composeEnabled === true,
          hasDeferredRules: session.getAdvertisedRules().length > 0,
        };
        // Sessions with a cache-stable system prompt also advertise a
        // mode-independent tool union, so switching modes never invalidates
        // the prompt-cache prefix. The current mode's real allowance is
        // enforced at dispatch via modeAllowedToolNames.
        const useUnionToolAdvertisement =
          session.modeInstructionPlacement === "conversation" &&
          !opts?.isBackground &&
          !opts?.toolProfile;
        const advertisedMode = useUnionToolAdvertisement
          ? buildUnionAgentMode([...BUILT_IN_MODES, session.agentMode])
          : session.agentMode;
        const advertisedTools = this.toolRuntime
          ? [
              ...this.toolRuntime.listTools({
                ...listToolsRequestBase,
                mode: advertisedMode,
              }),
              todoTool,
            ]
          : undefined;
        const currentModeTools = this.toolRuntime
          ? useUnionToolAdvertisement
            ? [
                ...this.toolRuntime.listTools({
                  ...listToolsRequestBase,
                  mode: session.agentMode,
                }),
                todoTool,
              ]
            : advertisedTools
          : undefined;
        const advertisedDisclosure = advertisedTools
          ? createNativeToolDisclosureSnapshot(advertisedTools)
          : undefined;
        const nativeToolDisclosure = useUnionToolAdvertisement
          ? advertisedDisclosure
          : currentModeTools
            ? createNativeToolDisclosureSnapshot(currentModeTools)
            : undefined;
        const inlineToolNames = advertisedDisclosure
          ? new Set(advertisedDisclosure.inlineTools.map((tool) => tool.name))
          : undefined;
        const discoveryDescription = advertisedDisclosure?.inlineTools.find(
          (tool) => tool.name === "find_native_tools",
        )?.description;
        const nativeWebDescriptions = new Map(
          (opts?.webAccessPolicy?.enabledKinds ?? []).map((kind) => {
            const definition = CORE_NATIVE_WEB_TOOL_DEFINITIONS[kind];
            const existingDescription = advertisedTools?.find(
              (tool) => tool.name === definition.name,
            )?.description;
            return [
              definition.name,
              appendNativeWebToolPreference(
                kind,
                existingDescription ?? definition.description,
              ),
            ] as const;
          }),
        );
        const structuredReviewFinalization =
          isBackgroundReview && finalStatusNudgeAttempts > 0;
        const rawTools =
          advertisedTools && inlineToolNames
            ? advertisedTools
                .filter(
                  (tool) =>
                    inlineToolNames.has(tool.name) &&
                    (!structuredReviewFinalization ||
                      tool.name === "set_task_status"),
                )
                .map((tool) => {
                  const nativeWebDescription = nativeWebDescriptions.get(
                    tool.name,
                  );
                  if (nativeWebDescription) {
                    return { ...tool, description: nativeWebDescription };
                  }
                  return tool.name === "find_native_tools" &&
                    discoveryDescription
                    ? { ...tool, description: discoveryDescription }
                    : tool;
                })
            : undefined;
        const modeAllowedToolNames =
          useUnionToolAdvertisement && currentModeTools
            ? new Set(currentModeTools.map((tool) => tool.name))
            : undefined;
        // Restrictive tool profiles govern MCP access on their own; modes
        // without the `mcp` group are limited to servers that opt into them.
        const mcpServerScope = opts?.toolProfile
          ? undefined
          : this.toolRuntime?.getMcpServerScopeForMode?.(session.agentMode);
        const preservedContext = {
          toolNames: rawTools?.map((t) => t.name) ?? [],
          mcpServerNames: [
            ...new Set(
              connectedMcpToolDefs
                .map((t) => parseMcpToolName(t.name)?.serverName ?? "")
                .filter((name) => name.length > 0),
            ),
          ],
          activeSkills: [...session.loadedSkills],
          todos: currentTodos,
        };
        logTiming(
          "tool setup",
          toolSetupStartedAt,
          `tools=${rawTools?.length ?? 0} deferred=${nativeToolDisclosure?.deferredTools.length ?? 0} mcp=${connectedMcpToolDefs.length}`,
        );

        // --- Auto-condense check ---
        // Run before each API call (except the very first) to keep context in bounds.
        const resolveQueuedAttachments = async (
          text: string,
          attachments?: string[],
        ) => {
          if (!attachments?.length) {
            return { text, images: [], documents: [] };
          }
          const attachmentStartedAt = Date.now();
          const resolved = await resolveProjectAttachments(
            text,
            attachments,
            session.requireProjectRoot(),
          );
          logTiming(
            "queued attachments",
            attachmentStartedAt,
            `count=${attachments.length}`,
          );
          return resolved;
        };

        let reachedCondenseBoundary = false;
        const projectedRequestLedger = buildCurrentRequestContextLedger(
          session,
          provider,
          activeModel,
          rawTools,
          opts?.automaticMemoryContext,
        ).ledger;
        if (
          isOverCondenseThresholdInternal(
            session,
            provider,
            activeModel,
            projectedRequestLedger,
          ) &&
          !hasUnansweredUserTurn(session)
        ) {
          reachedCondenseBoundary = true;
          const condensed = yield* this.condenseSession(
            session,
            true,
            provider,
            preservedContext,
            activeModel,
            {
              isBackground: opts?.isBackground,
              signal,
              onProviderAdmissionPhase: opts?.onProviderAdmissionPhase,
              tools: rawTools,
              automaticMemoryContext: opts?.automaticMemoryContext,
              hookRuntime: opts?.hookRuntime,
              hookTurnId: opts?.hookTurnId,
              trigger: "threshold",
            },
          );
          if (condensed) retainedToolResults.clear();
          if (signal.aborted) break;
        } else {
          this.armCondensePreparation(
            session,
            provider,
            activeModel,
            preservedContext,
            projectedRequestLedger,
          );
        }
        if (
          session.hasPendingInterjections &&
          (reachedCondenseBoundary ||
            session
              .peekPendingInterjections()
              .some((entry) => entry.skillSelection))
        ) {
          // Drain every pending interjection FIFO so multiple queued messages
          // all land at this break, each as its own user message. Admission
          // changes the request authority computed above, so rebuild it.
          const admitted = yield* this.admitPendingInterjections(
            session,
            opts?.explicitSkillAdmission,
            signal,
            resolveQueuedAttachments,
            () => {
              codexTurnState.dispose();
              codexTurnState = new CodexTurnState();
            },
          );
          if (admitted === "failed") return;
          if (admitted === "admitted") continue;
        }

        const requestId = randomUUID();
        const startTime = Date.now();
        let timeToFirstToken = 0;
        let providerQueueWaitMs = 0;

        const isCodex = provider.id === "codex";
        const capabilities = provider.getCapabilities(activeModel);
        const reasoningEffort = normalizeReasoningEffort(
          session.reasoningEffort,
          capabilities,
        );
        if (reasoningEffort !== session.reasoningEffort) {
          const downgradeKey = `${activeModel}:${session.reasoningEffort}->${reasoningEffort}`;
          if (downgradeKey !== lastLoggedEffortDowngrade) {
            lastLoggedEffortDowngrade = downgradeKey;
            this.log?.(
              `[agent] reasoning effort "${session.reasoningEffort}" is not supported by ${activeModel}; sending "${reasoningEffort}" instead`,
            );
          }
        }
        const useThinking = reasoningEffort !== "none";

        // When budget-based thinking is enabled, max_tokens must exceed budget_tokens.
        // Effort-based providers still benefit from a larger output reservation.
        const maxTokens = useThinking
          ? Math.max(session.maxTokens, session.thinkingBudget + 4096)
          : session.maxTokens;

        // Rebuild cache_control and tool context measurements only when the
        // effective ordered tool definitions change.
        const fingerprint = buildToolFingerprint(rawTools);
        if (fingerprint !== cachedToolFingerprint) {
          cachedTools = rawTools?.map((t, i) =>
            i === rawTools.length - 1
              ? { ...t, cache_control: { type: "ephemeral" as const } }
              : t,
          );
          cachedToolContextBreakdown = buildToolContextBreakdown(rawTools);
          cachedToolFingerprint = fingerprint;
        }
        const tools = rawTools ? cachedTools : undefined;
        const contextBreakdown = {
          ...session.contextBreakdown,
          tools: cachedToolContextBreakdown,
        };
        session.contextBreakdown = contextBreakdown;

        let contentBlocks: ContentBlock[] = [];
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let cacheCreationTokens = 0;
        let inputTokenBreakdownReported: boolean | undefined;
        let usageEstimated: boolean | undefined;
        let providerResponseId: string | undefined;
        let assistantMessage: CoreModelMessage | undefined;
        let contextLedger: Readonly<ContextLedgerSnapshot> | undefined;
        let retrievedMemoryTokens = 0;
        let modelStopReason: CoreModelStopReason | undefined;
        let firstTokenReceived = false;
        let dispatchedMessages: MessageParam[] | undefined;
        let openThinkingId: string | undefined;
        let usedPreviousResponseId = false;
        let promptCacheKey: string | undefined;
        let promptCacheRetention: "in_memory" | "24h" | undefined;
        let storeResponseState = false;
        let transportMonitor: ProviderStreamActivityMonitor | undefined;
        let requestTransport: "http" | "websocket" | undefined;
        const requestedSpeedTier = session.serviceTier;
        let sentSpeedTier: string | undefined;
        let actualSpeedTier: string | undefined;
        // Sticky across retries: records that any attempt for this request
        // abandoned WebSocket for HTTP.
        let transportFallback = false;
        const pendingRequestAttributionEvents: Array<
          Extract<AgentEvent, { type: "request_context_attribution" }>
        > = [];
        // Tool stream events are provisional until the provider completes the
        // response. Publishing them immediately leaves a permanently-running
        // tool card when the stream disconnects partway through its JSON, and
        // makes background accounting charge a tool that was never dispatched.
        const pendingToolInputDeltas = new Map<string, string[]>();
        const retryTextPrefix = isCodex ? "" : visibleTextFromRetriedStream;
        let retryTextOffset = 0;
        let retryTextDiverged = false;
        let requestPermit: ModelRequestPermit | undefined;
        let telemetryRequest:
          | import("../core/tools/toolTelemetry.js").ToolRequestObservation
          | undefined;
        let telemetryResponseCompleted = false;
        let mcpAdmission: ReturnType<AgentSession["stageMcpResourceUpdates"]>;

        try {
          // Build a copy of messages for the API call, injecting any attached
          // media (pasted images/PDFs) as content blocks alongside the text.
          // Media lives on the message itself (msg.media) and is re-sent on
          // every request — the API is stateless, so omitting it would make
          // the model lose access to images after the first response. History
          // transforms preserve the field via object spread, and condensed
          // messages drop out of effective history along with their media.
          const messageAssemblyStartedAt = Date.now();
          const getMessagesStartedAt = Date.now();
          mcpAdmission = session.stageMcpResourceUpdates();
          if (
            opts?.requireMcpResourceUpdate &&
            !externalDataSubmitted &&
            !mcpAdmission
          )
            break requestLoop;
          const effectiveMessages = [
            ...session.getMessages(),
            ...(mcpAdmission?.messages ?? []),
          ];
          logTiming(
            "getMessages",
            getMessagesStartedAt,
            `messages=${effectiveMessages.length}`,
          );
          session.pinModeInstructionToUserTurn(effectiveMessages);

          const modeInsertions =
            session.buildModeInstructionInsertions?.(effectiveMessages) ?? [];
          const apiMessages = buildProviderMessages(
            effectiveMessages,
            modeInsertions,
            this.log,
          );
          injectExplicitSkillContext(
            apiMessages,
            effectiveMessages,
            session.getAllMessages(),
            (skillId, revision) =>
              session.isSkillActive(skillId) &&
              session
                .getAdvertisedSkills()
                .some(
                  (skill) =>
                    skill.id === skillId && skill.revision === revision,
                ),
          );

          // Recovery input is request-local. It must reach the provider without
          // becoming a persisted/user-visible chat message.
          if (pendingEmptyResponseNudge) {
            apiMessages.push({
              role: "user",
              content:
                "Your previous response was empty. Continue from where you left off and provide the full response.",
            });
          }
          if (pendingOutputContinuation) {
            apiMessages.push({
              role: "user",
              content:
                "The provider truncated your previous response. Continue the user's task from the preserved partial response, without repeating completed work. Any tool calls in that truncated response were not executed, even if their arguments appear complete. Reissue only the calls still needed, with complete arguments. Keep the next response concise and use smaller tool-call batches or file edits. If the task is complete, call set_task_status with the actual result.",
            });
          }
          if (pendingFinalStatusNudge) {
            const structuredReviewReminder = isBackgroundReview
              ? `The review work is over. Do not inspect more files, call any other tool, or add more review prose. Call set_task_status now with ${backgroundExpectedResult === "review_findings" ? "the required review_findings result" : 'a text result in result={type:"text",text:"..."} containing the actual review findings, not a progress recap or a reference to an undelivered result'} using the evidence you already have. Use status="completed" only if the review is complete; otherwise use status="blocked" with a summary of the unreviewed scope and any supported partial findings. Do not report an unfinished review as a clean review. Keep the result concise to fit the output limit. This is finalization attempt ${finalStatusNudgeAttempts} of ${MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS}.`
              : rawTools?.some((tool) => tool.name === "ask_user")
                ? "You ended the turn without calling set_task_status. Do not redo completed work. If the user's ask is complete, call set_task_status now with the real user-facing summary. If you need the user's input, decision, or permission, call ask_user instead. Otherwise use blocked or cancelled when that is the true state. This is your one final-status reminder for this turn."
                : "You ended the turn without calling set_task_status. Do not redo completed work. If the user's ask is complete, call set_task_status now with the real user-facing summary. Otherwise use waiting_for_user, blocked, or cancelled when that is the true state. This is your one final-status reminder for this turn.";
            apiMessages.push({
              role: "user",
              content: structuredReviewReminder,
            });
          }

          const modeInstructionTokens = estimateProviderMessageTokens(
            modeInsertions.map((insertion) => ({
              role: "user",
              content: insertion.blockText,
            })),
          );
          contextLedger = buildRequestContextLedger(
            session,
            capabilities,
            estimateProviderMessageTokens(apiMessages),
            modeInstructionTokens,
            contextBreakdown.tools?.estimatedTokens ?? 0,
            opts?.automaticMemoryContext?.estimatedTokens ?? 0,
          );
          if (
            contextLedger.overflowTokens > 0 &&
            session
              .getAllMessages()
              .some((message) =>
                message.skillContext?.some((context) =>
                  session.isSkillActive(context.skillId),
                ),
              )
          ) {
            if (session.autoCondense && !contextTooLongCondenseAttempted) {
              contextTooLongCondenseAttempted = true;
              requestPermit?.release();
              requestPermit = undefined;
              const condensed = yield* this.condenseSession(
                session,
                true,
                provider,
                preservedContext,
                activeModel,
                {
                  isBackground: opts?.isBackground,
                  signal,
                  onProviderAdmissionPhase: opts?.onProviderAdmissionPhase,
                  tools: rawTools,
                  automaticMemoryContext: opts?.automaticMemoryContext,
                  hookRuntime: opts?.hookRuntime,
                  hookTurnId: opts?.hookTurnId,
                  trigger: "context_too_long",
                },
              );
              if (signal.aborted) break;
              if (condensed) {
                retainedToolResults.clear();
                continue;
              }
            }
            yield {
              type: "error",
              code: "skill_selection_too_large",
              retryable: false,
              error:
                "The complete skill context and conversation do not fit this model. The admitted turn is retained; choose a larger model or send a corrected request.",
            };
            break;
          }
          const retrievedMemoryAllocation = getContextLedgerLayer(
            contextLedger,
            "retrieved_context",
          );
          if (
            opts?.automaticMemoryContext?.rendering &&
            retrievedMemoryAllocation?.allocatedTokens ===
              opts.automaticMemoryContext.estimatedTokens
          ) {
            insertAutomaticMemoryContext(
              apiMessages,
              effectiveMessages,
              opts.automaticMemoryContext,
              logicalTurnUserMessage,
            );
            retrievedMemoryTokens = retrievedMemoryAllocation.allocatedTokens;
          }

          // Summary: count image/document blocks across all apiMessages only
          // when logging is enabled; this is otherwise pure hot-path overhead.
          if (this.log) {
            let imgCount = 0;
            let docCount = 0;
            for (const m of apiMessages) {
              if (Array.isArray(m.content)) {
                for (const b of m.content) {
                  if (b.type === "image") imgCount++;
                  if (b.type === "document") docCount++;
                }
              }
            }
            if (imgCount > 0 || docCount > 0) {
              this.log(
                `[media] final apiMessages: ${apiMessages.length} messages, ${imgCount} image(s), ${docCount} document(s)`,
              );
            }
          }

          const useStatefulCodex =
            isCodex &&
            session.codexStatefulResponses &&
            session.providerId === "codex";
          const currentState = useStatefulCodex
            ? {
                previousResponseId: session.providerResponseId,
                store: session.codexStoreResponses,
              }
            : undefined;
          const currentCache = isCodex
            ? {
                key: buildProviderCacheKey(session, activeModel),
                retention: "24h" as const,
              }
            : undefined;
          usedPreviousResponseId = Boolean(currentState?.previousResponseId);
          promptCacheKey = currentCache?.key;
          promptCacheRetention = currentCache?.retention;
          storeResponseState = currentState?.store ?? false;
          logTiming(
            "message assembly",
            messageAssemblyStartedAt,
            `apiMessages=${apiMessages.length}`,
          );
          const schedulerQueued = !this.registry.requestScheduler.hasCapacity(
            provider.id,
            opts?.isBackground ? "background" : "interactive",
          );
          const requestPermitPromise = this.registry.requestScheduler.acquire(
            provider.id,
            opts?.isBackground ? "background" : "interactive",
            signal,
          );
          if (!opts?.isBackground) {
            opts?.onProviderAdmissionPhase?.(
              schedulerQueued ? "queued_for_provider" : "running",
            );
          }
          yield {
            type: "api_request_start",
            requestId,
            provider: provider.id,
            model: activeModel,
            startedAt: startTime,
            schedulerQueued,
          };
          requestPermit = await requestPermitPromise;
          providerQueueWaitMs += requestPermit.waitMs;
          if (!opts?.isBackground) {
            opts?.onProviderAdmissionPhase?.("running");
          }
          const requestController = new AbortController();
          const abortRequest = () => requestController.abort();
          signal.addEventListener("abort", abortRequest, { once: true });
          transportMonitor = new ProviderStreamActivityMonitor(
            opts?.providerFirstEventTimeoutMs ??
              DEFAULT_PROVIDER_FIRST_EVENT_TIMEOUT_MS,
            opts?.providerInactivityTimeoutMs ??
              DEFAULT_PROVIDER_INACTIVITY_TIMEOUT_MS,
            opts?.providerNoProgressTimeoutMs ??
              DEFAULT_PROVIDER_NO_PROGRESS_TIMEOUT_MS,
            requestController,
            opts?.providerSilentWorkTimeoutMs ??
              DEFAULT_PROVIDER_SILENT_WORK_TIMEOUT_MS,
          );
          const estimatedInputTokens = contextLedger.allocatedInputTokens;
          const toolResultContextAttributions =
            session.toolResultContextAttributions.map((item) => ({ ...item }));
          const omittedToolResultContextAttributions =
            session.omittedToolResultContextAttributions;
          const composeRequestOccupancy = measureComposeRequestOccupancy(
            apiMessages,
            tools,
            opts?.composeEnabled === true,
          );
          telemetryRequest = {
            inlineToolNames: tools?.map((tool) => tool.name) ?? [],
            deferredToolNames:
              nativeToolDisclosure?.deferredTools.map((tool) => tool.name) ??
              [],
            eligibleToolNames: currentModeTools?.map((tool) => tool.name) ?? [],
            usedToolNames: [],
            mode: session.agentMode.slug,
            profile: opts?.toolProfile ?? "default",
            background: opts?.isBackground === true,
            completed: false,
            providerAttempts: 0,
          };
          lastProviderAttempt = undefined;
          requestTransport = undefined;
          const dispatchDrift = session.takeActiveSkillCatalogDrift();
          if (dispatchDrift) {
            yield {
              type: "error",
              code: "skill_catalog_drift",
              retryable: false,
              error: `The active ${dispatchDrift} skill changed. Send a new request or explicitly reselect the skill before continuing.`,
            };
            break;
          }
          if (mcpAdmission && !mcpAdmission.isValid()) continue requestLoop;
          // No await/yield between the final grant check, transcript commit and
          // handing this snapshot to the provider. Revoked staged data has never
          // entered permanent history or a condensation request.
          mcpAdmission?.commit();
          if (mcpAdmission) externalDataSubmitted = true;
          dispatchedMessages = apiMessages;
          const streamGen = provider.stream({
            model: activeModel,
            systemPrompt: requestSystemPrompt,
            messages: apiMessages,
            tools,
            maxTokens,
            thinking: useThinking
              ? { budgetTokens: session.thinkingBudget }
              : undefined,
            reasoningEffort,
            reasoningMode: isCodex && session.codexProMode ? "pro" : "standard",
            ...(session.serviceTier !== "standard" &&
            capabilities.serviceTiers?.includes(session.serviceTier)
              ? { serviceTier: session.serviceTier }
              : {}),
            cache: currentCache,
            state: currentState,
            providerHints: {
              sessionId: session.id,
              ...(isCodex
                ? {
                    codex: {
                      sessionId: session.id,
                      turnState: codexTurnState,
                      fullHistory: true,
                      conversationState: session.codexConversationState,
                    },
                  }
                : {}),
            },
            signal: requestController.signal,
            executionControls: isCodex
              ? {
                  maxRetries: 11,
                  maxOutputBytes: 16 * 1024 * 1024,
                  beforeModelDispatch: () => {
                    if (responsesDispatches >= 12) {
                      throw Object.assign(
                        new Error("Responses model attempt limit reached"),
                        { recoveryHandled: true, retryable: false },
                      );
                    }
                    responsesDispatches += 1;
                  },
                }
              : undefined,
            onProviderRequestAttempt: (attempt) => {
              lastProviderAttempt = attempt;
              requestTransport = attempt.dispatchEvidence?.transport;
              sentSpeedTier = attempt.serviceTier;
              actualSpeedTier = undefined;
              const { model } = attempt;
              if (telemetryRequest) {
                telemetryRequest = {
                  ...telemetryRequest,
                  providerAttempts: telemetryRequest.providerAttempts + 1,
                };
              }
              pendingRequestAttributionEvents.push({
                type: "request_context_attribution",
                requestId: randomUUID(),
                requestKind: "agent",
                model,
                providerId: provider.id,
                mode: session.mode,
                promptProfile: session.promptProfile.profile,
                background: session.background,
                estimatedInputTokens,
                toolResultContextAttributions,
                omittedToolResultContextAttributions,
                pinnedMemoryTokens: 0,
                retrievedMemoryTokens,
                contextLedger,
                compose: composeRequestOccupancy,
              });
            },
            onTransportActivity: (activity) => {
              if (activity.kind === "websocket") requestTransport = "websocket";
              else if (activity.kind === "headers" || activity.kind === "body")
                requestTransport = "http";
              transportMonitor?.recordActivity(activity);
            },
          });
          const streamIterator = streamGen[Symbol.asyncIterator]();
          let restartingForModelFallback = false;

          try {
            while (true) {
              const next = await transportMonitor.next(streamIterator);
              while (pendingRequestAttributionEvents.length > 0) {
                yield pendingRequestAttributionEvents.shift()!;
              }
              if (next.done) break;
              const event = next.value as
                | ProviderStreamEvent
                | { type: "transport_fallback"; message: string };
              if (signal.aborted) break;

              if (event.type !== "transport_fallback") {
                // A yielded model event is both transport liveness (custom/test
                // providers may not use agentLinkFetch) and parsed progress.
                // provider_progress may also announce silent work (long
                // reasoning), which extends the bounded no-progress limit.
                transportMonitor.recordProviderEvent(event);

                // Content-free lifecycle progress is not a first token: it
                // must not skew time-to-first-token or make a request failure
                // look like a stream failure.
                if (!firstTokenReceived && event.type !== "provider_progress") {
                  firstTokenReceived = true;
                  timeToFirstToken = Date.now() - startTime;
                }
              }

              switch (event.type) {
                case "transport_fallback":
                  transportFallback = true;
                  yield { type: "warning", message: event.message };
                  break;
                case "model_fallback":
                  restartingForModelFallback = true;
                  modelFallbackRestarts += 1;
                  if (modelFallbackRestarts > MAX_MODEL_FALLBACK_RESTARTS) {
                    yield {
                      type: "error",
                      error: "Provider model fallback restart limit reached",
                      code: "model_fallback_limit",
                      retryable: false,
                    };
                    return;
                  }
                  let fallbackStillSelected =
                    session.modelSelectionRevision ===
                    requestModelSelectionRevision;
                  if (fallbackStillSelected) {
                    if (
                      !opts?.onModelFallback &&
                      session.projectAvailability !== "available" &&
                      !isProjectlessSessionScope(session.projectScope)
                    ) {
                      yield {
                        type: "error",
                        error:
                          "Cannot rebuild model fallback instructions while the session project is unavailable",
                        code: "model_fallback_prompt_unavailable",
                        retryable: false,
                      };
                      return;
                    }
                    activeModel = event.effectiveModel;
                    session.model = activeModel;
                    if (opts?.onModelFallback) {
                      await opts.onModelFallback({
                        requestedModel: event.requestedModel,
                        effectiveModel: event.effectiveModel,
                      });
                    } else {
                      await session.rebuildSystemPrompt();
                    }
                    fallbackStillSelected =
                      session.modelSelectionRevision ===
                        requestModelSelectionRevision &&
                      session.model === activeModel;
                    if (fallbackStillSelected)
                      session.resetProviderResponseState();
                  }
                  codexTurnState.dispose();
                  codexTurnState = new CodexTurnState();
                  yield {
                    type: "warning",
                    message: fallbackStillSelected
                      ? `${event.requestedModel} is unavailable for this account. Switched to ${event.effectiveModel}.`
                      : `${event.requestedModel} is unavailable for this account. Its fallback to ${event.effectiveModel} was superseded by a newer model selection.`,
                    ...(fallbackStillSelected
                      ? {
                          modelFallback: {
                            requestedModel: event.requestedModel,
                            effectiveModel: event.effectiveModel,
                          },
                        }
                      : {}),
                  };
                  continue requestLoop;
                case "thinking_start":
                  openThinkingId = event.thinkingId;
                  yield {
                    type: "thinking_start",
                    thinkingId: event.thinkingId,
                  };
                  break;
                case "thinking_delta":
                  yield {
                    type: "thinking_delta",
                    thinkingId: event.thinkingId,
                    text: event.text,
                  };
                  break;
                case "thinking_end":
                  openThinkingId = undefined;
                  yield { type: "thinking_end", thinkingId: event.thinkingId };
                  break;
                case "text_delta":
                  {
                    let visibleText = event.text;
                    if (
                      !retryTextDiverged &&
                      retryTextOffset < retryTextPrefix.length
                    ) {
                      const remainingPrefix =
                        retryTextPrefix.slice(retryTextOffset);
                      let matchingLength = 0;
                      const limit = Math.min(
                        visibleText.length,
                        remainingPrefix.length,
                      );
                      while (
                        matchingLength < limit &&
                        visibleText[matchingLength] ===
                          remainingPrefix[matchingLength]
                      ) {
                        matchingLength++;
                      }
                      retryTextOffset += matchingLength;
                      visibleText = visibleText.slice(matchingLength);
                      if (visibleText.length > 0) retryTextDiverged = true;
                    }
                    if (visibleText.length > 0) {
                      visibleTextFromRetriedStream += visibleText;
                      yield { type: "text_delta", text: visibleText };
                    }
                  }
                  break;
                case "web_activity":
                  // Provider-hosted web activity is collected by delegated native
                  // tool execution or retained in private replay. It is not a
                  // separate public UI event; web tools render through ordinary
                  // tool_start/tool_result events.
                  break;
                case "tool_start":
                  pendingToolInputDeltas.set(event.toolCallId, []);
                  break;
                case "tool_input_delta":
                  pendingToolInputDeltas
                    .get(event.toolCallId)
                    ?.push(event.partialJson);
                  break;
                case "tool_done":
                  // Handled at content_blocks
                  break;
                case "content_blocks":
                  contentBlocks = event.blocks;
                  break;
                case "model_stop":
                  assistantMessage = event.assistantMessage;
                  modelStopReason = event.reason;
                  break;
                case "usage":
                  inputTokens = event.inputTokens;
                  outputTokens = event.outputTokens;
                  cacheReadTokens = event.cacheReadTokens ?? 0;
                  cacheCreationTokens = event.cacheCreationTokens ?? 0;
                  inputTokenBreakdownReported =
                    event.inputTokenBreakdownReported;
                  usageEstimated = event.estimated;
                  actualSpeedTier = event.serviceTier;
                  providerResponseId = event.providerResponseId;
                  break;
                case "provider_progress":
                  // Liveness only; handled by the transport monitor above.
                  break;
                case "done":
                  break;
              }
            }
            telemetryResponseCompleted =
              !signal.aborted && modelStopReason !== "max_tokens";
          } finally {
            signal.removeEventListener("abort", abortRequest);
            transportMonitor.dispose();
            try {
              if (restartingForModelFallback) {
                requestController.abort();
                await streamIterator.return?.(undefined);
              } else {
                void streamIterator.return?.(undefined).catch(() => undefined);
              }
            } catch {
              // Best-effort cancellation prevents abandoned streaming bodies
              // from occupying sockets after timeout/retry.
            }
          }
        } catch (caughtStreamError: unknown) {
          const streamErr = caughtStreamError;
          while (pendingRequestAttributionEvents.length > 0) {
            yield pendingRequestAttributionEvents.shift()!;
          }
          if (signal.aborted) break;
          if (openThinkingId)
            yield { type: "thinking_end", thinkingId: openThinkingId };
          if (streamErr instanceof ProviderStreamTimeoutError) {
            const http = getAgentLinkHttpDiagnostics();
            this.log?.(
              `[provider-timeout] ${streamErr.message} transportEstablished=${transportMonitor?.hasTransportActivity ?? false} lastActivityAt=${transportMonitor?.lastActivityAt ?? "none"} lastProgressAt=${transportMonitor?.lastProgressAt ?? "none"} activeHttp=${http.activeRequests} peakHttp=${http.peakActiveRequests} bodyChunks=${http.bodyChunks} transportErrors=${http.transportErrors}`,
            );
          }
          const dispatchEvidence = lastProviderAttempt?.dispatchEvidence;

          const nonReplayable = isNonReplayableResponsesError(streamErr);
          const streamErrMsg = buildErrorMessage(streamErr);
          if (
            !nonReplayable &&
            session.modelSelectionRevision !== requestModelSelectionRevision
          ) {
            continue;
          }

          // Broken tool_use/tool_result pairing (e.g. from an aborted run or
          // a bad history transform) causes a 400. Repair once and retry;
          // if the repair doesn't converge, surface the error instead of
          // retrying the same rejected payload forever.
          if (
            !nonReplayable &&
            streamErrMsg.includes("tool_use") &&
            streamErrMsg.includes("tool_result") &&
            toolPairingRepairAttempts < MAX_TOOL_PAIRING_REPAIR_ATTEMPTS
          ) {
            toolPairingRepairAttempts++;
            session.replaceMessages(
              injectSyntheticToolResults(session.getAllMessages()),
            );
            yield {
              type: "warning",
              message: `Repaired orphaned tool calls, retrying. Error: ${streamErrMsg}`,
            };
            continue;
          }

          // previous_response_id can fail if the remote chain is unavailable
          // (e.g. non-stored state expired or couldn't be resolved). Clear the
          // local link and retry this turn with full replay.
          if (
            !nonReplayable &&
            provider.id === "codex" &&
            session.codexStatefulResponses &&
            session.providerId === "codex" &&
            session.providerResponseId &&
            !previousResponseIdFallback &&
            /(previous_response_id|previous response|cannot be resolved|not found|invalid.*response)/i.test(
              streamErrMsg,
            )
          ) {
            previousResponseIdFallback = true;
            session.resetProviderResponseState();
            yield {
              type: "warning",
              message:
                "Codex could not resume the prior response state — retrying this turn with full local replay.",
            };
            continue;
          }

          // Context too long: auto-condense and retry rather than failing.
          // Check the built message too: it can carry provider body text that
          // the raw error's message omits.
          const isContextTooLong =
            isContextTooLongError(streamErr) ||
            isContextTooLongError(streamErrMsg);
          if (!nonReplayable && isContextTooLong) {
            if (!contextTooLongCondenseAttempted) {
              contextTooLongCondenseAttempted = true;
              yield {
                type: "warning",
                message:
                  "Context limit exceeded — condensing conversation and retrying…",
              };
              requestPermit?.release();
              requestPermit = undefined;
              const condensed = yield* this.condenseSession(
                session,
                true,
                provider,
                preservedContext,
                activeModel,
                {
                  isBackground: opts?.isBackground,
                  signal,
                  onProviderAdmissionPhase: opts?.onProviderAdmissionPhase,
                  tools: rawTools,
                  automaticMemoryContext: opts?.automaticMemoryContext,
                  hookRuntime: opts?.hookRuntime,
                  hookTurnId: opts?.hookTurnId,
                  trigger: "context_too_long",
                },
              );
              if (signal.aborted) break;
              if (condensed) {
                retainedToolResults.clear();
                continue;
              }
            }
            throw streamErr;
          }

          if (!nonReplayable && isAuthError(streamErr)) {
            throw new AuthenticationError(streamErrMsg);
          }

          // Keep request establishment retries separate from reconnecting an
          // already-live stream. This mirrors the official harnesses and
          // prevents one failure class from consuming the other's budget.
          if (
            streamErr instanceof ProviderStreamTimeoutError &&
            streamErr.kind === "no_progress" &&
            transportMonitor?.hasTransportActivity
          ) {
            noProgressTimeoutCount += 1;
            if (noProgressTimeoutCount > MAX_NO_PROGRESS_RETRIES) {
              throw Object.assign(streamErr, { recoveryHandled: true });
            }
          }
          const malformedToolCall = isMalformedToolCallError(streamErr);
          if (malformedToolCall) {
            malformedToolCallCount += 1;
            if (malformedToolCallCount > MAX_MALFORMED_TOOL_CALL_RETRIES) {
              throw Object.assign(streamErr as Error, {
                recoveryHandled: true,
              });
            }
          }

          // Switch only at a clean request boundary. Re-entering the loop keeps
          // committed tool results and budgets, without replaying partial output.
          if (
            opts?.isBackground &&
            opts.resolveUsageFallback &&
            opts.onModelFallback &&
            dispatchedMessages &&
            !firstTokenReceived &&
            !visibleTextFromRetriedStream &&
            !nonReplayable &&
            !isContextTooLong &&
            modelFallbackRestarts < MAX_MODEL_FALLBACK_RESTARTS &&
            isProviderUsageLimit(streamErr)
          ) {
            requestPermit?.release();
            requestPermit = undefined;
            const messages = dispatchedMessages;
            const containsMedia = (kind: "image" | "document") =>
              messages.some(
                (message) =>
                  Array.isArray(message.content) &&
                  message.content.some(
                    (block) =>
                      block.type === kind ||
                      (block.type === "tool_result" &&
                        Array.isArray(block.content) &&
                        block.content.some((item) => item.type === kind)),
                  ),
              );
            const effectiveModel = await opts.resolveUsageFallback({
              providerId: provider.id,
              inputTokens: contextLedger?.allocatedInputTokens ?? 0,
              requiresImages: containsMedia("image"),
              requiresDocuments: containsMedia("document"),
            });
            if (signal.aborted) break;
            if (
              session.modelSelectionRevision !== requestModelSelectionRevision
            )
              continue;
            if (effectiveModel && effectiveModel !== activeModel) {
              const requestedModel = activeModel;
              const nextProvider =
                this.registry.resolveProvider(effectiveModel);
              await opts.onModelFallback({ requestedModel, effectiveModel });
              if (signal.aborted) break;
              if (
                session.modelSelectionRevision !== requestModelSelectionRevision
              )
                continue;
              modelFallbackRestarts++;
              activeModel = effectiveModel;
              provider = nextProvider;
              session.resetProviderResponseState();
              codexTurnState.dispose();
              codexTurnState = new CodexTurnState();
              requestRetryCount = streamRetryCount = 0;
              yield {
                type: "warning",
                message: `${requestedModel} reached a usage limit. Switched to ${effectiveModel} (${provider.id}).`,
                modelFallback: { requestedModel, effectiveModel },
              };
              continue requestLoop;
            }
          }
          const retry = getAgentRetryDecision(streamErr);
          if (isCodex && dispatchEvidence) {
            const phase = dispatchEvidence.transport;
            const decision = decideResponsesRecovery({
              phase,
              retriesInPhase: responsesRetriesInPhase,
              retriesUsed: responsesRetriesUsed,
              maxRetries: 11,
              dispatches: responsesDispatches,
              maxDispatches: 12,
              canRedispatch: !isResponsesFatalRecoveryError(streamErr),
              retryable: isResponsesInterruption(streamErr) || retry.retryable,
              conversationState: session.codexConversationState,
            });
            if (decision.action === "exhausted") {
              throw Object.assign(
                streamErr instanceof Error
                  ? streamErr
                  : new Error(String(streamErr)),
                { recoveryHandled: true },
              );
            }
            responsesRetriesUsed += 1;
            responsesRetriesInPhase =
              decision.action === "fallback" ? 0 : responsesRetriesInPhase + 1;
            if (decision.action === "fallback")
              codexTurnState.transport.useHttp();
            const delayMs = calculateProviderRetryDelayMs(
              retry.category,
              responsesRetriesInPhase || 1,
              retry.retryAfterMs,
            );
            yield {
              type: "warning",
              message: formatCodexRetryWarning({
                retry,
                error: streamErr,
                attempt: responsesRetriesUsed,
                maxAttempts: 11,
                delayMs,
                nextTransport:
                  decision.action === "fallback" ? "http" : decision.phase,
                fallback: decision.action === "fallback",
              }),
              retryDelayMs: delayMs,
              retryAt: Date.now() + delayMs,
              retryAttempt: responsesRetriesUsed,
              retryMaxAttempts: 11,
            };
            requestPermit?.release();
            requestPermit = undefined;
            await new Promise<void>((resolve) => {
              const finish = () => {
                clearTimeout(timer);
                signal.removeEventListener("abort", finish);
                resolve();
              };
              const timer = setTimeout(finish, delayMs);
              signal.addEventListener("abort", finish, { once: true });
              if (signal.aborted) finish();
            });
            if (signal.aborted) break;
            continue;
          }
          const isStreamFailure =
            retry.retryLayer === "stream" ||
            (retry.retryLayer !== "request" &&
              (firstTokenReceived ||
                (Boolean(transportMonitor?.hasTransportActivity) &&
                  retry.status === undefined)));
          const retryLayer = isStreamFailure ? "stream" : "request";
          const currentRetryCount = isStreamFailure
            ? streamRetryCount
            : requestRetryCount;
          const maxRetries = malformedToolCall
            ? currentRetryCount + MAX_MALFORMED_TOOL_CALL_RETRIES
            : isStreamFailure
              ? MAX_STREAM_RETRIES
              : TRANSIENT_RETRY_CATEGORIES.has(retry.category)
                ? MAX_TRANSIENT_REQUEST_RETRIES
                : MAX_REQUEST_RETRIES;
          if (retry.retryable && currentRetryCount < maxRetries) {
            const retryAttempt = currentRetryCount + 1;
            if (isStreamFailure) {
              streamRetryCount = retryAttempt;
            } else {
              requestRetryCount = retryAttempt;
            }
            const delayMs = calculateProviderRetryDelayMs(
              retry.category,
              retryAttempt,
              retry.retryAfterMs,
            );
            const retryAt = Date.now() + delayMs;
            yield {
              type: "warning",
              message: `${streamErrMsg} — retrying ${retryLayer} in ${delayMs / 1000}s (attempt ${retryAttempt}/${maxRetries})`,
              retryDelayMs: delayMs,
              retryAt,
              retryAttempt,
              retryMaxAttempts: maxRetries,
            };
            // A backing-off request must not hold provider admission capacity:
            // rate-limit waits can last many seconds, and other sessions can
            // use the slot in the meantime. The retry reacquires a permit at
            // the top of the next iteration.
            requestPermit?.release();
            requestPermit = undefined;
            await sleep(delayMs);
            if (signal.aborted) break;
            continue;
          }

          throw streamErr;
        } finally {
          mcpAdmission?.release();
          requestPermit?.release();
          requestPermit = undefined;
          if (telemetryRequest) {
            try {
              const responseContent =
                assistantMessage?.content ?? contentBlocks;
              const usedToolNames = Array.isArray(responseContent)
                ? responseContent
                    .filter((block) => block.type === "tool_use")
                    .map((block) => {
                      if (block.type !== "tool_use") return "";
                      return block.name === "call_native_tool" &&
                        typeof block.input?.name === "string"
                        ? block.input.name
                        : block.name;
                    })
                : [];
              this.toolRuntime?.observeRequest?.({
                ...telemetryRequest,
                completed: telemetryResponseCompleted,
                usedToolNames,
                providerAttempts: telemetryRequest.providerAttempts,
              });
            } catch {
              // Measurement cannot interrupt provider cleanup or retry handling.
            }
          }
        }

        // Successful API response resets both independently budgeted layers.
        requestRetryCount = 0;
        streamRetryCount = 0;
        noProgressTimeoutCount = 0;
        malformedToolCallCount = 0;
        responsesRetriesInPhase = 0;
        responsesRetriesUsed = 0;
        responsesDispatches = 0;
        visibleTextFromRetriedStream = "";
        pendingFinalStatusNudge = false;
        pendingOutputContinuation = false;
        apiTurnCount++;

        if (signal.aborted) break;

        // Always record usage and emit api_request — even for capped turns.
        const durationMs = Date.now() - startTime;
        // Snapshot the running accumulation before addUsage() resets it — the
        // api_request event carries it so consumers can attribute usage jumps.
        const accumulatedEstimatedTokens = session.estimatedAccumulatedTokens;
        const accumulatedEstimatedTokensBySource = {
          ...session.estimatedAccumulationBySource,
        };
        const toolResultContextAttributions =
          session.toolResultContextAttributions.map((item) => ({ ...item }));
        const omittedToolResultContextAttributions =
          session.omittedToolResultContextAttributions;
        session.addUsage(
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheCreationTokens,
        );
        if (
          session.modelSelectionRevision === requestModelSelectionRevision &&
          session.model === activeModel
        ) {
          session.setProviderResponseId(providerResponseId);
        }

        // Provider inputTokens is normalized to the uncached prompt portion.
        // For context window tracking, report the total: uncached + cache reads + cache writes.
        const totalInputTokens =
          inputTokens + cacheReadTokens + cacheCreationTokens;
        session.contextBreakdown = {
          ...session.contextBreakdown,
          tools: contextBreakdown.tools,
          contextLedger,
        };

        yield {
          type: "api_request",
          requestId,
          ...(structuredReviewFinalization ? { finalizationOnly: true } : {}),
          model: activeModel,
          reasoningEffort,
          inputTokens: totalInputTokens,
          uncachedInputTokens: inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheCreationTokens,
          ...(inputTokenBreakdownReported !== undefined
            ? { inputTokenBreakdownReported }
            : {}),
          ...(usageEstimated !== undefined ? { usageEstimated } : {}),
          durationMs,
          timeToFirstToken,
          ...(requestTransport ? { transport: requestTransport } : {}),
          ...(isCodex && requestedSpeedTier !== "standard"
            ? {
                speedTier: {
                  requested: requestedSpeedTier,
                  sent: sentSpeedTier,
                  actual: actualSpeedTier,
                },
              }
            : {}),
          ...(transportFallback ? { transportFallback: true } : {}),
          providerQueueWaitMs,
          usedPreviousResponseId,
          previousResponseIdFallback,
          promptCacheKey,
          promptCacheRetention,
          storeResponseState,
          providerResponseId,
          contextBreakdown: {
            ...contextBreakdown,
            contextLedger,
          },
          accumulatedEstimatedTokens,
          accumulatedEstimatedTokensBySource,
          toolResultContextAttributions,
          omittedToolResultContextAttributions,
          pinnedMemoryTokens: 0,
          retrievedMemoryTokens,
        };

        const committedAssistantMessage: CoreModelMessage =
          assistantMessage ?? {
            role: "assistant",
            content: contentBlocks,
          };
        const appendCommittedAssistantMessage = () => {
          session.appendAssistantMessage(
            committedAssistantMessage as AgentMessage,
          );
        };

        if (modelStopReason === "pause_turn") {
          providerPauseTurnCount += 1;
          if (providerPauseTurnCount > CORE_NATIVE_WEB_MAX_PAUSE_TURNS) {
            throw new Error(
              `Provider native web continuation exceeded ${CORE_NATIVE_WEB_MAX_PAUSE_TURNS} pause turns.`,
            );
          }
          appendCommittedAssistantMessage();
          opts?.onAssistantTurnCommitted?.();
          continue;
        }
        providerPauseTurnCount = 0;

        if (modelStopReason === "max_tokens") {
          // Empty truncated turns must not become non-final assistant messages:
          // providers can reject them before the continuation nudge is applied.
          const hasTruncatedOutput =
            typeof committedAssistantMessage.content === "string"
              ? committedAssistantMessage.content.trim().length > 0
              : hasVisibleOrActionableOutput(committedAssistantMessage.content);
          if (hasTruncatedOutput) appendCommittedAssistantMessage();
          // A truncated tool request is evidence, not authorization to execute.
          // Close its history entry before a finalization request or later resume.
          const truncatedToolCalls = Array.isArray(
            committedAssistantMessage.content,
          )
            ? committedAssistantMessage.content.filter(
                (block): block is ToolUseBlock => block.type === "tool_use",
              )
            : [];
          if (truncatedToolCalls.length > 0) {
            session.appendToolResults(
              truncatedToolCalls.map((block) => ({
                type: "tool_result" as const,
                tool_use_id: block.id,
                content:
                  "[Not executed — the provider reached its output-token limit. Do not assume this tool ran or its arguments are complete.]",
              })),
            );
          }
          if (hasTruncatedOutput) opts?.onAssistantTurnCommitted?.();
          const canFinalizeReview =
            isBackgroundReview &&
            finalStatusNudgeAttempts <
              MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS &&
            !signal.aborted &&
            !session.hasPendingInterjections &&
            !session.hasQueuedUiMessages &&
            rawTools?.some((tool) => tool.name === "set_task_status") === true;
          const canContinueOutput =
            !opts?.isBackground &&
            outputContinuationAttempts < MAX_OUTPUT_CONTINUATION_ATTEMPTS &&
            (maxApiTurns === 0 || apiTurnCount < maxApiTurns) &&
            !signal.aborted &&
            !session.hasPendingInterjections &&
            !session.hasQueuedUiMessages;
          if (canContinueOutput) {
            outputContinuationAttempts++;
            pendingOutputContinuation = true;
            session.status = "streaming";
            yield {
              type: "warning",
              message: `The provider truncated the response. Continuing from the preserved partial response (attempt ${outputContinuationAttempts}/${MAX_OUTPUT_CONTINUATION_ATTEMPTS}).`,
              retryAttempt: outputContinuationAttempts,
              retryMaxAttempts: MAX_OUTPUT_CONTINUATION_ATTEMPTS,
            };
            continue;
          }
          yield {
            type: "warning",
            message: canFinalizeReview
              ? "The review reached the provider's output-token limit. Requesting a concise final result from the evidence already collected."
              : outputContinuationAttempts >= MAX_OUTPUT_CONTINUATION_ATTEMPTS
                ? "The provider truncated the response. Automatic continuation stopped after two attempts. The partial response was preserved; send Continue to resume."
                : "The model reached its output-token limit. The partial response was preserved; increase the model output limit or ask it to continue.",
          };
          if (canFinalizeReview) {
            finalStatusNudgeAttempts++;
            pendingFinalStatusNudge = true;
            session.status = "streaming";
            this.log?.(
              `[agent] structured review hit output-token limit; requesting finalization (${finalStatusNudgeAttempts}/${MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS})`,
            );
            continue;
          }
          if (opts?.isBackground && session.fleetMetadata) {
            session.fleetMetadata.terminalReason = "provider_stop:max_tokens";
          }
          break;
        }

        // Safety-classifier refusal (Claude Opus 5 / Fable 5): the response is
        // empty or partial and retrying the identical request would trip the
        // classifier again, so surface it instead of entering the
        // empty-response retry loop below.
        if (modelStopReason === "refusal") {
          if (hasVisibleOrActionableOutput(contentBlocks)) {
            appendCommittedAssistantMessage();
            // Close out any tool calls in the partial output so the history
            // does not carry dangling tool_use blocks into the next request.
            const refusedToolUseBlocks = contentBlocks.filter(
              (b): b is ToolUseBlock => b.type === "tool_use",
            );
            if (refusedToolUseBlocks.length > 0) {
              session.appendToolResults(
                refusedToolUseBlocks.map((b) => ({
                  type: "tool_result" as const,
                  tool_use_id: b.id,
                  content:
                    "[Not executed — the provider declined the request before tool execution.]",
                })),
              );
            }
            opts?.onAssistantTurnCommitted?.();
          }
          yield {
            type: "warning",
            message:
              "The provider declined this request (safety refusal). Any partial response was preserved. Rephrase the request or retry on a different model (e.g. Claude Opus 4.8).",
          };
          if (opts?.isBackground && session.fleetMetadata) {
            session.fleetMetadata.terminalReason = "provider_stop:refusal";
          }
          break;
        }

        // Enforce maxApiTurns: when the limit is reached and the model wants
        // more tool calls, inject a "wrap up" message to force a final response.
        if (
          !structuredReviewFinalization &&
          maxApiTurns > 0 &&
          apiTurnCount >= maxApiTurns
        ) {
          const requestedToolCalls = contentBlocks.filter(
            (block): block is ToolUseBlock => block.type === "tool_use",
          );
          const hasToolCalls = requestedToolCalls.length > 0;
          const onlyFinalStatus =
            hasToolCalls &&
            requestedToolCalls.every(
              (block) => block.name === "set_task_status",
            );
          if (hasToolCalls && !onlyFinalStatus) {
            wrapUpAttempts++;
            // Hard stop after too many wrap-up attempts to prevent infinite loops
            if (wrapUpAttempts > MAX_WRAP_UP_ATTEMPTS) {
              appendCommittedAssistantMessage();
              opts?.onAssistantTurnCommitted?.();
              yield {
                type: "warning",
                message: `Background agent exceeded ${MAX_WRAP_UP_ATTEMPTS} wrap-up attempts. Force-stopping.`,
              };
              break;
            }
            // Append the assistant turn with tool calls so history is valid,
            // then add synthetic results asking to wrap up.
            appendCommittedAssistantMessage();
            const toolUseBlocksForWrapUp = contentBlocks.filter(
              (b): b is ToolUseBlock => b.type === "tool_use",
            );
            session.appendToolResults(
              toolUseBlocksForWrapUp.map((b) => ({
                type: "tool_result" as const,
                tool_use_id: b.id,
                content:
                  "[Turn limit reached — tool not executed. Deliver your findings now with the information you have.]",
              })),
            );
            opts?.onAssistantTurnCommitted?.();
            yield {
              type: "warning",
              message: `Background agent turn limit reached (${maxApiTurns}). Requesting wrap-up.`,
            };
            continue;
          }
        }

        if (!hasVisibleOrActionableOutput(contentBlocks)) {
          if (
            isBackgroundReview &&
            finalStatusNudgeAttempts === 0 &&
            emptyResponseRetryCount === 0
          ) {
            emptyResponseRetryCount = 1;
            yield {
              type: "warning",
              message: "Provider returned an empty response — retrying…",
              visible: false,
            };
            session.status = "streaming";
            continue;
          }
          if (isBackgroundReview) {
            if (finalStatusNudgeAttempts === 0) {
              finalStatusNudgeAttempts = 1;
              pendingFinalStatusNudge = true;
              session.status = "streaming";
              this.log?.(
                `[agent] warned structured review returned empty response after retry; requesting finalization (${finalStatusNudgeAttempts}/${MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS})`,
              );
              continue;
            }
            if (
              finalStatusNudgeAttempts <
              MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS
            ) {
              finalStatusNudgeAttempts++;
              pendingFinalStatusNudge = true;
              session.status = "streaming";
              this.log?.(
                `[agent] structured review finalization returned empty response; retrying (${finalStatusNudgeAttempts}/${MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS})`,
              );
              continue;
            }
            this.log?.(
              "[agent] structured review finalization exhausted after empty responses",
            );
            break;
          }
          if (emptyResponseRetryCount < MAX_EMPTY_RESPONSE_RETRIES) {
            emptyResponseRetryCount++;
            if (emptyResponseRetryCount === 1) {
              // First retry: silent re-stream (transient failures often self-heal)
              yield {
                type: "warning",
                message: "Provider returned an empty response — retrying…",
                visible: false,
              };
            } else {
              // Subsequent retries: nudge the model with an explicit continuation prompt
              yield {
                type: "warning",
                message:
                  "Provider returned an empty response — asking it to continue…",
                visible: false,
              };
              // Intentionally do not append an empty assistant turn or retry
              // nudge to history. The next request receives it ephemerally.
              pendingEmptyResponseNudge = true;
            }
            session.status = "streaming";
            continue;
          }

          pendingEmptyResponseNudge = false;

          // Last resort: try auto-condensing and retrying once — this resets
          // the context and gives the model a fresh start. Only attempt once
          // to avoid an infinite condense → empty → condense loop.
          if (
            !emptyResponseCondenseAttempted &&
            !signal.aborted &&
            session.autoCondense
          ) {
            emptyResponseCondenseAttempted = true;
            yield {
              type: "warning",
              message:
                "Empty responses persisted — condensing conversation and retrying…",
            };
            const condensed = yield* this.condenseSession(
              session,
              true,
              provider,
              preservedContext,
              activeModel,
              {
                isBackground: opts?.isBackground,
                signal,
                onProviderAdmissionPhase: opts?.onProviderAdmissionPhase,
                tools: rawTools,
                automaticMemoryContext: opts?.automaticMemoryContext,
                hookRuntime: opts?.hookRuntime,
                hookTurnId: opts?.hookTurnId,
                trigger: "empty_response",
              },
            );
            if (signal.aborted) break;
            if (condensed) {
              retainedToolResults.clear();
              emptyResponseRetryCount = 0;
              continue;
            }
          }

          yield {
            type: "error",
            error: `Provider returned empty responses ${MAX_EMPTY_RESPONSE_RETRIES + 1} times in a row. Please retry.`,
            retryable: true,
            actions: { condense: true },
          };
          return;
        }

        emptyResponseRetryCount = 0;
        pendingEmptyResponseNudge = false;

        // Extract tool_use blocks
        const toolUseBlocks = contentBlocks.filter(
          (b): b is ToolUseBlock => b.type === "tool_use",
        );

        if (toolUseBlocks.length === 0) {
          appendCommittedAssistantMessage();
          opts?.onAssistantTurnCommitted?.();

          const maxFinalStatusNudgeAttempts = isBackgroundReview
            ? MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS
            : 1;
          const canNudgeFinalStatus =
            !finalMarkerApplied &&
            finalStatusNudgeAttempts < maxFinalStatusNudgeAttempts &&
            (isBackgroundReview || !hasPendingTodos(currentTodos)) &&
            !session.hasPendingInterjections &&
            !session.hasQueuedUiMessages &&
            rawTools?.some((tool) => tool.name === "set_task_status") === true;
          if (canNudgeFinalStatus) {
            finalStatusNudgeAttempts++;
            pendingFinalStatusNudge = true;
            session.status = "streaming";
            this.log?.(
              backgroundExpectedResult === "review_findings"
                ? `[agent] structured review finalization requested (${finalStatusNudgeAttempts}/${MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS})`
                : "[agent] final-status nudge: natural stop without set_task_status",
            );
            continue;
          }
          if (finalStatusNudgeAttempts > 0 && !finalMarkerApplied) {
            this.log?.(
              backgroundExpectedResult === "review_findings"
                ? "[agent] structured review finalization exhausted: accepting incomplete expected result"
                : "[agent] final-status nudge ignored: accepting unmarked turn",
            );
          }
          break;
        }

        if (!this.toolRuntime) {
          // No dispatch runtime — append and finish without executing tools.
          appendCommittedAssistantMessage();
          opts?.onAssistantTurnCommitted?.();
          break;
        }

        // Structured-review finalization is packaging, not additional review
        // work, so its sole status call remains available after the work budget.
        const dispatchableToolCount = toolUseBlocks.filter(
          (b) =>
            b.name !== TODO_TOOL_NAME &&
            (!isBackgroundReview || b.name !== "set_task_status"),
        ).length;
        const toolCallReservation =
          dispatchableToolCount > 0
            ? toolCallBudget.tryReserve(dispatchableToolCount)
            : undefined;
        if (toolCallReservation && !toolCallReservation.ok) {
          wrapUpAttempts++;
          if (wrapUpAttempts > MAX_WRAP_UP_ATTEMPTS) {
            appendCommittedAssistantMessage();
            opts?.onAssistantTurnCommitted?.();
            yield {
              type: "warning",
              message: `Background agent exceeded ${MAX_WRAP_UP_ATTEMPTS} wrap-up attempts. Force-stopping.`,
            };
            break;
          }
          appendCommittedAssistantMessage();
          session.appendToolResults(
            toolUseBlocks.map((b) => ({
              type: "tool_result" as const,
              tool_use_id: b.id,
              content:
                "[Tool call budget exceeded — tool not executed. Deliver your findings now with the information you have.]",
            })),
          );
          opts?.onAssistantTurnCommitted?.();
          yield {
            type: "warning",
            message: `Background agent tool call limit reached (${maxToolCalls}). Requesting wrap-up.`,
          };
          continue;
        }

        // The response and its budget checks are now committed. Publish only
        // tool calls that will actually dispatch; provisional calls from
        // failed/retried streams and calls refused at a hard limit never reach
        // UI or background budget accounting.
        if (
          opts?.onPendingToolTurn &&
          toolUseBlocks.some((block) => block.name !== TODO_TOOL_NAME)
        ) {
          await opts.onPendingToolTurn(
            structuredClone(committedAssistantMessage as AgentMessage),
          );
        }
        // Arm recovery for the turn's ask_user call even when the model issued
        // sibling tool calls in parallel — the whole turn lives only in memory
        // until every tool resolves, so a reload while the question is pending
        // would otherwise lose it. Recovery replay substitutes synthetic
        // results for the sibling calls.
        const askUserBlocks = toolUseBlocks.filter(
          (block) => block.name === "ask_user",
        );
        const pendingQuestionRecovery =
          !opts?.isBackground && askUserBlocks.length === 1
            ? {
                schemaVersion: 1 as const,
                assistantContent: structuredClone(contentBlocks),
                toolUseId: askUserBlocks[0]!.id,
                toolName: "ask_user" as const,
                toolInput: structuredClone(
                  askUserBlocks[0]!.input as Record<string, unknown>,
                ),
              }
            : undefined;

        // Session-scoped tool context: use session.id so that per-session approvals
        // (MCP, command, write) are isolated between foreground chat sessions rather
        // than shared via the static "agent" synthetic ID.
        const sessionToolContext: AgentToolExecutionContext = {
          sessionId: session.id,
          mode: session.agentMode.slug,
          toolProfile: opts?.toolProfile,
          availableToolNames: new Set(rawTools?.map((tool) => tool.name) ?? []),
          modeAllowedToolNames,
          mcpServerScope,
          nativeToolDisclosure,
          skillAllowedTools: requestSkillAllowedTools,
          skillAuthority: requestSkillAuthority,
          toolCallBudget,
          composeEnabled:
            opts?.composeEnabled === true &&
            !opts?.isBackground &&
            opts?.toolProfile === undefined,
          commandExecutionPolicy:
            session.agentMode.toolGroups.includes("read-only-command") ||
            opts?.toolProfile === "review" ||
            opts?.toolProfile === "readonly-research"
              ? "read-only"
              : undefined,
          pendingQuestionRecovery,
          retainToolResultArtifact: ({ content, extension, signal }) =>
            toolResultArtifactManager.writeText(content, extension, signal),
          onFinalStatus: (marker) => {
            pendingFinalMarker = marker;
          },
          backgroundExpectedResult:
            backgroundExpectedResult === "text" ||
            backgroundExpectedResult === "review_findings" ||
            backgroundExpectedResult === "patch" ||
            backgroundExpectedResult === "verification"
              ? backgroundExpectedResult
              : undefined,
          onCompleteTodos: () => {
            currentTodos = completeTodos(currentTodos);
            pendingCompletedTodoUpdate = currentTodos;
            return currentTodos;
          },
          getSessionTranscript: () =>
            buildSessionTranscriptSnapshot(session.getAllMessages()),
          getHandoffSourceTranscript: opts?.getHandoffSourceTranscript,
          hookRuntime: opts?.hookRuntime,
          hookTurnId: opts?.hookTurnId,
          hookModel: session.model,
          hookCwd: session.requireProjectRoot(),
          // Number image_N ids over the stored history so they stay fixed
          // when condensing hides older messages; the condense summary lists
          // the hidden IDs and the next ID so the model's count stays aligned.
          // Reverting truncates stored history, dropping discarded images.
          getSessionImages: () =>
            collectStoredSessionImages(session.getAllMessages()),
        };
        const resolvedToolUseBlocks: ResolvedToolUseBlock[] = toolUseBlocks.map(
          (block) => {
            const providerInput = block.input as Record<string, unknown>;
            const resolved: ResolvedAgentToolCall =
              this.toolRuntime?.resolveToolCall?.({
                name: block.name,
                input: providerInput,
                context: sessionToolContext,
              }) ?? {
                providerName: block.name,
                providerInput,
                canonicalName: block.name,
                canonicalInput: providerInput,
                route: "direct",
              };
            return {
              ...block,
              name: resolved.canonicalName,
              input: resolved.canonicalInput,
              providerName: block.name,
              providerInput,
            };
          },
        );
        for (const block of resolvedToolUseBlocks) {
          session.currentTool = block.name;
          yield {
            type: "tool_start",
            toolCallId: block.id,
            toolName: block.name,
            ...(structuredReviewFinalization ? { finalizationOnly: true } : {}),
            input: block.input,
          };
          if (block.providerName === block.name) {
            for (const partialJson of pendingToolInputDeltas.get(block.id) ??
              []) {
              yield {
                type: "tool_input_delta",
                toolCallId: block.id,
                partialJson,
              };
            }
          }
        }

        // Execute tools (parallel for read-only, sequential for write)
        session.status = "tool_executing";

        // Separate internal tools (todo_write) from dispatch tools
        const internalResults: ToolCallResult[] = [];
        const dispatchBlocks: ResolvedToolUseBlock[] = [];
        for (const block of resolvedToolUseBlocks) {
          if (block.name === TODO_TOOL_NAME) {
            const start = Date.now();
            let internalObservation: ToolResult | undefined;
            try {
              const preHook = opts?.hookRuntime
                ? await opts.hookRuntime.preToolUse(
                    {
                      session_id: session.id,
                      turn_id: opts.hookTurnId ?? "",
                      transcript_path: null,
                      cwd: session.requireProjectRoot(),
                      hook_event_name: "PreToolUse",
                      model: session.model,
                      permission_mode: "default",
                      tool_name: block.name,
                      tool_input: block.input,
                      tool_use_id: block.id,
                    },
                    block.name,
                    signal,
                  )
                : undefined;
              if (preHook?.preToolUse?.decision === "deny") {
                internalObservation = {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ status: "rejected" }),
                    },
                  ],
                };
                internalResults.push({
                  tool_use_id: block.id,
                  toolName: block.name,
                  result: {
                    content: [
                      {
                        type: "text",
                        text:
                          preHook.preToolUse.reason ??
                          "todo_write was blocked by a PreToolUse hook.",
                      },
                    ],
                  },
                  durationMs: Date.now() - start,
                });
                continue;
              }
              const todoInput =
                preHook?.preToolUse?.updatedInput &&
                typeof preHook.preToolUse.updatedInput === "object"
                  ? (preHook.preToolUse
                      .updatedInput as unknown as TodoToolInput)
                  : (block.input as unknown as TodoToolInput);
              const { content, todos } = handleTodoWrite(todoInput);
              internalResults.push({
                tool_use_id: block.id,
                toolName: block.name,
                result: {
                  content: [
                    {
                      type: "text",
                      text:
                        typeof content === "string"
                          ? content
                          : JSON.stringify(content),
                    },
                  ],
                },
                durationMs: Date.now() - start,
              });
              internalObservation =
                internalResults[internalResults.length - 1]!.result;
              currentTodos = todos;
              yield { type: "todo_update" as const, todos };
              if (opts?.hookRuntime) {
                await opts.hookRuntime.postToolUse(
                  {
                    session_id: session.id,
                    turn_id: opts.hookTurnId ?? "",
                    transcript_path: null,
                    cwd: session.requireProjectRoot(),
                    hook_event_name: "PostToolUse",
                    model: session.model,
                    permission_mode: "default",
                    tool_name: block.name,
                    tool_input: todoInput as unknown as Record<string, unknown>,
                    tool_response: { content, todos },
                    tool_use_id: block.id,
                  },
                  block.name,
                  signal,
                );
              }
            } finally {
              try {
                this.toolRuntime?.observeInternalTool?.(
                  {
                    name: block.name,
                    input: block.input as Record<string, unknown>,
                    context: { ...sessionToolContext, toolCallId: block.id },
                  },
                  internalObservation,
                  Date.now() - start,
                );
              } catch {
                // Internal tools retain their behavior when telemetry is unavailable.
              }
            }
          } else {
            dispatchBlocks.push(block);
          }
        }

        const toolUseBlocksById = new Map(
          resolvedToolUseBlocks.map((block) => [block.id, block]),
        );

        // Internal tools (todo_write) complete synchronously above, so emit
        // their completion events now rather than after sibling dispatch tools
        // settle. Otherwise the UI keeps showing todo_write as running until
        // every parallel call (e.g. a long execute_command) finishes.
        for (const tr of internalResults) {
          const toolUseBlock = toolUseBlocksById.get(tr.tool_use_id);
          yield {
            type: "tool_result" as const,
            toolCallId: tr.tool_use_id,
            toolName: tr.toolName,
            result: tr.result.content,
            durationMs: tr.durationMs,
            input: toolUseBlock?.input,
            humanQuestionAnswer: tr.humanQuestionAnswer,
            mcpApprovalPromotion: tr.mcpApprovalPromotion,
            authorizationAudit: tr.authorizationAudit,
          };
        }

        let dispatchResults: ToolCallResult[] = [];
        if (dispatchBlocks.length > 0) {
          const toolExecutionStartedAt = Date.now();
          const dispatchEvents: AgentEvent[] = [];
          let wakeDispatchEvents: (() => void) | undefined;
          const waitForDispatchEvent = () =>
            new Promise<void>((resolve) => {
              wakeDispatchEvents = resolve;
            });
          const pushDispatchEvent = (event: AgentEvent) => {
            dispatchEvents.push(event);
            const wake = wakeDispatchEvents;
            wakeDispatchEvents = undefined;
            wake?.();
          };
          const settledToolCallIds = new Set<string>();
          // Progress is display-only and latest-wins: drop it after the tool
          // settles, and coalesce updates the consumer has not yet drained so
          // a chatty server cannot flood the event stream.
          const pushToolProgress = (
            progress: Omit<
              Extract<AgentEvent, { type: "tool_progress" }>,
              "type"
            >,
          ) => {
            if (settledToolCallIds.has(progress.toolCallId)) return;
            const event: AgentEvent = { type: "tool_progress", ...progress };
            const pendingIndex = dispatchEvents.findIndex(
              (pending) =>
                pending.type === "tool_progress" &&
                pending.toolCallId === progress.toolCallId,
            );
            if (pendingIndex >= 0) {
              dispatchEvents[pendingIndex] = event;
              return;
            }
            pushDispatchEvent(event);
          };

          const dispatchPromise = this.executeToolCalls(
            dispatchBlocks,
            signal,
            {
              ...sessionToolContext,
              onToolProgress: pushToolProgress,
              onNestedToolStart: (nested) =>
                pushDispatchEvent({
                  type: "tool_start",
                  toolCallId: nested.toolCallId,
                  toolName: nested.toolName,
                  parentCallId: nested.parentCallId,
                  input: nested.input,
                }),
              onNestedToolComplete: (nested) =>
                pushDispatchEvent({
                  type: "tool_result",
                  toolCallId: nested.toolCallId,
                  toolName: nested.toolName,
                  parentCallId: nested.parentCallId,
                  result: nested.result.content,
                  durationMs: nested.durationMs,
                  input: nested.input,
                }),
            },
            session,
            (tr) => {
              const toolUseBlock = toolUseBlocksById.get(tr.tool_use_id);
              settledToolCallIds.add(tr.tool_use_id);
              pushDispatchEvent({
                type: "tool_result" as const,
                toolCallId: tr.tool_use_id,
                toolName: tr.toolName,
                result: tr.result.content,
                durationMs: tr.durationMs,
                input: toolUseBlock?.input,
                humanQuestionAnswer: tr.humanQuestionAnswer,
                mcpApprovalPromotion: tr.mcpApprovalPromotion,
                authorizationAudit: tr.authorizationAudit,
                composeTrace: tr.composeTrace,
                mcpInteractions: tr.mcpInteractions,
              });
              if (
                tr.toolName === "set_task_status" &&
                pendingCompletedTodoUpdate
              ) {
                pushDispatchEvent({
                  type: "todo_update" as const,
                  todos: pendingCompletedTodoUpdate,
                });
                pendingCompletedTodoUpdate = null;
              }
            },
          );

          const dispatchDonePromise = dispatchPromise.then((results) => ({
            done: true as const,
            aborted: false,
            results,
          }));
          const abortPromise = new Promise<{
            done: true;
            aborted: true;
            results: ToolCallResult[];
          }>((resolve) => {
            if (signal.aborted) {
              resolve({ done: true, aborted: true, results: [] });
              return;
            }
            signal.addEventListener(
              "abort",
              () => resolve({ done: true, aborted: true, results: [] }),
              { once: true },
            );
          });
          let dispatchDone = false;

          while (!dispatchDone || dispatchEvents.length > 0) {
            if (signal.aborted) {
              dispatchEvents.length = 0;
              dispatchDone = true;
              break;
            }
            if (dispatchEvents.length === 0 && !dispatchDone) {
              const raced = await Promise.race([
                dispatchDonePromise,
                abortPromise,
                waitForDispatchEvent().then(() => ({
                  done: false as const,
                  aborted: false,
                })),
              ]);
              if (raced.done) {
                if (!raced.aborted) {
                  dispatchResults = raced.results;
                }
                dispatchDone = true;
              }
            }

            while (dispatchEvents.length > 0) {
              if (signal.aborted) {
                dispatchEvents.length = 0;
                break;
              }
              yield dispatchEvents.shift()!;
            }
          }
          logTiming(
            "tool execution",
            toolExecutionStartedAt,
            `dispatch=${dispatchBlocks.length} internal=${internalResults.length}`,
          );
        }

        if (signal.aborted) break;

        // Merge results back in original order
        const internalResultsById = new Map(
          internalResults.map((result) => [result.tool_use_id, result]),
        );
        const dispatchResultsById = new Map(
          dispatchResults.map((result) => [result.tool_use_id, result]),
        );
        const toolResults = toolUseBlocks.map((block) => {
          const internal = internalResultsById.get(block.id);
          if (internal) return internal;
          return dispatchResultsById.get(block.id)!;
        });

        // Finalize retained history before the atomic assistant/tool-result commit
        // so artifact I/O can never leave orphaned tool_use blocks in the session.
        const toolResultContents: CoreModelToolResultBlock["content"][] = [];
        for (const tr of toolResults) {
          const canonicalContent =
            tr.historyContent ??
            toolResultToContent(
              tr.result,
              tr.tool_use_id,
              tr.budgetToolName ?? tr.toolName,
            );
          tr.historyContent = await retainToolResultHistoryContent(
            tr.result,
            canonicalContent,
            tr.tool_use_id,
            tr.toolName,
            toolResultArtifactManager,
            retainedToolResults,
          );
          toolResultContents.push(tr.historyContent);
        }

        // One-shot pre-condense notice, persisted with these tool results so
        // it stays in the cached prefix and drops out when history condenses.
        if (toolResultContents.length > 0 && session.autoCondense) {
          const budget = getCondenseBudgetSnapshot(
            session,
            provider,
            activeModel,
          );
          const projectedTokens =
            budget.usedTokens +
            toolResultContents.reduce(
              (sum, content) =>
                sum +
                measureToolResultContentForAttribution(content).estimatedTokens,
              0,
            );
          if (
            shouldIssuePreCondenseNudge({
              autoCondense: session.autoCondense,
              hasPriorUsage: session.lastInputTokens > 0,
              projectedTokens,
              softThresholdBudget: budget.softThresholdBudget,
              alreadyIssued: hasPreCondenseNudge(session.getMessages()),
            })
          ) {
            const lastIndex = toolResultContents.length - 1;
            const nudged = appendPreCondenseNudge(
              toolResultContents[lastIndex]!,
              buildPreCondenseNudgeText(budget.softThresholdBudget),
            );
            toolResultContents[lastIndex] = nudged;
            toolResults[lastIndex]!.historyContent = nudged;
            this.log?.(
              `[agent] pre-condense notice issued at ~${projectedTokens} of ${budget.softThresholdBudget} tokens`,
            );
          }
        }

        if (pendingFinalMarker?.source === "tool") {
          pendingFinalMarker = await attachWorkSummary(
            session,
            pendingFinalMarker,
            this.log,
          );
          if (session.askStartedAt !== undefined) {
            pendingFinalMarker = {
              ...pendingFinalMarker,
              elapsedMs: Math.max(0, Date.now() - session.askStartedAt),
            };
          }
        }
        // Append assistant turn + tool results atomically — no async gap between
        // them so the session is never left with orphaned tool_use blocks.
        const finalMarkerForTurn = pendingFinalMarker;
        appendCommittedAssistantMessage();
        if (finalMarkerForTurn) {
          session.applyFinalMarker(finalMarkerForTurn);
          finalMarkerApplied = true;
          if (finalStatusNudgeAttempts > 0) {
            this.log?.(
              backgroundExpectedResult === "review_findings"
                ? "[agent] structured review finalization recovered with set_task_status"
                : "[agent] final-status nudge recovered with set_task_status",
            );
          }
          yield { type: "final_marker", marker: finalMarkerForTurn };
          pendingFinalMarker = null;
        }
        session.appendToolResults(
          toolResults.map((tr, index) => ({
            type: "tool_result" as const,
            tool_use_id: tr.tool_use_id,
            content: toolResultContents[index]!,
            humanQuestionAnswer: tr.humanQuestionAnswer,
            mcpApprovalPromotion: tr.mcpApprovalPromotion,
            authorizationAudit: tr.authorizationAudit,
            composeTrace: tr.composeTrace,
            mcpInteractions: tr.mcpInteractions,
          })),
        );
        opts?.onAssistantTurnCommitted?.();

        // Feed estimated token size of tool results to the running accumulator,
        // attributed per tool so jump telemetry can name the contributors.
        toolResults.forEach((tr, index) => {
          const measurement = measureToolResultContentForAttribution(
            toolResultContents[index]!,
          );
          session.addToolResultContextAttribution(
            tr.tool_use_id,
            tr.toolName,
            measurement.retainedContent,
            measurement.estimatedTokens,
          );
        });

        const successfulModeSwitch = toolResults.find((tr) =>
          getSuccessfulModeSwitch(tr),
        );
        const successfulFinalMarker = toolResults.some(
          (tr) => tr.toolName === "set_task_status" && finalMarkerForTurn,
        );
        // A queued interjection takes priority over ending the turn: fall
        // through to the drain below so the user's message is injected and the
        // model responds to it, instead of stopping at set_task_status.
        if (
          successfulFinalMarker &&
          (signal.aborted || !session.hasPendingInterjections)
        ) {
          break;
        }
        if (
          isBackgroundReview &&
          !successfulFinalMarker &&
          (structuredReviewFinalization ||
            toolUseBlocks.some((block) => block.name === "set_task_status"))
        ) {
          if (
            finalStatusNudgeAttempts <
            MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS
          ) {
            finalStatusNudgeAttempts++;
            pendingFinalStatusNudge = true;
            session.status = "streaming";
            this.log?.(
              `[agent] structured review finalization rejected; retrying (${finalStatusNudgeAttempts}/${MAX_STRUCTURED_REVIEW_FINALIZATION_ATTEMPTS})`,
            );
            continue;
          }
          this.log?.(
            "[agent] structured review finalization exhausted after invalid set_task_status results",
          );
          break;
        }
        if (successfulModeSwitch) {
          // Enforce a hard boundary: after a successful mode switch, stop this turn
          // before another provider round-trip under the previous request contract.
          break;
        }

        // Post-batch condense check: tool results added estimated tokens to the
        // session accumulator above. Check if we've crossed the threshold.
        if (
          !signal.aborted &&
          session.modelSelectionRevision === requestModelSelectionRevision &&
          isOverCondenseThresholdInternal(session, provider, activeModel)
        ) {
          const condensed = yield* this.condenseSession(
            session,
            true,
            provider,
            preservedContext,
            activeModel,
            {
              isBackground: opts?.isBackground,
              signal,
              onProviderAdmissionPhase: opts?.onProviderAdmissionPhase,
              tools: rawTools,
              automaticMemoryContext: opts?.automaticMemoryContext,
              hookRuntime: opts?.hookRuntime,
              hookTurnId: opts?.hookTurnId,
              trigger: "threshold",
            },
          );
          if (condensed) retainedToolResults.clear();
        } else if (
          !signal.aborted &&
          session.modelSelectionRevision === requestModelSelectionRevision
        ) {
          this.armCondensePreparation(
            session,
            provider,
            activeModel,
            preservedContext,
          );
        }

        // Inject any pending user interjections between tool batches,
        // draining FIFO so multiple queued messages all land at this break.
        // The next loop iteration rebuilds request authority from the result.
        if (!signal.aborted) {
          const admitted = yield* this.admitPendingInterjections(
            session,
            opts?.explicitSkillAdmission,
            signal,
            resolveQueuedAttachments,
            () => {
              codexTurnState.dispose();
              codexTurnState = new CodexTurnState();
            },
          );
          if (admitted === "failed") return;
        }

        session.status = "streaming";
      }
    } catch (err: unknown) {
      if (signal.aborted) return;
      // Retryable errors are handled inside the loop with auto-retry.
      // Anything reaching here is non-retryable or exhausted all retries.
      // Auth and exhausted transient errors are marked retryable so the UI can
      // always offer a sensible retry path.
      const errorMessage = buildErrorMessage(err);
      const isAuth = err instanceof AuthenticationError || isAuthError(err);
      const retryable =
        !isNonReplayableResponsesError(err) &&
        (isAuth ||
          getAgentRetryDecision(err).retryable ||
          hasAgentRetryableErrorFlag(err));
      const code = getAgentErrorCode(err);
      const actions = getAgentErrorActions(err);
      yield {
        type: "error",
        error: errorMessage,
        retryable,
        code,
        actions,
      };
      return;
    } finally {
      codexTurnState.dispose();
      session.status = "idle";
    }

    // Don't emit done if aborted — ChatViewProvider already posted agentDone on stop,
    // and a second done event could interrupt a new run that's already in progress.
    if (signal.aborted) return;

    yield {
      type: "done",
      totalInputTokens: session.totalInputTokens,
      totalOutputTokens: session.totalOutputTokens,
      totalCacheReadTokens: session.totalCacheReadTokens,
      totalCacheCreationTokens: session.totalCacheCreationTokens,
    };
  }

  /**
   * Admit the whole pending interjection FIFO as one batch. Explicit skill
   * selections are staged first without consuming anything; on failure the
   * batch stays pending and the run stops before another provider request.
   * The final recheck, consumption, message admission and activation commit
   * run synchronously so no stale or partial batch can be admitted.
   */
  private async *admitPendingInterjections(
    session: AgentSession,
    admission: ExplicitSkillAdmission | undefined,
    signal: AbortSignal,
    resolveQueuedAttachments: (
      text: string,
      attachments?: string[],
    ) => Promise<{
      text: string;
      images: Array<{ name: string; mimeType: string; base64: string }>;
      documents: Array<{ name: string; mimeType: string; base64: string }>;
    }>,
    onAdmitted: () => void,
  ): AsyncGenerator<AgentEvent, "none" | "admitted" | "failed"> {
    const staged = session.peekPendingInterjections();
    if (staged.length === 0) return "none";
    const failed = (failure: SkillSelectionFailure): AgentEvent[] => [
      {
        type: "skill_selection_failed",
        failure,
        queueIds: staged
          .filter((entry) => entry.origin || entry.skillSelection)
          .map((entry) => entry.queueId),
      },
      {
        type: "error",
        error: failure.message,
        retryable: false,
        code: failure.code,
      },
    ];

    if (!staged.some((entry) => entry.skillSelection)) {
      // No selection: preserve per-message admission and event ordering.
      for (
        let interjection = session.consumePendingInterjection();
        interjection !== null;
        interjection = session.consumePendingInterjection()
      ) {
        const resolved = await resolveQueuedAttachments(
          interjection.text,
          interjection.attachments,
        );
        const images = [...(interjection.images ?? []), ...resolved.images];
        const documents = [
          ...(interjection.documents ?? []),
          ...resolved.documents,
        ];
        onAdmitted();
        session.addUserMessage(resolved.text, {
          displayText: interjection.displayText,
          coordination: interjection.coordination,
          origin: interjection.origin,
          isSlashCommand: interjection.isSlashCommand === true,
          slashCommandLabel: interjection.slashCommandLabel,
          images: images.length > 0 ? images : undefined,
          documents: documents.length > 0 ? documents : undefined,
        });
        yield {
          type: "user_interjection" as const,
          text: interjection.text,
          queueId: interjection.queueId,
          displayText: interjection.displayText,
          coordination: interjection.coordination,
          isSlashCommand: interjection.isSlashCommand === true,
          slashCommandLabel: interjection.slashCommandLabel,
          images: images.length > 0 ? images : undefined,
          documents: documents.length > 0 ? documents : undefined,
        };
      }
      return "admitted";
    }

    let preparedEntries: PreparedSkillAdmissionEntry[];
    if (!admission) {
      const selection = staged.find(
        (entry) => entry.skillSelection,
      )!.skillSelection!;
      yield* failed({
        code: "skill_selection_unavailable",
        message:
          "Explicit skill activation is not available in this session. Your message was not sent.",
        skillId: selection.skillId,
        selectedRevision: selection.skillRevision,
      });
      return "failed";
    }
    try {
      preparedEntries = await admission.prepareBatch(
        staged.map((entry) => ({
          text: entry.text,
          selection: entry.skillSelection,
          runUserPromptSubmit: Boolean(entry.origin),
        })),
        signal,
      );
    } catch (error) {
      if (!isSkillSelectionError(error)) throw error;
      if (signal.aborted) return "none";
      yield* failed(error.failure);
      return "failed";
    }
    const resolvedEntries: Array<
      Awaited<ReturnType<typeof resolveQueuedAttachments>>
    > = [];
    for (const entry of staged) {
      resolvedEntries.push(
        await resolveQueuedAttachments(entry.text, entry.attachments),
      );
    }
    if (signal.aborted) return "none";
    const prospectiveMessages: AgentMessage[] = staged.map((entry, index) => ({
      role: "user",
      content: skillAdmissionMessageText(
        resolvedEntries[index]!.text,
        preparedEntries[index],
      ),
      media: {
        images: [...(entry.images ?? []), ...resolvedEntries[index]!.images],
        documents: [
          ...(entry.documents ?? []),
          ...resolvedEntries[index]!.documents,
        ],
      },
      skillContext: preparedEntries[index]?.prepared
        ? [preparedEntries[index]!.prepared!.context]
        : undefined,
    }));
    if (
      this.getSkillBatchContextLedger(session, prospectiveMessages)
        .overflowTokens > 0 &&
      session.autoCondense
    ) {
      yield* this.condenseSession(
        session,
        true,
        undefined,
        undefined,
        undefined,
        { trigger: "interjection_overflow" },
      );
      if (signal.aborted) return "none";
    }
    if (
      this.getSkillBatchContextLedger(session, prospectiveMessages)
        .overflowTokens > 0
    ) {
      const selected = preparedEntries.find(
        (entry) => entry.prepared,
      )!.prepared!;
      yield* failed({
        code: "skill_selection_too_large",
        message:
          "The complete selected skill instructions and message batch do not fit this model's context. Your messages remain queued.",
        skillId: selected.selection.skillId,
        selectedRevision: selected.selection.skillRevision,
        skillName: selected.context.skillName,
      });
      return "failed";
    }

    // --- Synchronous commit: no await from here until the events. ---
    const prepared = preparedEntries.map((entry) => entry.prepared);
    const drift = verifyPreparedSkillSelections(
      session.getAdvertisedSkills(),
      prepared,
    );
    if (drift) {
      yield* failed(drift);
      return "failed";
    }
    // An edit, removal or new arrival at the head during staging means the
    // prepared intent is stale; leave everything for the next drain.
    if (!session.consumePendingInterjectionBatch(staged)) return "none";
    const events: AgentEvent[] = [];
    staged.forEach((interjection, index) => {
      const resolved = resolvedEntries[index]!;
      const entry = preparedEntries[index]!;
      const contexts = entry.prepared ? [entry.prepared.context] : undefined;
      const images = [...(interjection.images ?? []), ...resolved.images];
      const documents = [
        ...(interjection.documents ?? []),
        ...resolved.documents,
      ];
      const text = skillAdmissionMessageText(resolved.text, entry);
      onAdmitted();
      session.addUserMessage(text, {
        displayText:
          interjection.displayText ??
          (text !== interjection.text ? interjection.text : undefined),
        coordination: interjection.coordination,
        origin: interjection.origin,
        isSlashCommand: interjection.isSlashCommand === true,
        slashCommandLabel: interjection.slashCommandLabel,
        images: images.length > 0 ? images : undefined,
        documents: documents.length > 0 ? documents : undefined,
        skillContext: contexts,
      });
      events.push({
        type: "user_interjection" as const,
        text: interjection.text,
        queueId: interjection.queueId,
        displayText: interjection.displayText,
        coordination: interjection.coordination,
        isSlashCommand: interjection.isSlashCommand === true,
        slashCommandLabel: interjection.slashCommandLabel,
        images: images.length > 0 ? images : undefined,
        documents: documents.length > 0 ? documents : undefined,
        ...(contexts
          ? { skillActivations: contexts.map(toExplicitSkillActivationView) }
          : {}),
      });
    });
    // Commit after the last per-message reset so the batch intersects.
    for (const entry of prepared) {
      if (entry && !session.trackLoadedSkill(entry.activation)) {
        throw new Error(
          `Verified skill ${entry.activation.name} could not be activated`,
        );
      }
    }
    for (const event of events) yield event;
    return "admitted";
  }

  /**
   * Execute tool calls with parallel read-only and sequential write strategy.
   * Results are returned in the same order as the original tool_use blocks.
   */
  /**
   * Returns true if the session's estimated context usage exceeds the
   * auto-condense threshold. Uses session.estimatedTotalUsed which includes
   * accumulated estimates for content added since the last API response.
   */
  /** Measure the complete prospective request before selected input is admitted. */
  getSkillBatchContextLedger(
    session: AgentSession,
    stagedMessages: AgentMessage[],
  ): Readonly<ContextLedgerSnapshot> {
    const provider = this.registry.resolveProvider(session.model);
    const messages = [...session.getMessages(), ...stagedMessages];
    const insertions = session.buildModeInstructionInsertions?.(messages) ?? [];
    const apiMessages = buildProviderMessages(messages, insertions);
    // New input resets old active policy; only staged contexts need carrying.
    injectExplicitSkillContext(apiMessages, messages, [], () => false);
    const tools = this.toolRuntime
      ? createNativeToolDisclosureSnapshot([
          ...this.toolRuntime.listTools({
            mode: buildUnionAgentMode([...BUILT_IN_MODES, session.agentMode]),
            mcpToolDefs: session.mcpToolDisclosure?.inlineTools ?? [],
          }),
          todoTool,
        ]).inlineTools
      : undefined;
    return buildRequestContextLedger(
      session,
      provider.getCapabilities(session.model),
      estimateProviderMessageTokens(apiMessages),
      estimateProviderMessageTokens(
        insertions.map((insertion) => ({
          role: "user",
          content: insertion.blockText,
        })),
      ),
      buildToolContextBreakdown(tools ? [...tools] : undefined).estimatedTokens,
      0,
    );
  }

  /**
   * Start summarizing a transcript snapshot in the background once usage is
   * within the prepare lead of the auto-condense threshold. The threshold
   * condense reuses it when still valid (see condensePreparation.ts). Never
   * throws: preparation is an optimization, not part of the turn.
   */
  private armCondensePreparation(
    session: AgentSession,
    provider: ModelProvider,
    activeModel: string,
    preservedContext: PreservedRuntimeContext | undefined,
    projectedLedger?: Readonly<ContextLedgerSnapshot>,
  ): void {
    try {
      if (
        !session.autoCondense ||
        !session.backgroundCondense ||
        session.lastInputTokens === 0 ||
        hasUnansweredUserTurn(session)
      ) {
        return;
      }
      const budget = getCondenseBudgetSnapshot(
        session,
        provider,
        activeModel,
        projectedLedger,
      );
      if (budget.triggerReason !== null) return;
      const applyTokens = Math.min(
        budget.softThresholdBudget,
        budget.hardBudget,
      );
      const prepareTokens = getPrepareThresholdTokens(
        applyTokens,
        budget.maxInputTokens,
      );
      if (budget.usedTokens < prepareTokens) return;
      // The summary holds a provider slot until it finishes and is never
      // preempted. Leave at least one slot free so it cannot delay the
      // user's next request (for example with provider.maxConcurrentRequests=1).
      if (this.registry.requestScheduler.availableCapacity(provider.id) < 2) {
        return;
      }

      const systemPrompt = session.requestSystemPrompt;
      const filesRead = [...session.filesRead];
      const composeFilesRead = [...session.composeFilesRead];
      const cwd = session.requireProjectRoot();
      const prevInputTokens = session.lastInputTokens;
      const started = getCondensePreparation(session).arm({
        messages: session.getAllMessages(),
        providerId: provider.id,
        model: activeModel,
        usedTokens: budget.usedTokens,
        start: async (snapshot, signal) => {
          // Background, not maintenance: maintenance waits for a fully idle
          // provider, which a busy session rarely has before the threshold.
          const permit = await this.registry.requestScheduler.acquire(
            provider.id,
            "background",
            signal,
          );
          try {
            return await summarizeConversation(
              {
                messages: snapshot,
                provider,
                activeModel,
                systemPrompt,
                isAutomatic: true,
                filesRead,
                composeFilesRead,
                cwd,
                preservedContext,
                signal,
              },
              prevInputTokens,
            );
          } finally {
            permit.release();
          }
        },
      });
      if (started) {
        this.log?.(
          `[condense] preparing summary in background at ${budget.usedTokens} tokens (prepare=${prepareTokens}, apply=${applyTokens})`,
        );
      }
    } catch (err) {
      this.log?.(
        `[condense] background preparation skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  isOverCondenseThreshold(
    session: AgentSession,
    provider?: ModelProvider,
  ): boolean {
    const resolvedProvider =
      provider ?? this.registry.tryResolveProvider(session.model);
    if (!resolvedProvider) return false;
    return isOverCondenseThresholdInternal(session, resolvedProvider);
  }

  private async executeToolCalls(
    calls: ResolvedToolUseBlock[],
    signal: AbortSignal,
    ctx: AgentToolExecutionContext,
    session: AgentSession,
    onToolComplete?: (result: ToolCallResult) => void,
  ): Promise<Array<ToolCallResult>> {
    const batchSkillAllowedTools = ctx.skillAllowedTools;
    const resultSlots = Array.from<ToolCallResult | null>({
      length: calls.length,
    }).fill(null);

    const tracker = this.toolRuntime?.getToolCallTracker?.();
    const trackedCalls = new Map<
      string,
      {
        trackerCtx: unknown;
        forcePromise: Promise<ToolResult>;
        forceResolve: (result: ToolResult) => void;
        controller: AbortController;
      }
    >();

    for (const call of calls) {
      let forceResolve!: (result: ToolResult) => void;
      const forcePromise = new Promise<ToolResult>((resolve) => {
        forceResolve = resolve;
      });
      const controller = new AbortController();
      const trackerCtx = tracker?.registerAgentCall(
        call.id,
        call.name,
        extractAgentDisplayArgs(
          call.name,
          call.input as Record<string, unknown>,
        ),
        session.id,
        (result) => {
          controller.abort();
          forceResolve(result);
        },
        JSON.stringify(call.input, null, 2),
        ctx.parentCallId,
      );
      trackedCalls.set(call.id, {
        trackerCtx,
        forcePromise,
        forceResolve,
        controller,
      });
    }

    const forceAbortTrackedCalls = () => {
      const abortedResult: ToolResult = {
        content: [{ type: "text", text: JSON.stringify({ error: "Aborted" }) }],
      };
      for (const trackedCall of trackedCalls.values()) {
        trackedCall.controller.abort();
        trackedCall.forceResolve(abortedResult);
      }
    };

    if (signal.aborted) {
      forceAbortTrackedCalls();
    } else {
      signal.addEventListener("abort", forceAbortTrackedCalls, { once: true });
    }

    const runTrackedToolCall = async (
      call: ResolvedToolUseBlock,
      start: number,
    ): Promise<ToolCallResult> => {
      const trackedCall = trackedCalls.get(call.id);
      const trackerCtx = trackedCall?.trackerCtx;
      const forcePromise = trackedCall?.forcePromise;
      const controller = trackedCall?.controller;

      try {
        const driftedSkill = session.takeActiveSkillCatalogDrift();
        if (driftedSkill)
          throw new Error(
            `The active ${driftedSkill} skill changed; tool dispatch is blocked until a new user request.`,
          );
        const workCapture = {
          sessionId: session.id,
          toolCallId: call.id,
          toolName: call.name,
        };
        const result = await (forcePromise
          ? Promise.race([
              workHistoryRegistry.runWithCapture(workCapture, () =>
                this.toolRuntime!.executeTool({
                  name: call.name,
                  input: call.input as Record<string, unknown>,
                  context: {
                    ...ctx,
                    sessionId: session.id,
                    toolCallId: call.id,
                    ...(call.providerName !== call.name
                      ? {
                          providerToolName: call.providerName,
                          providerToolInput: call.providerInput,
                        }
                      : {}),
                    trackerCtx,
                    toolAbortSignal: controller?.signal,
                    getSkillDiagnostics: () =>
                      session.getSkillDiagnostics?.() ?? [],
                    getAdvertisedSkills: () =>
                      session.getAdvertisedSkills().map((skill) => ({
                        id: skill.id,
                        name: skill.name,
                        revision: skill.revision,
                        skillPath: skill.skillPath,
                        realSkillPath: skill.provenance.realSkillPath,
                        sourceScope: skill.provenance.scope,
                      })),
                    getAdvertisedRules: () => session.getAdvertisedRules(),
                    onSkillLoad: (activation) =>
                      session.trackLoadedSkill(activation),
                    skillAllowedTools: batchSkillAllowedTools,
                  },
                }),
              ),
              forcePromise,
            ])
          : workHistoryRegistry.runWithCapture(workCapture, () =>
              this.toolRuntime!.executeTool({
                name: call.name,
                input: call.input as Record<string, unknown>,
                context: {
                  ...ctx,
                  sessionId: session.id,
                  toolCallId: call.id,
                  ...(call.providerName !== call.name
                    ? {
                        providerToolName: call.providerName,
                        providerToolInput: call.providerInput,
                      }
                    : {}),
                  trackerCtx,
                  toolAbortSignal: controller?.signal,
                  getSkillDiagnostics: () =>
                    session.getSkillDiagnostics?.() ?? [],
                  getAdvertisedSkills: () =>
                    session.getAdvertisedSkills().map((skill) => ({
                      id: skill.id,
                      name: skill.name,
                      revision: skill.revision,
                      skillPath: skill.skillPath,
                      realSkillPath: skill.provenance.realSkillPath,
                      sourceScope: skill.provenance.scope,
                    })),
                  getAdvertisedRules: () => session.getAdvertisedRules(),
                  onSkillLoad: (activation) =>
                    session.trackLoadedSkill(activation),
                  skillAllowedTools: batchSkillAllowedTools,
                },
              }),
            ));
        return {
          tool_use_id: call.id,
          toolName: call.name,
          budgetToolName: getReadFileOperationName(
            call.name,
            call.input as Record<string, unknown> | undefined,
          ),
          result,
          durationMs: Date.now() - start,
          humanQuestionAnswer:
            call.name === "ask_user" ? result.humanQuestionAnswer : undefined,
          mcpApprovalPromotion: result.uiMeta?.mcpApprovalPromotion,
          authorizationAudit: result.uiMeta?.authorizationAudit,
          composeTrace: result.uiMeta?.composeTrace,
          mcpInteractions: result.uiMeta?.mcpInteractions,
        };
      } catch (err) {
        return {
          tool_use_id: call.id,
          toolName: call.name,
          result: handleToolError(err),
          durationMs: Date.now() - start,
        };
      } finally {
        controller?.abort();
        tracker?.completeAgentCall(call.id);
      }
    };

    const executeAtIndex = async (i: number): Promise<void> => {
      if (signal.aborted) return;
      const call = calls[i];
      const start = Date.now();
      let callResult: ToolCallResult;
      try {
        callResult = await runTrackedToolCall(call, start);
      } catch (err) {
        callResult = {
          tool_use_id: call.id,
          toolName: call.name,
          result: handleToolError(err),
          durationMs: Date.now() - start,
        };
      }
      resultSlots[i] = callResult;
      onToolComplete?.(callResult);
    };

    const pendingOverlaps = new Map<
      number,
      { call: ToolUseBlock; promise: Promise<void> }
    >();
    const canOverlapLaterCall = (
      runningCall: ToolUseBlock,
      laterCall: ToolUseBlock,
    ): boolean =>
      this.toolRuntime?.canOverlapLaterCall?.(
        runningCall.name,
        runningCall.input as Record<string, unknown>,
        laterCall.name,
        laterCall.input as Record<string, unknown>,
      ) ?? false;
    const awaitPendingBarriers = async (
      laterCall: ToolUseBlock,
    ): Promise<void> => {
      const barriers: Promise<void>[] = [];
      for (const [index, pending] of pendingOverlaps) {
        if (canOverlapLaterCall(pending.call, laterCall)) continue;
        pendingOverlaps.delete(index);
        barriers.push(pending.promise);
      }
      await Promise.all(barriers);
    };

    // Preserve model order with exclusive barriers by default. A runtime may
    // explicitly let a pending parallel-safe call overlap a later ordered call;
    // ordered calls themselves still execute one at a time.
    let nextIndex = 0;
    while (nextIndex < calls.length && !signal.aborted) {
      const call = calls[nextIndex];
      await awaitPendingBarriers(call);
      const parallelSafe =
        this.toolRuntime?.isParallelSafe(
          call.name,
          call.input as Record<string, unknown>,
        ) ?? false;
      if (parallelSafe) {
        const batch: number[] = [];
        while (nextIndex < calls.length) {
          const candidate = calls[nextIndex];
          if (!(
            this.toolRuntime?.isParallelSafe(
              candidate.name,
              candidate.input as Record<string, unknown>,
            ) ?? false
          )) {
            break;
          }
          batch.push(nextIndex);
          nextIndex += 1;
        }

        const nextOrderedCall = calls[nextIndex];
        const batchPromises = batch.map((index) => ({
          index,
          call: calls[index],
          promise: executeAtIndex(index),
        }));
        const barriers: Promise<void>[] = [];
        for (const pending of batchPromises) {
          if (
            nextOrderedCall &&
            canOverlapLaterCall(pending.call, nextOrderedCall)
          ) {
            void pending.promise.catch(() => {});
            pendingOverlaps.set(pending.index, pending);
          } else {
            barriers.push(pending.promise);
          }
        }
        await Promise.all(barriers);
        continue;
      }

      const completedIndex = nextIndex;
      nextIndex += 1;
      await executeAtIndex(completedIndex);

      const completed = resultSlots[completedIndex];
      if (!completed) continue;
      const modeSwitch = getSuccessfulModeSwitch(completed);
      const finalStatusPayload =
        completed.toolName === "set_task_status" && !completed.result.isError
          ? parseToolResultPayload(completed.result)
          : null;
      const finalStatusSet = finalStatusPayload?.ok === true;
      if (!modeSwitch && !finalStatusSet) continue;

      // A successful mode switch or final status marker is a turn boundary.
      // Skip every trailing call, including parallel-safe calls that are now
      // correctly held behind this ordered barrier.
      for (let index = nextIndex; index < calls.length; index++) {
        if (resultSlots[index]) continue;
        const skipped = modeSwitch
          ? buildModeSwitchSkippedResult(calls[index], modeSwitch.mode)
          : buildFinalStatusSkippedResult(calls[index]);
        resultSlots[index] = skipped;
        tracker?.completeAgentCall(calls[index].id);
        onToolComplete?.(skipped);
      }
      break;
    }

    await Promise.all(
      [...pendingOverlaps.values()].map(({ promise }) => promise),
    );

    if (signal.aborted) {
      for (let i = 0; i < resultSlots.length; i++) {
        if (!resultSlots[i]) tracker?.completeAgentCall(calls[i].id);
      }
    }

    signal.removeEventListener("abort", forceAbortTrackedCalls);

    // Return results in original order, filling any gaps (from abort) with errors.
    // Calls are pre-registered with the sidebar tracker before execution, so any
    // never-executed slots must be completed here to avoid stale active rows.
    return resultSlots.map((slot, i) => {
      if (slot) return slot;
      tracker?.completeAgentCall(calls[i].id);
      return {
        tool_use_id: calls[i].id,
        toolName: calls[i].name,
        result: {
          content: [
            { type: "text", text: JSON.stringify({ error: "Aborted" }) },
          ],
        },
        durationMs: 0,
      };
    });
  }

  /**
   * Condense the session's conversation history.
   * Yields condense or condense_error events. Updates session.messages on success.
   */
  async *condenseSession(
    session: AgentSession,
    isAutomatic: boolean,
    provider?: ModelProvider,
    preservedContext?: PreservedRuntimeContext,
    activeModel = session.model,
    opts?: {
      isBackground?: boolean;
      signal?: AbortSignal;
      automaticMemoryContext?: Readonly<AutomaticMemoryContext>;
      onProviderAdmissionPhase?: (
        phase: "queued_for_provider" | "running",
      ) => void;
      tools?: ToolDefinition[];
      hookRuntime?: import("../core/hooks/HookRuntime.js").HookRuntime;
      hookTurnId?: string;
      trigger?: CondenseTrigger;
    },
  ): AsyncGenerator<AgentEvent, boolean> {
    const condenseStartedAt = Date.now();
    let providerQueueMs = 0;
    let summarizeMs = 0;
    let preparationWaitMs: number | undefined;
    let preparationRejection: string | undefined;
    const buildTiming = (): CondenseTiming => ({
      trigger: opts?.trigger ?? (isAutomatic ? "automatic" : "manual"),
      isAutomatic,
      background: opts?.isBackground ?? session.background,
      totalMs: Date.now() - condenseStartedAt,
      providerQueueMs,
      summarizeMs,
      ...(preparationWaitMs !== undefined
        ? {
            preparedReused: preparationRejection === undefined,
            preparationWaitMs,
            ...(preparationRejection ? { preparationRejection } : {}),
          }
        : {}),
    });
    const hookRuntime = opts?.hookRuntime;
    const hookTurnId = opts?.hookTurnId ?? "";
    if (hookRuntime) {
      await hookRuntime.preCompact(
        {
          session_id: session.id,
          turn_id: hookTurnId,
          transcript_path: null,
          cwd: session.requireProjectRoot(),
          hook_event_name: "PreCompact",
          model: session.model,
          trigger: isAutomatic ? "auto" : "manual",
        },
        opts?.signal,
      );
    }
    yield { type: "condense_start", isAutomatic };

    const prevInputTokens = session.lastInputTokens;

    // Resolve the provider for condensing — use the session's provider if available
    const resolvedProvider =
      provider ?? this.registry.resolveProvider(activeModel);

    // Threshold condenses can reuse a summary prepared in the background.
    // Every other condense (manual, recovery) supersedes any preparation.
    const preparation = getCondensePreparation(session);
    let preparedResult: SummarizeResult | undefined;
    if (opts?.trigger === "threshold" && session.backgroundCondense) {
      const budget = getCondenseBudgetSnapshot(
        session,
        resolvedProvider,
        activeModel,
      );
      const taken = await preparation.take({
        readMessages: () => session.getAllMessages(),
        providerId: resolvedProvider.id,
        model: activeModel,
        usedTokens: budget.usedTokens,
        applyTokens: Math.min(budget.softThresholdBudget, budget.hardBudget),
        signal: opts?.signal,
      });
      if (taken.result && taken.snapshot) {
        // Report the same provider-measured baseline as a foreground condense,
        // and replace the tool/skill/TODO context captured at preparation
        // time with the context current now.
        const reported = { ...taken.result, prevInputTokens };
        preparedResult = preservedContext
          ? rebindSummaryRuntimeContext(
              reported,
              taken.snapshot,
              preservedContext,
            )
          : reported;
      }
      preparationWaitMs = taken.waitMs;
      preparationRejection = taken.rejection;
    } else {
      preparation.cancel(false);
    }

    let condenseInputMessages: AgentMessage[];
    const requestAttributionEvents: Array<
      Extract<AgentEvent, { type: "request_context_attribution" }>
    > = [];
    let result: Awaited<ReturnType<typeof summarizeConversation>> | undefined;
    let summarizeError: unknown;
    let summarizeThrew = false;
    if (preparedResult) {
      condenseInputMessages = [...session.getAllMessages()];
      result = preparedResult;
    } else {
      const providerQueueStartedAt = Date.now();
      const schedulerQueued = !this.registry.requestScheduler.hasCapacity(
        resolvedProvider.id,
        opts?.isBackground ? "background" : "interactive",
      );
      const permitPromise = this.registry.requestScheduler.acquire(
        resolvedProvider.id,
        opts?.isBackground ? "background" : "interactive",
        opts?.signal,
      );
      if (!opts?.isBackground) {
        opts?.onProviderAdmissionPhase?.(
          schedulerQueued ? "queued_for_provider" : "running",
        );
      }
      const permit = await permitPromise;
      providerQueueMs = Date.now() - providerQueueStartedAt;
      if (!opts?.isBackground) {
        opts?.onProviderAdmissionPhase?.("running");
      }

      condenseInputMessages = [...session.getAllMessages()];
      const summarizeStartedAt = Date.now();
      try {
        result = await summarizeConversation(
          {
            messages: condenseInputMessages,
            provider: resolvedProvider,
            activeModel,
            systemPrompt: session.requestSystemPrompt,
            isAutomatic,
            filesRead: [...session.filesRead],
            composeFilesRead: [...session.composeFilesRead],
            cwd: session.requireProjectRoot(),
            preservedContext,
            onProviderRequest: (request) => {
              requestAttributionEvents.push({
                type: "request_context_attribution",
                requestId: request.requestId,
                requestKind: "condense",
                model: request.model,
                providerId: resolvedProvider.id,
                mode: session.mode,
                promptProfile: session.promptProfile.profile,
                background: session.background,
                estimatedInputTokens: request.estimatedInputTokens,
                // Condense converts tool carriers into bounded summary-source text,
                // so original call-level detail would not describe this request exactly.
                toolResultContextAttributions: [],
                omittedToolResultContextAttributions: 0,
                pinnedMemoryTokens: 0,
                retrievedMemoryTokens: 0,
              });
            },
            onProviderRequestComplete: ({ requestId, usage }) => {
              if (!usage) return;
              const request = requestAttributionEvents.find(
                (event) => event.requestId === requestId,
              );
              if (!request) return;
              const cacheReadTokens = usage.cacheReadTokens ?? 0;
              const cacheCreationTokens = usage.cacheCreationTokens ?? 0;
              request.completedUsage = {
                inputTokens:
                  usage.inputTokens + cacheReadTokens + cacheCreationTokens,
                uncachedInputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cacheReadTokens,
                cacheCreationTokens,
                ...(usage.inputTokenBreakdownReported !== undefined
                  ? {
                      inputTokenBreakdownReported:
                        usage.inputTokenBreakdownReported,
                    }
                  : {}),
                ...(usage.estimated !== undefined
                  ? { usageEstimated: usage.estimated }
                  : {}),
              };
            },
          },
          prevInputTokens,
        );
      } catch (error) {
        summarizeThrew = true;
        summarizeError = error;
      } finally {
        summarizeMs = Date.now() - summarizeStartedAt;
        permit.release();
      }
    }

    for (const event of requestAttributionEvents) yield event;
    if (summarizeThrew) throw summarizeError;
    if (!result) throw new Error("Condense summarizer returned no result.");

    if (result.error) {
      yield {
        type: "condense_error",
        error: result.error,
        retryable: result.errorRetryable,
        code: result.errorCode,
        actions: result.errorActions,
        timing: buildTiming(),
      };
      return false;
    }

    const condenseDurationMs = Date.now() - condenseStartedAt;
    const inputMessageSet = new Set(condenseInputMessages);
    const concurrentTranscriptMessages = session
      .getAllMessages()
      .filter(
        (message) => message.diagnosticOnly && !inputMessageSet.has(message),
      );
    const messagesWithUiHints = [
      ...result.messages.map((msg) =>
        msg.isSummary
          ? {
              ...msg,
              uiHint: {
                ...msg.uiHint,
                condense: {
                  prevInputTokens: result.prevInputTokens,
                  newInputTokens: result.newInputTokens,
                  durationMs: condenseDurationMs,
                  validationWarnings: result.validationWarnings,
                },
              },
            }
          : msg,
      ),
      ...concurrentTranscriptMessages,
    ];
    session.replaceMessages(messagesWithUiHints, {
      preserveHumanDecisionRecord: true,
    });
    preparation.cancel(true);
    const projection = buildPostCondenseProjection(
      session,
      resolvedProvider,
      activeModel,
      opts?.tools,
      opts?.automaticMemoryContext,
    );
    result.newInputTokens = projection.estimatedInputTokens;
    const metadata = result.metadata
      ? { ...result.metadata, postCondenseProjection: projection }
      : { postCondenseProjection: projection };
    for (const message of messagesWithUiHints) {
      if (message.isSummary && message.uiHint?.condense) {
        message.uiHint.condense.newInputTokens =
          projection.estimatedInputTokens;
      }
    }
    // Reset token accounting to the provider-comparable projected request input
    // so we don't immediately re-trigger from a summary-only underestimate.
    session.lastInputTokens = projection.estimatedInputTokens;
    session.lastOutputTokens = 0;
    session.lastCacheReadTokens = 0;
    session.estimatedAccumulatedTokens = 0;
    session.estimatedAccumulationBySource = {};
    session.toolResultContextAttributions = [];
    session.omittedToolResultContextAttributions = 0;

    if (hookRuntime) {
      await hookRuntime.postCompact(
        {
          session_id: session.id,
          turn_id: hookTurnId,
          transcript_path: null,
          cwd: session.requireProjectRoot(),
          hook_event_name: "PostCompact",
          model: session.model,
          trigger: isAutomatic ? "auto" : "manual",
        },
        opts?.signal,
      );
    }
    yield {
      type: "condense",
      summary: result.summary,
      prevInputTokens: result.prevInputTokens,
      newInputTokens: result.newInputTokens,
      validationWarnings: result.validationWarnings,
      metadata,
      durationMs: condenseDurationMs,
      composeFoldedReadCount: result.composeFoldedReadCount ?? 0,
      composeFoldedContextTokens: result.composeFoldedContextTokens ?? 0,
      timing: buildTiming(),
    };
    return true;
  }
}
