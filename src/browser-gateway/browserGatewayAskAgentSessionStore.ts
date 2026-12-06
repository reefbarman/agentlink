export {
  BROWSER_GATEWAY_ASK_AGENT_OWNER_GENERATION_ID,
  BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
  BROWSER_GATEWAY_ASK_AGENT_SCOPE_ID,
  BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
} from "./browserGatewayAskAgentIdentity.js";

import {
  BROWSER_GATEWAY_ASK_AGENT_OWNER_GENERATION_ID,
  BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
  BROWSER_GATEWAY_ASK_AGENT_SCOPE_ID,
  BROWSER_GATEWAY_ASK_AGENT_SESSION_ID,
} from "./browserGatewayAskAgentIdentity.js";
import type {
  ChatMessage,
  TodoItem,
} from "@agentlink/protocol/chat-transcript";
import type {
  CoreCapabilityStatusDto,
  CoreOwnerRegistrationDto,
  CoreSessionSummaryDto,
} from "@agentlink/protocol/session";
import type {
  StructuredQuestionRequest as QuestionRequest,
  StructuredQuestionProgress,
  UserQuestionAttachment,
  UserQuestionResponse,
} from "@agentlink/protocol/structured-question";
import type {
  ChatReasoningEffort as ReasoningEffort,
  ChatModelInfo as WebviewModelInfo,
} from "@agentlink/protocol/chat-catalog";

import { ASK_AGENT_QUEUE_INTERJECT_CAPABILITY } from "./askAgentCapabilities.js";
import type { ApprovalRequest } from "@agentlink/protocol/approval-transport";
import type { BgSessionInfo } from "@agentlink/protocol/background-result";
import type { BrowserGatewayAskAgentPreferencesSnapshot } from "./browserGatewayAskAgentPreferences.js";
import type { BrowserGatewayCoreOwnerRegistry } from "./coreOwnerRegistry.js";
import type { BrowserGatewayModelCredentialStatus } from "./browserGatewayModelCredentialCache.js";
import type { BrowserGatewayThemeSnapshot } from "@agentlink/protocol/browser-gateway-theme";
import type { CoreModelMessage } from "@agentlink/core/model-runtime";
import type { FinalMessageMarker } from "@agentlink/protocol/final-status";
import type { ImageAttribution } from "@agentlink/protocol/tool-result";
import type { McpFormElicitationRequest } from "@agentlink/protocol/mcp-elicitation";
import type { MemoryCandidateKind } from "../shared/memoryCandidates.js";
import type { SessionImageReference } from "../core/tools/types.js";
import type { ChatSessionHistorySummary as SessionSummary } from "@agentlink/protocol/chat-session-history";
import { completeTodos } from "../agent/todoTool.js";
import { normalizeBrowserGatewayModelCredentialProviderId } from "./browserGatewayModelProviderIds.js";
import { randomUUID } from "crypto";
import { surfaceMessagesToCoreModelMessages } from "../core/surfaceModelMessages.js";

type AskAgentResultImage = {
  mimeType: string;
  data: string;
  attribution?: ImageAttribution;
};

export const BROWSER_GATEWAY_ASK_AGENT_DEFAULT_MODEL = "gpt-6-luna";
export const BROWSER_GATEWAY_ASK_AGENT_MODEL_SCOPE = "chat";

export interface BrowserGatewayAskAgentSessionStoreOptions {
  readonly ownerGenerationId?: string;
  readonly additionalCapabilities?: readonly CoreCapabilityStatusDto[];
}

const BROWSER_GATEWAY_ASK_AGENT_FALLBACK_MODELS: WebviewModelInfo[] = [
  {
    id: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    provider: "browser-gateway",
    contextWindow: 1_050_000,
    reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "medium",
    authenticated: true,
  },
  {
    id: "gpt-6.1-terra",
    displayName: "GPT-6.1 Terra",
    provider: "browser-gateway",
    contextWindow: 1_050_000,
    reasoningEfforts: ["none", "low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "medium",
    authenticated: true,
  },
  {
    // ChatGPT-backend window and efforts (Ask Agent leases OAuth credentials).
    id: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    provider: "browser-gateway",
    contextWindow: 872_000,
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "low",
    authenticated: true,
  },
  {
    // ChatGPT-backend window and efforts (Ask Agent leases OAuth credentials).
    id: "gpt-6.1-sol",
    displayName: "GPT-6.1 Sol",
    provider: "browser-gateway",
    contextWindow: 872_000,
    reasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "low",
    authenticated: true,
  },
];

export interface BrowserGatewayAskAgentMemoryCandidateNudge {
  id: string;
  sessionId: string;
  createdAt: number;
  kind: MemoryCandidateKind;
  matchedPhrase: string;
  suggestedScope: "global";
  suggestedTier: "memory";
  title: string;
  rationale: string;
  content: string;
}

export type BrowserGatewayAskAgentQuestionProgress = StructuredQuestionProgress;

export interface BrowserGatewayAskAgentQuestionAnswerResult {
  messageId: string;
  toolCallId: string;
  responses: Array<{
    question: string;
    answer: string | string[] | number | boolean | null;
    note?: string;
    attachments?: Array<Omit<UserQuestionAttachment, "base64">>;
  }>;
  media: UserQuestionAttachment[];
}

export interface BrowserGatewayAskAgentRetryToolResult {
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  result: string;
  resultImages?: AskAgentResultImage[];
  resultDocuments?: Array<{ name: string; mimeType: string; data: string }>;
}

export interface BrowserGatewayAskAgentRetryableTurn {
  userMessage: ChatMessage;
  toolResults: BrowserGatewayAskAgentRetryToolResult[];
}

export interface BrowserGatewayAskAgentProjectHandoff {
  id: string;
  sessionId: string;
  createdAt: number;
  targetInstanceId: string;
  targetWorkspaceName: string;
  targetWorkspacePath: string;
  mode: string;
  instruction: string;
  status: "pending" | "launching" | "completed" | "cancelled" | "failed";
  error?: string;
}

export interface BrowserGatewayAskAgentReadGrant {
  id: string;
  createdAt: number;
  rootPath: string;
  label: string;
  kind: "file" | "directory";
  /**
   * `commands` (directories only) also lets Ask Agent run sandboxed
   * commands there, each behind an approval card, and edit files.
   * `read_commands` (directories only) runs commands that cannot write
   * inside the folder, and allows no edits. Absent means `read`.
   */
  access?: "read" | "read_commands" | "commands";
  /**
   * File edits in this folder (granted for commands) apply without a
   * card, like Approve for Me but for this folder only. Agent instruction
   * and configuration files still ask. Commands are not affected.
   */
  editsWithoutAsking?: boolean;
}

/** Rules and Approve for Me for commands in folders granted for commands. */
export interface BrowserGatewayAskAgentCommandPolicy {
  approveForMe: boolean;
  rules: Array<{
    id: string;
    pattern: string;
    mode: "prefix" | "exact" | "regex";
    decision: "allow" | "prompt" | "forbidden";
    /** session: this chat; project: one folder; global: all granted folders. */
    scope: "session" | "project" | "global";
    root?: string;
    createdAt: number;
  }>;
  /** Exact destinations commands that asked for the network may reach. */
  destinations: Array<{
    id: string;
    protocol: "http" | "https" | "tcp";
    host: string;
    port: number;
    scope: "session" | "project" | "global";
    root?: string;
    createdAt: number;
  }>;
}

export interface BrowserGatewayAskAgentQueuedMessage {
  id: string;
  text: string;
  images?: BrowserGatewayAskAgentMediaItem[];
  documents?: BrowserGatewayAskAgentMediaItem[];
  instanceId?: string;
  source: "browser";
  /**
   * The running turn takes this message in at its next break instead of
   * waiting for the turn to end, like VS Code's "Interject at next break".
   */
  interjectionReady?: boolean;
}

export interface BrowserGatewayAskAgentSnapshot {
  ui: {
    approval: ApprovalRequest | null;
    question: QuestionRequest | null;
    questionProgress: BrowserGatewayAskAgentQuestionProgress | null;
    formElicitation: McpFormElicitationRequest | null;
    urlElicitation: null;
    recentEvents: [];
    mcpStatusInfos: [];
    memoryCandidateNudge: BrowserGatewayAskAgentMemoryCandidateNudge | null;
    projectHandoff: BrowserGatewayAskAgentProjectHandoff | null;
    readGrants: BrowserGatewayAskAgentReadGrant[];
    commandPolicy: BrowserGatewayAskAgentCommandPolicy;
  };
  session: {
    repository: null;
    sessions: Array<{
      id: string;
      mode: "ask";
      model: string;
      title: string;
      messageCount: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      createdAt: number;
      lastActiveAt: number;
    }>;
    foreground: {
      sessionId: string;
      title: string;
      mode: "ask";
      model: string;
      status: "idle" | "streaming";
      streaming: boolean;
      messages: [];
      projectedMessages: ChatMessage[];
      statusOverride: string | null;
      thinkingEnabled: boolean;
      reasoningEffort: ReasoningEffort;
      lastInputTokens: 0;
      lastOutputTokens: 0;
      lastCacheReadTokens: 0;
      estimatedTotalUsed: 0;
      messageQueue: BrowserGatewayAskAgentQueuedMessage[];
      /** The running turn can take queued messages in at its next break. */
      queueInterjectionAvailable?: true;
      questionRequest: QuestionRequest | null;
      detectedQuestion: null;
      todos: TodoItem[];
      debugInfo: null;
      systemPrompt: null;
      loadedInstructions: null;
      restoringSession: false;
      revertRecoveryNotice: null;
      condenseThreshold: number;
      agentWriteApproval: "prompt";
    };
  };
  /**
   * Background agents of the active session. The VS Code gateway's Ask
   * Agent has none; a host that runs them may fill this in.
   */
  background: BgSessionInfo[];
  /**
   * Whether the active session works on its own or asks before each edit
   * and command, for a host that offers the choice; absent otherwise.
   */
  approvalMode?: "autonomous" | "ask";
  /**
   * The Assistant's unread inbox entries, and a revision that changes when
   * its inbox or scheduled jobs change; absent for other hosts.
   */
  assistant?: {
    inboxUnread: number;
    revision: number;
    /** Set while the server is drained for an upgrade. */
    maintenance?: "draining" | "drained";
    /** The running server's version, for display. */
    version?: string;
  };
  diffs: [];
  theme: BrowserGatewayThemeSnapshot;
  modelsVersion: 0;
}

export interface BrowserGatewayAskAgentSessionResponse {
  ok: true;
  ownerRegistration: CoreOwnerRegistrationDto;
  session: CoreSessionSummaryDto;
  snapshot: BrowserGatewayAskAgentSnapshot;
}

export type BrowserGatewayAskAgentSessionSummary = SessionSummary & {
  mode: "ask";
};

export interface BrowserGatewayAskAgentPrivateModelHistory {
  schemaVersion: 1;
  assistantTurns: Array<{
    messageId: string;
    messages: CoreModelMessage[];
  }>;
}

export interface BrowserGatewayAskAgentPersistedSession {
  id: string;
  title: string;
  createdAt: number;
  lastActiveAt: number;
  messages: ChatMessage[];
  nextMessageSequence: number;
  queuedMessages?: BrowserGatewayAskAgentQueuedMessage[];
  generateImageApproved?: boolean;
  /** Session grant that also covers xhigh/max quality and large output sizes. */
  generateImageAdvancedApproved?: boolean;
  /** Server-only exact model replay. Never include this in browser snapshots. */
  privateModelHistory?: BrowserGatewayAskAgentPrivateModelHistory;
}

export interface BrowserGatewayAskAgentHistorySnapshot {
  activeSessionId?: string;
  sessions: BrowserGatewayAskAgentPersistedSession[];
}

export interface BrowserGatewayAskAgentMediaItem {
  name: string;
  mimeType: string;
  base64: string;
}

export type BrowserGatewayAskAgentDisplayMedia = NonNullable<
  ChatMessage["displayMedia"]
>;

export interface BrowserGatewayAskAgentSendRequest {
  text: string;
  id?: string;
  now: number;
  theme: BrowserGatewayThemeSnapshot;
  modelCredentialStatus: BrowserGatewayModelCredentialStatus;
  assistantText?: string;
  media?: {
    images?: BrowserGatewayAskAgentMediaItem[];
    documents?: BrowserGatewayAskAgentMediaItem[];
  };
}

export function askAgentMediaToDisplayMedia(media?: {
  images?: BrowserGatewayAskAgentMediaItem[];
  documents?: BrowserGatewayAskAgentMediaItem[];
}): BrowserGatewayAskAgentDisplayMedia | undefined {
  if (!media?.images?.length && !media?.documents?.length) return undefined;
  return {
    images:
      media.images?.map((image) => ({
        name: image.name,
        mimeType: image.mimeType,
        src: `data:${image.mimeType};base64,${image.base64}`,
      })) ?? [],
    documents:
      media.documents?.map((document) => ({
        name: document.name,
        mimeType: document.mimeType,
      })) ?? [],
  };
}

function generatedImageExtensionForMimeType(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "png";
}

function generatedResultImagesToDisplayMedia(
  images: AskAgentResultImage[] | undefined,
  startIndex = 0,
  namePrefix = "generated-image",
): BrowserGatewayAskAgentDisplayMedia | undefined {
  if (!images?.length) return undefined;
  return {
    images: images.map((image, index) => ({
      name: `${namePrefix}-${startIndex + index + 1}.${generatedImageExtensionForMimeType(image.mimeType)}`,
      mimeType: image.mimeType,
      src: `data:${image.mimeType};base64,${image.data}`,
      ...(image.attribution ? { attribution: image.attribution } : {}),
    })),
    documents: [],
  };
}

function getAskAgentCapabilities(
  modelCredentialStatus: BrowserGatewayModelCredentialStatus,
  additionalCapabilities: readonly CoreCapabilityStatusDto[],
): CoreCapabilityStatusDto[] {
  const modelAuth: CoreCapabilityStatusDto =
    modelCredentialStatus.state === "ready"
      ? {
          capabilityId: "model-auth",
          state: "enabled",
          reason: `Browser gateway has cached ${modelCredentialStatus.providerId} credentials.`,
        }
      : modelCredentialStatus.state === "not_required"
        ? {
            capabilityId: "model-auth",
            state: "enabled",
            reason: `${modelCredentialStatus.providerId} does not require model credentials.`,
          }
        : {
            capabilityId: "model-auth",
            state: "unavailable",
            reason: modelCredentialStatus.reason,
          };
  return [modelAuth, ...additionalCapabilities];
}

const MAX_QUEUED_ASK_AGENT_MESSAGES = 16;

/**
 * Mark matching Thinking blocks complete and drop any that never received
 * text, matching VS Code's handling of finished reasoning.
 */
function settleThinkingBlocks(
  blocks: ChatMessage["blocks"],
  matches: (
    block: Extract<ChatMessage["blocks"][number], { type: "thinking" }>,
  ) => boolean,
): ChatMessage["blocks"] {
  return blocks.flatMap((block) => {
    if (block.type !== "thinking" || !matches(block)) return [block];
    if (!block.text.trim()) return [];
    return block.complete ? [block] : [{ ...block, complete: true }];
  });
}

export class BrowserGatewayAskAgentSessionStore {
  private sessions: BrowserGatewayAskAgentPersistedSession[] = [];
  private activeSessionId: string | undefined;
  private streaming = false;
  private availableModels = BROWSER_GATEWAY_ASK_AGENT_FALLBACK_MODELS;
  private model = BROWSER_GATEWAY_ASK_AGENT_DEFAULT_MODEL;
  private preferredModel: string | undefined;
  private reasoningEffort: ReasoningEffort = "low";
  private preferredReasoningEffort: ReasoningEffort | undefined;
  private questionRequest: QuestionRequest | null = null;
  private questionProgress: BrowserGatewayAskAgentQuestionProgress | null =
    null;
  private formElicitation: McpFormElicitationRequest | null = null;
  private todos: TodoItem[] = [];
  private projectHandoff: BrowserGatewayAskAgentProjectHandoff | null = null;
  private readGrants: BrowserGatewayAskAgentReadGrant[] = [];
  private commandPolicy: BrowserGatewayAskAgentCommandPolicy = {
    approveForMe: false,
    rules: [],
    destinations: [],
  };

  constructor(
    private readonly ownerRegistry: BrowserGatewayCoreOwnerRegistry,
    initialPreferences: BrowserGatewayAskAgentPreferencesSnapshot = {},
    private readonly options: BrowserGatewayAskAgentSessionStoreOptions = {},
  ) {
    this.applyPreferences(initialPreferences);
  }

  loadHistory(history: BrowserGatewayAskAgentHistorySnapshot): void {
    const sessions = history.sessions.filter((session) => session.id.trim());
    this.sessions = sessions.length > 0 ? sessions : [];
    this.activeSessionId = sessions.some(
      (session) => session.id === history.activeSessionId,
    )
      ? history.activeSessionId
      : sessions[0]?.id;
    this.streaming = false;
    this.clearEphemeralUiState();
  }

  getHistorySnapshot(): BrowserGatewayAskAgentHistorySnapshot {
    // Keep the active session even when it is still empty: a freshly started
    // chat must survive a helper restart, or the next send silently lands in
    // the previously active session. Non-active empty sessions are dropped.
    const sessions = this.sessions.filter(
      (session) =>
        session.messages.length > 0 || session.id === this.activeSessionId,
    );
    const activeSessionId = sessions.some(
      (session) => session.id === this.activeSessionId,
    )
      ? this.activeSessionId
      : undefined;
    return {
      ...(activeSessionId ? { activeSessionId } : {}),
      sessions: sessions.map((session) => ({
        ...session,
        messages: [...session.messages],
      })),
    };
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.some((session) => session.id === sessionId);
  }

  getActiveSessionId(): string {
    return this.getActiveSession().id;
  }

  /**
   * Whether generate_image is approved for the active session. Costly calls
   * (`advanced`) need the advanced grant; ordinary calls accept either grant.
   */
  isGenerateImageApproved(advanced = false): boolean {
    const session = this.getActiveSession();
    if (session.generateImageAdvancedApproved === true) return true;
    return !advanced && session.generateImageApproved === true;
  }

  approveGenerateImageForSession({
    advanced = false,
    now = Date.now(),
  }: { advanced?: boolean; now?: number } = {}): void {
    const session = this.getActiveSession(now);
    session.generateImageApproved = true;
    if (advanced) session.generateImageAdvancedApproved = true;
    session.lastActiveAt = now;
  }

  listSessions(): BrowserGatewayAskAgentSessionSummary[] {
    return this.sessions
      .filter((session) => session.messages.length > 0)
      .map((session) => this.toSessionSummary(session))
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  }

  createSession(
    now: number,
    title = "Ask Agent",
    requestedSessionId?: string,
  ): void {
    const requestedId = requestedSessionId?.trim() || undefined;
    if (requestedId && this.sessions.some((s) => s.id === requestedId)) {
      // A retried create for an id the client already targets: just switch.
      this.loadSession(requestedId);
      return;
    }
    const active = this.sessions.find(
      (session) => session.id === this.activeSessionId,
    );
    if (active && active.messages.length === 0) {
      // Reuse the empty active session, adopting the client-minted id so the
      // browser and helper agree on which session the next send targets.
      if (requestedId) {
        active.id = requestedId;
        this.activeSessionId = requestedId;
      }
      active.title = title;
      active.createdAt = now;
      active.lastActiveAt = now;
      active.nextMessageSequence = 1;
      this.sessions = [
        active,
        ...this.sessions.filter((session) => session.id !== active.id),
      ];
      this.streaming = false;
      this.clearEphemeralUiState();
      return;
    }

    const session: BrowserGatewayAskAgentPersistedSession = {
      id: requestedId ?? this.nextSessionId(now),
      title,
      createdAt: now,
      lastActiveAt: now,
      messages: [],
      nextMessageSequence: 1,
    };
    this.sessions.unshift(session);
    this.activeSessionId = session.id;
    this.streaming = false;
    this.clearEphemeralUiState();
  }

  /**
   * Make the given session active for an incoming message, creating it when
   * the id is unknown (for example after a helper restart discarded a session
   * the browser is still displaying). Returns whether a session was created.
   */
  targetSession(sessionId: string, now: number): { created: boolean } {
    if (this.loadSession(sessionId)) return { created: false };
    this.createSession(now, "Ask Agent", sessionId);
    return { created: true };
  }

  /**
   * Make a session active. `streaming` is for hosts that keep a turn running
   * while another chat is viewed: switching back to that chat resumes its
   * streaming state instead of showing it idle.
   */
  loadSession(
    sessionId: string,
    options: { readonly streaming?: boolean } = {},
  ): boolean {
    if (!this.sessions.some((session) => session.id === sessionId)) {
      return false;
    }
    this.activeSessionId = sessionId;
    this.streaming = options.streaming === true;
    this.clearEphemeralUiState();
    return true;
  }

  deleteSession(sessionId: string, now = Date.now()): boolean {
    const index = this.sessions.findIndex(
      (session) => session.id === sessionId,
    );
    if (index === -1) return false;
    this.sessions.splice(index, 1);
    if (this.activeSessionId === sessionId) {
      this.activeSessionId = this.sessions[0]?.id;
      this.streaming = false;
      this.clearEphemeralUiState();
      if (!this.activeSessionId) {
        this.createSession(now);
      }
    }
    return true;
  }

  renameSession(sessionId: string, title: string, now = Date.now()): boolean {
    const normalizedTitle = title.trim();
    if (!normalizedTitle) return false;
    const session = this.sessions.find(
      (candidate) => candidate.id === sessionId,
    );
    if (!session) return false;
    session.title = normalizedTitle;
    session.lastActiveAt = now;
    return true;
  }

  getFirstPrompt(sessionId: string): string | null {
    const session = this.sessions.find(
      (candidate) => candidate.id === sessionId,
    );
    const firstUserMessage = session?.messages.find(
      (message) => message.role === "user",
    );
    return firstUserMessage?.content ?? null;
  }

  prepareLatestRetryableTurn(params: {
    sessionId: string;
    now: number;
  }): BrowserGatewayAskAgentRetryableTurn | null {
    const sessionId = params.sessionId.trim();
    if (!sessionId || this.streaming) return null;
    const session = this.sessions.find(
      (candidate) => candidate.id === sessionId,
    );
    if (!session) return null;
    const lastMessage = session.messages.at(-1);
    if (
      !lastMessage ||
      lastMessage.role !== "assistant" ||
      !lastMessage.error?.retryable
    ) {
      return null;
    }
    for (let i = session.messages.length - 2; i >= 0; i -= 1) {
      const message = session.messages[i];
      if (message.role === "user" && message.content.trim()) {
        const toolResults =
          this.getRetryToolResultsFromAssistantMessage(lastMessage);
        this.activeSessionId = session.id;
        session.messages.pop();
        session.lastActiveAt = params.now;
        return { userMessage: message, toolResults };
      }
    }
    return null;
  }

  private getRetryToolResultsFromAssistantMessage(
    message: ChatMessage,
  ): BrowserGatewayAskAgentRetryToolResult[] {
    if (message.role !== "assistant") return [];
    const results: BrowserGatewayAskAgentRetryToolResult[] = [];
    for (const block of message.blocks) {
      if (block.type !== "tool_call" || !block.complete || !block.result) {
        continue;
      }
      if (
        block.name !== "ask_user" &&
        !block.resultImages?.length &&
        !block.resultDocuments?.length
      ) {
        continue;
      }
      let input: Record<string, unknown> = {};
      if (block.inputJson.trim()) {
        try {
          const parsed = JSON.parse(block.inputJson) as unknown;
          input =
            parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : {};
        } catch {
          input = {};
        }
      }
      results.push({
        toolCallId: block.id,
        toolName: block.name,
        input,
        result: block.result,
        ...(block.resultImages?.length
          ? { resultImages: block.resultImages }
          : {}),
        ...(block.resultDocuments?.length
          ? { resultDocuments: block.resultDocuments }
          : {}),
      });
    }
    return results;
  }

  getPreferencesSnapshot(): BrowserGatewayAskAgentPreferencesSnapshot {
    return {
      // Catalog availability is transient. Only explicit choices replace the
      // saved preference, never a temporary fallback during startup/reconnect.
      model: this.preferredModel ?? this.model,
      reasoningEffort: this.preferredReasoningEffort ?? this.reasoningEffort,
    };
  }

  applyPreferences(
    preferences: BrowserGatewayAskAgentPreferencesSnapshot,
  ): void {
    const preferredModel = preferences.model?.trim();
    if (preferredModel) {
      this.preferredModel = preferredModel;
      if (this.availableModels.some((model) => model.id === preferredModel)) {
        this.model = preferredModel;
      }
    }
    if (preferences.reasoningEffort) {
      this.preferredReasoningEffort = preferences.reasoningEffort;
    }
    this.syncReasoningEffortForCurrentModel();
  }

  getOrCreate(params: {
    now: number;
    theme: BrowserGatewayThemeSnapshot;
    modelCredentialStatus: BrowserGatewayModelCredentialStatus;
    approval?: ApprovalRequest | null;
    memoryCandidateNudge?: BrowserGatewayAskAgentMemoryCandidateNudge | null;
  }): BrowserGatewayAskAgentSessionResponse {
    return this.buildResponse(
      params.now,
      params.theme,
      params.modelCredentialStatus,
      params.approval ?? null,
      params.memoryCandidateNudge ?? null,
    );
  }

  getTranscriptMessages(): ChatMessage[] {
    return [...this.getActiveSession().messages];
  }

  getSessionImages(): SessionImageReference[] {
    const images: SessionImageReference[] = [];
    const append = (params: {
      name?: string;
      mimeType: string;
      base64: string;
      messageIndex: number;
      imageIndex: number;
      attribution?: ImageAttribution;
    }) => {
      const id = `image_${images.length + 1}`;
      images.push({
        id,
        name:
          params.name ||
          `${id}.${generatedImageExtensionForMimeType(params.mimeType)}`,
        mimeType: params.mimeType,
        base64: params.base64,
        messageIndex: params.messageIndex,
        imageIndex: params.imageIndex,
        ...(params.attribution ? { attribution: params.attribution } : {}),
      });
    };

    this.getActiveSession().messages.forEach((message, messageIndex) => {
      let imageIndex = 0;
      for (const image of message.media?.images ?? []) {
        append({
          name: image.name,
          mimeType: image.mimeType,
          base64: image.base64,
          messageIndex,
          imageIndex: imageIndex++,
        });
      }
      for (const block of message.blocks) {
        if (block.type !== "tool_call") continue;
        for (const image of block.resultImages ?? []) {
          append({
            mimeType: image.mimeType,
            base64: image.data,
            messageIndex,
            imageIndex: imageIndex++,
            attribution: image.attribution,
          });
        }
      }
    });
    return images;
  }

  getModelTranscriptMessages(excludeMessageId?: string): CoreModelMessage[] {
    const session = this.getActiveSession();
    const privateTurns = new Map(
      session.privateModelHistory?.assistantTurns.map((turn) => [
        turn.messageId,
        turn.messages,
      ]) ?? [],
    );
    return session.messages.flatMap((message): CoreModelMessage[] => {
      if (message.id === excludeMessageId) return [];
      if (message.role === "assistant") {
        const exact = privateTurns.get(message.id);
        if (exact?.length) return structuredClone(exact);
      }
      return surfaceMessagesToCoreModelMessages([message]);
    });
  }

  appendPrivateModelTurn(
    messageId: string,
    messages: readonly CoreModelMessage[],
  ): void {
    if (!messageId || messages.length === 0) return;
    const session = this.getActiveSession();
    const history = (session.privateModelHistory ??= {
      schemaVersion: 1,
      assistantTurns: [],
    });
    const existing = history.assistantTurns.find(
      (turn) => turn.messageId === messageId,
    );
    if (existing) {
      existing.messages.push(...structuredClone(messages));
    } else {
      history.assistantTurns.push({
        messageId,
        messages: [...structuredClone(messages)],
      });
    }
  }

  getProjectedMessages(): ChatMessage[] {
    return this.getActiveSession().messages.map((message) => {
      if (!message.media) return message;
      const { media: _media, ...rest } = message;
      return rest;
    });
  }

  getActiveUserMessageTexts(): string[] {
    return this.getActiveSession()
      .messages.filter(
        (message) => message.role === "user" && message.content.trim(),
      )
      .map((message) => message.content);
  }

  hasActiveUserMessageId(messageId: string | undefined): boolean {
    const normalized = messageId?.trim();
    if (!normalized) return false;
    return this.getActiveSession().messages.some(
      (message) => message.role === "user" && message.id === normalized,
    );
  }

  hasQueuedMessageId(messageId: string | undefined): boolean {
    const normalized = messageId?.trim();
    if (!normalized) return false;
    return (
      this.getActiveSession().queuedMessages?.some(
        (message) => message.id === normalized,
      ) === true
    );
  }

  enqueueMessage(
    message: BrowserGatewayAskAgentQueuedMessage,
    position: "front" | "back" = "back",
  ): boolean {
    const session = this.getActiveSession();
    const queue = (session.queuedMessages ??= []);
    if (queue.some((queued) => queued.id === message.id)) return true;
    if (queue.length >= MAX_QUEUED_ASK_AGENT_MESSAGES) return false;
    if (position === "front") queue.unshift(message);
    else queue.push(message);
    return true;
  }

  dequeueMessage(): BrowserGatewayAskAgentQueuedMessage | null {
    return this.getActiveSession().queuedMessages?.shift() ?? null;
  }

  /**
   * Remove one queued message from whichever chat holds it, for example one
   * a running turn took in before its turn to be sent came.
   */
  removeQueuedMessage(messageId: string): boolean {
    for (const session of this.sessions) {
      const queue = session.queuedMessages;
      const index =
        queue?.findIndex((message) => message.id === messageId) ?? -1;
      if (queue && index >= 0) {
        queue.splice(index, 1);
        return true;
      }
    }
    return false;
  }

  updateQueuedMessageText(messageId: string, text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const message = this.getActiveSession().queuedMessages?.find(
      (queued) => queued.id === messageId,
    );
    if (!message) return false;
    message.text = trimmed;
    return true;
  }

  /** Mark (or unmark) a queued message to be taken into the running turn. */
  setQueuedMessageInterjectionReady(
    messageId: string,
    ready: boolean,
  ): boolean {
    const message = this.getActiveSession().queuedMessages?.find(
      (queued) => queued.id === messageId,
    );
    if (!message) return false;
    if (ready) message.interjectionReady = true;
    else delete message.interjectionReady;
    return true;
  }

  /**
   * Remove and return the active chat's queued messages marked to interject,
   * oldest first. Messages that are not marked keep waiting for the turn end.
   */
  takeReadyInterjections(): BrowserGatewayAskAgentQueuedMessage[] {
    const session = this.getActiveSession();
    const queue = session.queuedMessages;
    if (!queue?.some((message) => message.interjectionReady)) return [];
    const ready = queue.filter((message) => message.interjectionReady);
    session.queuedMessages = queue.filter(
      (message) => !message.interjectionReady,
    );
    return ready;
  }

  /**
   * Show a queued message the running turn took in as a user message in the
   * active chat, keeping its id, and return its model form for the turn.
   */
  admitQueuedMessage(
    queued: BrowserGatewayAskAgentQueuedMessage,
    now: number,
  ): CoreModelMessage[] {
    const media = {
      images: queued.images ?? [],
      documents: queued.documents ?? [],
    };
    const message = this.appendUserMessage({
      id: queued.id,
      text: queued.text,
      now,
      displayMedia: askAgentMediaToDisplayMedia(media),
      media,
    });
    return surfaceMessagesToCoreModelMessages([message]);
  }

  /** Move a queued message to the front so it is the next one drained. */
  promoteQueuedMessage(messageId: string): boolean {
    const queue = this.getActiveSession().queuedMessages;
    const index = queue?.findIndex((message) => message.id === messageId) ?? -1;
    if (!queue || index < 0) return false;
    const [message] = queue.splice(index, 1);
    queue.unshift(message);
    return true;
  }

  getAvailableModels(): WebviewModelInfo[] {
    return this.availableModels.map((model) => ({
      ...model,
      authenticated: true,
    }));
  }

  getFallbackModels(): WebviewModelInfo[] {
    return BROWSER_GATEWAY_ASK_AGENT_FALLBACK_MODELS.map((model) => ({
      ...model,
      authenticated: true,
    }));
  }

  updateAvailableModels(models: WebviewModelInfo[]): void {
    const validModels = models.filter((model) => model.id.trim());
    this.availableModels =
      validModels.length > 0
        ? validModels
        : BROWSER_GATEWAY_ASK_AGENT_FALLBACK_MODELS;
    if (
      this.preferredModel &&
      this.availableModels.some((model) => model.id === this.preferredModel)
    ) {
      this.model = this.preferredModel;
    }
    if (!this.availableModels.some((model) => model.id === this.model)) {
      const nextModel = this.availableModels[0];
      this.model = nextModel.id;
      this.reasoningEffort =
        nextModel.defaultReasoningEffort ??
        nextModel.reasoningEfforts?.[0] ??
        this.reasoningEffort;
    }
    this.syncReasoningEffortForCurrentModel();
  }

  setModel(modelId: string): boolean {
    const normalized = modelId.trim();
    if (!normalized) return false;
    const model = this.availableModels.find(
      (candidate) => candidate.id === normalized,
    );
    if (!model) return false;
    this.model = model.id;
    this.preferredModel = model.id;
    this.syncReasoningEffortForCurrentModel();
    return true;
  }

  setReasoningEffort(effort: ReasoningEffort): boolean {
    const model = this.availableModels.find(
      (candidate) => candidate.id === this.model,
    );
    if (
      model?.reasoningEfforts?.length &&
      !model.reasoningEfforts.includes(effort)
    ) {
      return false;
    }
    this.preferredReasoningEffort = effort;
    this.reasoningEffort = effort;
    return true;
  }

  getModel(): string {
    return this.model;
  }

  getModelProvider(): string {
    const provider = this.availableModels.find(
      (candidate) => candidate.id === this.model,
    )?.provider;
    if (provider && provider !== "browser-gateway") {
      return normalizeBrowserGatewayModelCredentialProviderId(provider);
    }
    if (this.model.includes("codex") || this.model.startsWith("gpt-")) {
      return normalizeBrowserGatewayModelCredentialProviderId("codex");
    }
    return provider ?? "browser-gateway";
  }

  getReasoningEffort(): ReasoningEffort {
    return this.reasoningEffort;
  }

  // Producer wiring is intentionally deferred until the Ask Agent model loop
  // supports its safe projectless tool subset (`ask_user`, `todo_write`,
  // `set_task_status`). These setters keep the browser/helper snapshot contract
  // ready without enabling workspace write/exec capabilities.
  setQuestionRequest(question: QuestionRequest | null): void {
    this.questionRequest = question;
    if (!question) {
      this.questionProgress = null;
      return;
    }
    if (this.questionProgress?.id !== question.id) {
      this.questionProgress = null;
    }
  }

  getFormElicitation(): McpFormElicitationRequest | null {
    return this.formElicitation ? structuredClone(this.formElicitation) : null;
  }

  setFormElicitation(request: McpFormElicitationRequest | null): void {
    this.formElicitation = request ? structuredClone(request) : null;
  }

  setQuestionProgress(
    progress: BrowserGatewayAskAgentQuestionProgress,
  ): boolean {
    if (!this.questionRequest || this.questionRequest.id !== progress.id) {
      return false;
    }
    this.questionProgress = progress;
    return true;
  }

  answerQuestion(
    questionId: string,
    answers: Record<
      string,
      string | string[] | number | boolean | undefined
    > = {},
    notes: Record<string, string> = {},
    attachments: UserQuestionResponse["attachments"] = {},
  ): BrowserGatewayAskAgentQuestionAnswerResult | null {
    if (!this.questionRequest || this.questionRequest.id !== questionId) {
      return null;
    }
    const request = this.questionRequest;
    const toolCallId = request.toolCallId ?? request.id;
    const session = this.getActiveSession();
    const messageIndex = session.messages.findIndex(
      (message) =>
        message.role === "assistant" &&
        message.blocks.some(
          (block) => block.type === "tool_call" && block.id === toolCallId,
        ),
    );
    if (messageIndex < 0) {
      return null;
    }

    const message = session.messages[messageIndex]!;
    const responses = request.questions.map((question) => ({
      question: question.question,
      answer: answers[question.id] ?? null,
      ...(notes[question.id] ? { note: notes[question.id] } : {}),
      ...(attachments?.[question.id]?.length
        ? {
            attachments: attachments[question.id].map(
              ({ base64: _base64, ...attachment }) => attachment,
            ),
          }
        : {}),
    }));
    const media = request.questions.flatMap(
      (question) => attachments?.[question.id] ?? [],
    );
    session.messages[messageIndex] = {
      ...message,
      blocks: [
        ...message.blocks,
        {
          type: "question_answer",
          toolCallId,
          items: responses,
        },
      ],
    };
    this.questionRequest = null;
    this.questionProgress = null;
    return { messageId: message.id, toolCallId, responses, media };
  }

  setTodos(todos: TodoItem[]): void {
    this.todos = todos.map((todo) => ({ ...todo }));
  }

  completeTodos(): TodoItem[] {
    this.todos = completeTodos(this.todos);
    return this.todos.map((todo) => ({ ...todo }));
  }

  getTodos(): TodoItem[] {
    return this.todos.map((todo) => ({ ...todo }));
  }

  proposeProjectHandoff(
    handoff: Omit<BrowserGatewayAskAgentProjectHandoff, "status">,
  ): BrowserGatewayAskAgentProjectHandoff {
    this.projectHandoff = { ...handoff, status: "pending" };
    return { ...this.projectHandoff };
  }

  getProjectHandoff(): BrowserGatewayAskAgentProjectHandoff | null {
    return this.projectHandoff ? { ...this.projectHandoff } : null;
  }

  cancelProjectHandoff(handoffId: string): boolean {
    if (!this.projectHandoff || this.projectHandoff.id !== handoffId) {
      return false;
    }
    this.projectHandoff = {
      ...this.projectHandoff,
      status: "cancelled",
    };
    return true;
  }

  markProjectHandoffLaunching(
    handoffId: string,
  ): BrowserGatewayAskAgentProjectHandoff | null {
    if (!this.projectHandoff || this.projectHandoff.id !== handoffId) {
      return null;
    }
    this.projectHandoff = {
      ...this.projectHandoff,
      status: "launching",
      error: undefined,
    };
    return { ...this.projectHandoff };
  }

  addReadGrant(
    grant: BrowserGatewayAskAgentReadGrant,
  ): BrowserGatewayAskAgentReadGrant[] {
    const existingIndex = this.readGrants.findIndex(
      (candidate) => candidate.rootPath === grant.rootPath,
    );
    if (existingIndex >= 0) {
      this.readGrants[existingIndex] = grant;
    } else {
      this.readGrants.push(grant);
    }
    return this.getReadGrants();
  }

  removeReadGrant(grantId: string): boolean {
    const index = this.readGrants.findIndex((grant) => grant.id === grantId);
    if (index === -1) return false;
    this.readGrants.splice(index, 1);
    return true;
  }

  /** Turn edits without asking on or off for a folder granted for commands. */
  setReadGrantEditsWithoutAsking(grantId: string, enabled: boolean): boolean {
    const grant = this.readGrants.find((candidate) => candidate.id === grantId);
    if (!grant || grant.access !== "commands") return false;
    grant.editsWithoutAsking = enabled;
    return true;
  }

  getReadGrants(): BrowserGatewayAskAgentReadGrant[] {
    return this.readGrants.map((grant) => ({ ...grant }));
  }

  setCommandPolicy(policy: {
    readonly approveForMe: boolean;
    readonly rules: readonly BrowserGatewayAskAgentCommandPolicy["rules"][number][];
    readonly destinations: readonly BrowserGatewayAskAgentCommandPolicy["destinations"][number][];
  }): void {
    this.commandPolicy = {
      approveForMe: policy.approveForMe,
      rules: policy.rules.map((rule) => ({ ...rule })),
      destinations: policy.destinations.map((rule) => ({ ...rule })),
    };
  }

  completeProjectHandoff(handoffId: string): boolean {
    if (!this.projectHandoff || this.projectHandoff.id !== handoffId) {
      return false;
    }
    this.projectHandoff = {
      ...this.projectHandoff,
      status: "completed",
      error: undefined,
    };
    return true;
  }

  failProjectHandoff(handoffId: string, error: string): boolean {
    if (!this.projectHandoff || this.projectHandoff.id !== handoffId) {
      return false;
    }
    this.projectHandoff = {
      ...this.projectHandoff,
      status: "failed",
      error,
    };
    return true;
  }

  /**
   * Attach a final-status card to the latest assistant message in the open
   * chat, or to `messageId` (in any chat) when a turn names its reply.
   */
  applyFinalMarker(
    marker: FinalMessageMarker | null,
    messageId?: string,
  ): boolean {
    if (!marker) return false;
    if (messageId !== undefined) {
      const message = this.getAssistantMessage(messageId);
      if (!message) return false;
      message.finalMarker = marker;
      return true;
    }
    const session = this.getActiveSession();
    for (let i = session.messages.length - 1; i >= 0; i--) {
      const message = session.messages[i];
      if (message?.role !== "assistant") continue;
      session.messages[i] = { ...message, finalMarker: marker };
      return true;
    }
    return false;
  }

  private clearEphemeralUiState(): void {
    this.questionRequest = null;
    this.questionProgress = null;
    this.formElicitation = null;
    this.todos = [];
    this.projectHandoff = null;
  }

  private syncReasoningEffortForCurrentModel(): void {
    this.reasoningEffort =
      this.preferredReasoningEffort ?? this.reasoningEffort;
    const model = this.availableModels.find(
      (candidate) => candidate.id === this.model,
    );
    if (
      model?.reasoningEfforts?.length &&
      !model.reasoningEfforts.includes(this.reasoningEffort)
    ) {
      this.reasoningEffort =
        model.defaultReasoningEffort ?? model.reasoningEfforts[0] ?? "none";
    }
  }

  appendUserMessage(params: {
    id?: string;
    text: string;
    now: number;
    displayMedia?: ChatMessage["displayMedia"];
    media?: ChatMessage["media"];
  }): ChatMessage {
    const text = params.text.trim();
    const hasMedia =
      Boolean(params.media?.images?.length) ||
      Boolean(params.media?.documents?.length);
    if (!text && !hasMedia) {
      throw new Error("browser_gateway_ask_agent_empty_message");
    }
    const session = this.getActiveSession(params.now);
    const message: ChatMessage = {
      id: params.id?.trim() || this.nextMessageId(session, "ask-agent-user"),
      role: "user",
      content: text,
      timestamp: params.now,
      blocks: [{ type: "text", text }],
      ...(params.displayMedia ? { displayMedia: params.displayMedia } : {}),
      ...(params.media ? { media: params.media } : {}),
    };
    session.messages.push(message);
    session.lastActiveAt = params.now;
    if (session.title === "Ask Agent") {
      session.title = this.deriveSessionTitle(text);
    }
    return message;
  }

  /**
   * Append a finished, host-projected message (for example a background
   * agent's result card) to a session, which need not be the active one.
   */
  appendSessionMessage(
    sessionId: string,
    params: Pick<ChatMessage, "role" | "content" | "blocks"> & { now: number },
  ): ChatMessage | undefined {
    const session = this.sessions.find(
      (candidate) => candidate.id === sessionId,
    );
    if (!session) return undefined;
    const message: ChatMessage = {
      id: this.nextMessageId(session, `ask-agent-${params.role}`),
      role: params.role,
      content: params.content,
      timestamp: params.now,
      blocks: params.blocks,
    };
    session.messages.push(message);
    session.lastActiveAt = params.now;
    return message;
  }

  /**
   * Insert or replace a host-projected session (for example a chat a
   * scheduled job is running) without switching chats or changing the
   * streaming state. The session object is kept, not copied, so later
   * message updates through this store reach the caller's copy too.
   */
  upsertSession(session: BrowserGatewayAskAgentPersistedSession): void {
    const index = this.sessions.findIndex(
      (candidate) => candidate.id === session.id,
    );
    if (index >= 0) this.sessions[index] = session;
    else this.sessions.unshift(session);
  }

  startAssistantMessage(params: {
    now: number;
    text?: string;
    memoryDisclosure?: ChatMessage["memoryDisclosure"];
    /** A session other than the active one; it is not marked streaming. */
    sessionId?: string;
  }): ChatMessage {
    const text = params.text ?? "";
    const target =
      params.sessionId === undefined
        ? undefined
        : this.sessions.find((candidate) => candidate.id === params.sessionId);
    if (params.sessionId !== undefined && !target) {
      throw new Error("browser_gateway_ask_agent_session_not_found");
    }
    const session = target ?? this.getActiveSession(params.now);
    const message: ChatMessage = {
      id: this.nextMessageId(session, "ask-agent-assistant"),
      role: "assistant",
      content: text,
      timestamp: params.now,
      blocks: [{ type: "text", text }],
      ...(params.memoryDisclosure
        ? { memoryDisclosure: params.memoryDisclosure }
        : {}),
    };
    session.messages.push(message);
    session.lastActiveAt = params.now;
    if (session.id === this.activeSessionId) this.streaming = true;
    return message;
  }

  /**
   * Mark an existing assistant message as streaming again, for a turn that
   * resumes in the same reply (for example after an ask_user answer). Only a
   * message in the open chat sets the streaming state.
   */
  resumeAssistantMessage(messageId: string, now = Date.now()): boolean {
    const session = this.sessions.find(
      (candidate) => candidate.id === this.activeSessionId,
    );
    const message = session?.messages.find(
      (candidate) =>
        candidate.id === messageId && candidate.role === "assistant",
    );
    if (!session || !message) return false;
    session.lastActiveAt = now;
    this.streaming = true;
    return true;
  }

  /** Whether the given session's transcript holds this message. */
  sessionHasMessage(sessionId: string, messageId: string): boolean {
    return (
      this.sessions
        .find((session) => session.id === sessionId)
        ?.messages.some((message) => message.id === messageId) ?? false
    );
  }

  getAssistantMessageText(messageId: string): string {
    return this.getAssistantMessage(messageId)?.content ?? "";
  }

  appendAssistantDelta(messageId: string, delta: string): void {
    if (!delta) return;
    const message = this.findMessage(messageId);
    if (!message) return;
    message.content = `${message.content}${delta}`;
    this.appendAssistantTextBlock(message, delta);
  }

  /**
   * Reasoning steps render as Thinking blocks, in stream order between text
   * and tool calls, so the transcript can fold completed runs into Activity
   * like VS Code. They are display-only: model history uses `content`.
   */
  startAssistantThinking(params: {
    messageId: string;
    thinkingId: string;
  }): void {
    const message = this.getAssistantMessage(params.messageId);
    if (!message || this.findThinkingBlock(message, params.thinkingId)) return;
    this.dropEmptyLeadingTextBlock(message);
    message.blocks.push({
      type: "thinking",
      id: params.thinkingId,
      text: "",
      complete: false,
    });
  }

  appendAssistantThinkingDelta(params: {
    messageId: string;
    thinkingId: string;
    text: string;
  }): void {
    if (!params.text) return;
    const message = this.getAssistantMessage(params.messageId);
    if (!message) return;
    const index = message.blocks.findIndex(
      (block) => block.type === "thinking" && block.id === params.thinkingId,
    );
    if (index < 0) {
      // A delta whose start was missed still shows, like VS Code's reducer.
      this.dropEmptyLeadingTextBlock(message);
      message.blocks.push({
        type: "thinking",
        id: params.thinkingId,
        text: params.text,
        complete: false,
      });
      return;
    }
    const block = message.blocks[index];
    if (block.type !== "thinking") return;
    message.blocks[index] = { ...block, text: block.text + params.text };
  }

  finishAssistantThinking(params: {
    messageId: string;
    thinkingId: string;
  }): void {
    const message = this.getAssistantMessage(params.messageId);
    if (!message) return;
    message.blocks = settleThinkingBlocks(
      message.blocks,
      (block) => block.id === params.thinkingId,
    );
  }

  startAssistantToolCall(params: {
    messageId: string;
    toolCallId: string;
    toolName: string;
    input: unknown;
  }): void {
    const message = this.getAssistantMessage(params.messageId);
    if (!message) return;
    if (
      message.blocks.some(
        (block) => block.type === "tool_call" && block.id === params.toolCallId,
      )
    ) {
      return;
    }
    message.blocks.push({
      type: "tool_call",
      id: params.toolCallId,
      name: params.toolName,
      inputJson: JSON.stringify(params.input),
      result: "",
      complete: false,
    });
  }

  completeAssistantToolCall(params: {
    messageId: string;
    toolCallId: string;
    toolName: string;
    input: unknown;
    result: string;
    resultImages?: AskAgentResultImage[];
    resultDocuments?: Array<{ name: string; mimeType: string; data: string }>;
    durationMs: number;
  }): void {
    const message = this.getAssistantMessage(params.messageId);
    if (!message) return;
    let found = false;
    message.blocks = message.blocks.map((block) => {
      if (block.type !== "tool_call" || block.id !== params.toolCallId) {
        return block;
      }
      found = true;
      return {
        ...block,
        name: params.toolName,
        inputJson: block.inputJson || JSON.stringify(params.input),
        result: params.result,
        ...(params.resultImages ? { resultImages: params.resultImages } : {}),
        ...(params.resultDocuments
          ? { resultDocuments: params.resultDocuments }
          : {}),
        complete: true,
        durationMs: params.durationMs,
      };
    });
    if (!found) {
      message.blocks.push({
        type: "tool_call",
        id: params.toolCallId,
        name: params.toolName,
        inputJson: JSON.stringify(params.input),
        result: params.result,
        ...(params.resultImages ? { resultImages: params.resultImages } : {}),
        ...(params.resultDocuments
          ? { resultDocuments: params.resultDocuments }
          : {}),
        complete: true,
        durationMs: params.durationMs,
      });
    }
    const promotedDisplayMedia =
      params.toolName === "generate_image" ||
      params.toolName === "present_images"
        ? generatedResultImagesToDisplayMedia(
            params.resultImages,
            message.displayMedia?.images.length ?? 0,
            params.toolName === "present_images"
              ? "presented-image"
              : "generated-image",
          )
        : undefined;
    if (promotedDisplayMedia) {
      message.displayMedia = {
        images: [
          ...(message.displayMedia?.images ?? []),
          ...promotedDisplayMedia.images,
        ],
        documents: message.displayMedia?.documents ?? [],
      };
    }
    if (params.toolName === "ask_user") {
      this.appendQuestionAnswerBlockFromToolResult(
        message,
        params.toolCallId,
        params.result,
      );
    }
  }

  finishAssistantMessage(
    messageId: string,
    fallbackText?: string,
    memoryDisclosure?: ChatMessage["memoryDisclosure"],
  ): void {
    const message = this.findMessage(messageId);
    if (message) this.settleOpenThinking(message);
    if (message && memoryDisclosure) {
      message.memoryDisclosure = memoryDisclosure;
    }
    if (message && !message.content.trim() && fallbackText) {
      // Content keeps the reply in model history, memory, and copy.
      message.content = fallbackText;
      // A summary-only reply already renders in its final-status card; a
      // matching body block would show the same response twice.
      if (message.finalMarker?.summary?.trim() !== fallbackText.trim()) {
        this.setAssistantFallbackTextBlock(message, fallbackText);
      }
    }
    this.stopStreamingFor(messageId);
  }

  finishAssistantErrorMessage(params: {
    messageId: string;
    text: string;
    code: string;
    retryable: boolean;
    actions?: NonNullable<ChatMessage["error"]>["actions"];
    preserveCompletedAskUserBlocks?: boolean;
  }): void {
    const message = this.findMessage(params.messageId);
    if (message) {
      this.settleOpenThinking(message);
      const preservedBlocks = params.preserveCompletedAskUserBlocks
        ? message.blocks.filter(
            (block) =>
              (block.type === "tool_call" &&
                block.name === "ask_user" &&
                block.complete &&
                Boolean(block.result)) ||
              block.type === "question_answer",
          )
        : [];
      message.content = "";
      message.blocks = preservedBlocks;
      message.error = {
        message: params.text,
        retryable: params.retryable,
        code: params.code,
        ...(params.actions ? { actions: params.actions } : {}),
      };
    }
    this.stopStreamingFor(params.messageId);
  }

  /**
   * A finished message ends the open chat's streaming state, unless it
   * belongs to another chat (a turn still writing to the chat it started
   * in while the viewer works in this one).
   */
  private stopStreamingFor(messageId: string): void {
    const inOtherSession = this.sessions.some(
      (session) =>
        session.id !== this.activeSessionId &&
        session.messages.some((candidate) => candidate.id === messageId),
    );
    if (!inOtherSession) this.streaming = false;
  }

  appendAssistantMessage(params: { text: string; now: number }): ChatMessage {
    const message = this.startAssistantMessage({
      now: params.now,
      text: params.text,
    });
    this.finishAssistantMessage(message.id);
    return message;
  }

  sendMessage(
    request: BrowserGatewayAskAgentSendRequest,
  ): BrowserGatewayAskAgentSessionResponse {
    const text = request.text.trim();
    const hasMedia =
      Boolean(request.media?.images?.length) ||
      Boolean(request.media?.documents?.length);
    if (!text && !hasMedia) {
      throw new Error("browser_gateway_ask_agent_empty_message");
    }

    if (this.hasActiveUserMessageId(request.id)) {
      return this.buildResponse(
        request.now,
        request.theme,
        request.modelCredentialStatus,
        null,
        null,
      );
    }

    this.appendUserMessage({
      id: request.id,
      text,
      now: request.now,
      displayMedia: askAgentMediaToDisplayMedia(request.media),
      media: request.media,
    });

    const assistant =
      request.assistantText?.trim() ||
      this.buildAssistantResponse(request.modelCredentialStatus);
    this.appendAssistantMessage({ text: assistant, now: request.now });

    return this.buildResponse(
      request.now,
      request.theme,
      request.modelCredentialStatus,
      null,
      null,
    );
  }

  private buildResponse(
    now: number,
    theme: BrowserGatewayThemeSnapshot,
    modelCredentialStatus: BrowserGatewayModelCredentialStatus,
    approval: ApprovalRequest | null = null,
    memoryCandidateNudge: BrowserGatewayAskAgentMemoryCandidateNudge | null = null,
  ): BrowserGatewayAskAgentSessionResponse {
    const ownerRegistration = this.getOrRegisterOwner(
      now,
      modelCredentialStatus,
    );
    const owner = ownerRegistration.owner;

    const activeSession = this.getActiveSession(now);
    const session: CoreSessionSummaryDto = {
      sessionId: activeSession.id,
      title: activeSession.title,
      mode: "ask",
      model: this.model,
      lifecycle: "idle",
      owner,
      capabilities: ownerRegistration.capabilities,
      createdAt: activeSession.createdAt,
      updatedAt: activeSession.lastActiveAt,
    };

    const statusOverride = this.buildStatusOverride(modelCredentialStatus);

    const projectedMessages = this.getProjectedMessages();

    return {
      ok: true,
      ownerRegistration,
      session,
      snapshot: {
        ui: {
          approval,
          question: this.questionRequest,
          questionProgress: this.questionProgress,
          formElicitation: this.formElicitation
            ? structuredClone(this.formElicitation)
            : null,
          urlElicitation: null,
          recentEvents: [],
          mcpStatusInfos: [],
          memoryCandidateNudge,
          projectHandoff: this.projectHandoff,
          readGrants: this.getReadGrants(),
          commandPolicy: {
            approveForMe: this.commandPolicy.approveForMe,
            rules: this.commandPolicy.rules.map((rule) => ({ ...rule })),
            destinations: this.commandPolicy.destinations.map((rule) => ({
              ...rule,
            })),
          },
        },
        session: {
          repository: null,
          sessions: this.listSessions(),
          foreground: {
            sessionId: session.sessionId,
            title: session.title,
            mode: "ask",
            model: session.model,
            status: this.streaming ? "streaming" : "idle",
            streaming: this.streaming,
            messages: [],
            projectedMessages,
            statusOverride,
            thinkingEnabled: this.reasoningEffort !== "none",
            reasoningEffort: this.reasoningEffort,
            lastInputTokens: 0,
            lastOutputTokens: 0,
            lastCacheReadTokens: 0,
            estimatedTotalUsed: 0,
            messageQueue: (activeSession.queuedMessages ?? []).map(
              (message) => ({
                ...message,
                displayMedia: askAgentMediaToDisplayMedia(message),
              }),
            ),
            ...(this.options.additionalCapabilities?.some(
              (capability) =>
                capability.capabilityId ===
                  ASK_AGENT_QUEUE_INTERJECT_CAPABILITY &&
                capability.state === "enabled",
            )
              ? { queueInterjectionAvailable: true as const }
              : {}),
            questionRequest: this.questionRequest,
            detectedQuestion: null,
            todos: this.todos,
            debugInfo: null,
            systemPrompt: null,
            loadedInstructions: null,
            restoringSession: false,
            revertRecoveryNotice: null,
            condenseThreshold: 0.8,
            agentWriteApproval: "prompt",
          },
        },
        background: [],
        diffs: [],
        theme,
        modelsVersion: 0,
      },
    };
  }

  private findThinkingBlock(message: ChatMessage, thinkingId: string): boolean {
    return message.blocks.some(
      (block) => block.type === "thinking" && block.id === thinkingId,
    );
  }

  /** Close any Thinking block a stopped or finished reply left open. */
  private settleOpenThinking(message: ChatMessage): void {
    if (message.role !== "assistant") return;
    message.blocks = settleThinkingBlocks(message.blocks, () => true);
  }

  /**
   * A reply starts with an empty text placeholder. Once reasoning or a tool
   * call comes first, drop it so the rows render in stream order.
   */
  private dropEmptyLeadingTextBlock(message: ChatMessage): void {
    const first = message.blocks[0];
    if (
      message.blocks.length === 1 &&
      first?.type === "text" &&
      !first.text &&
      !message.content
    ) {
      message.blocks = [];
    }
  }

  private appendAssistantTextBlock(message: ChatMessage, text: string): void {
    const tail = message.blocks.at(-1);
    if (tail?.type === "text") {
      message.blocks[message.blocks.length - 1] = {
        ...tail,
        text: tail.text + text,
      };
    } else {
      message.blocks.push({ type: "text", text });
    }
  }

  private setAssistantFallbackTextBlock(
    message: ChatMessage,
    text: string,
  ): void {
    const first = message.blocks[0];
    if (first?.type === "text" && !first.text.trim()) {
      message.blocks[0] = { type: "text", text };
      return;
    }
    message.blocks.push({ type: "text", text });
  }

  private getAssistantMessage(messageId: string): ChatMessage | undefined {
    const message = this.findMessage(messageId);
    return message?.role === "assistant" ? message : undefined;
  }

  /**
   * A message in the active session, or else in any session: a turn keeps
   * writing to its own chat when the viewer switches to another one.
   */
  private findMessage(messageId: string): ChatMessage | undefined {
    const active = this.getActiveSession();
    const inActive = active.messages.find(
      (candidate) => candidate.id === messageId,
    );
    if (inActive) return inActive;
    for (const session of this.sessions) {
      if (session === active) continue;
      const message = session.messages.find(
        (candidate) => candidate.id === messageId,
      );
      if (message) return message;
    }
    return undefined;
  }

  private appendQuestionAnswerBlockFromToolResult(
    message: ChatMessage,
    toolCallId: string,
    result: string,
  ): void {
    try {
      const parsed = JSON.parse(result) as {
        responses?: Array<{
          question?: unknown;
          answer?: unknown;
          note?: unknown;
        }>;
      };
      const items = Array.isArray(parsed.responses)
        ? parsed.responses.flatMap((response) => {
            if (!response || typeof response !== "object") return [];
            const question =
              typeof response.question === "string" ? response.question : "";
            const answer = response.answer;
            if (
              answer !== null &&
              typeof answer !== "string" &&
              typeof answer !== "number" &&
              typeof answer !== "boolean" &&
              !(
                Array.isArray(answer) &&
                answer.every((item) => typeof item === "string")
              )
            ) {
              return [];
            }
            return [
              {
                question,
                answer,
                ...(typeof response.note === "string"
                  ? { note: response.note }
                  : {}),
              },
            ];
          })
        : [];
      if (items.length === 0) return;
      const answerIdx = message.blocks.findIndex(
        (block) =>
          block.type === "question_answer" && block.toolCallId === toolCallId,
      );
      const answerBlock = {
        type: "question_answer" as const,
        toolCallId,
        items,
      };
      if (answerIdx >= 0) {
        message.blocks[answerIdx] = answerBlock;
        return;
      }
      message.blocks.push(answerBlock);
    } catch {
      // Ignore malformed tool results; raw result remains in the tool block.
    }
  }

  private getActiveSession(
    now = Date.now(),
  ): BrowserGatewayAskAgentPersistedSession {
    const existing = this.sessions.find(
      (session) => session.id === this.activeSessionId,
    );
    if (existing) return existing;
    this.createSession(now);
    const created = this.sessions.find(
      (session) => session.id === this.activeSessionId,
    );
    if (!created) {
      throw new Error("browser_gateway_ask_agent_session_create_failed");
    }
    return created;
  }

  private nextSessionId(_now: number): string {
    if (this.sessions.length === 0) return BROWSER_GATEWAY_ASK_AGENT_SESSION_ID;
    return `browser-gateway:ask-agent:${randomUUID()}`;
  }

  private nextMessageId(
    session: BrowserGatewayAskAgentPersistedSession,
    prefix: string,
  ): string {
    const sequence = session.nextMessageSequence++;
    return `${prefix}-${session.createdAt}-${sequence}`;
  }

  private deriveSessionTitle(text: string): string {
    const normalized = text.replace(/\s+/g, " ").trim();
    if (!normalized) return "Ask Agent";
    return normalized.length > 60 ? `${normalized.slice(0, 57)}…` : normalized;
  }

  private toSessionSummary(
    session: BrowserGatewayAskAgentPersistedSession,
  ): BrowserGatewayAskAgentSessionSummary {
    return {
      id: session.id,
      mode: "ask",
      model: this.model,
      title: session.title,
      messageCount: session.messages.length,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      createdAt: session.createdAt,
      lastActiveAt: session.lastActiveAt,
    };
  }

  private buildStatusOverride(
    _modelCredentialStatus: BrowserGatewayModelCredentialStatus,
  ): string | null {
    return null;
  }

  private buildAssistantResponse(
    modelCredentialStatus: BrowserGatewayModelCredentialStatus,
  ): string {
    if (modelCredentialStatus.state === "ready") {
      return "I received your message and the browser gateway has cached model credentials, but no model turn was run for this request.";
    }
    if (modelCredentialStatus.state === "not_required") {
      return "I received your message and the browser gateway model is available without credentials, but no model turn was run for this request.";
    }
    if (modelCredentialStatus.state === "refresh_required") {
      return `I received your message, but cached model credentials need refresh before Ask Agent can answer. ${modelCredentialStatus.reason}`;
    }
    return `I received your message, but Ask Agent needs model credentials before it can answer. ${modelCredentialStatus.reason}`;
  }

  private getOrRegisterOwner(
    now: number,
    modelCredentialStatus: BrowserGatewayModelCredentialStatus,
  ): CoreOwnerRegistrationDto {
    const ownerGenerationId =
      this.options.ownerGenerationId ??
      BROWSER_GATEWAY_ASK_AGENT_OWNER_GENERATION_ID;
    const capabilities = getAskAgentCapabilities(
      modelCredentialStatus,
      this.options.additionalCapabilities ?? [],
    );
    const existing = this.ownerRegistry.heartbeat({
      ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
      ownerGenerationId,
      capabilities,
      now,
    });
    if (existing) return existing;

    return this.ownerRegistry.register({
      ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
      ownerKind: "browser-gateway",
      displayName: "Browser Gateway Ask Agent",
      scope: {
        kind: "projectless",
        scopeId: BROWSER_GATEWAY_ASK_AGENT_SCOPE_ID,
        displayName: "Ask Agent",
      },
      ownerGenerationId,
      capabilities,
      processId: process.pid,
      now,
    });
  }
}
