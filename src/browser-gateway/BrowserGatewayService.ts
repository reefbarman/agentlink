import * as vscode from "vscode";

import type { AgentSessionManager } from "../agent/AgentSessionManager.js";
import {
  getChatTabViewStatus,
  isChatTabSessionBusy,
  type ChatWorkspaceViewSnapshot,
} from "@agentlink/protocol/chat-workspace";
import { getLatestTodoState } from "../agent/todoTool.js";
import type { AgentMessage, SessionInfo } from "../agent/types.js";

import type {
  StructuredQuestionProgress,
  StructuredQuestionRequest,
} from "@agentlink/protocol/structured-question";
import type { ChatStateSnapshot as ChatState } from "@agentlink/protocol/chat-state";
import type { ChatProjectInfo } from "@agentlink/protocol/chat-catalog";
import type { ChatSessionHistorySummary as SessionSummary } from "@agentlink/protocol/chat-session-history";
import type {
  ChatMessage,
  TodoItem,
} from "@agentlink/protocol/chat-transcript";
import {
  agentMessagesToChatMessages,
  type AppState,
} from "../shared/chatProjection.js";
import type { BrowserGatewayOwnerCommandBody } from "@agentlink/protocol/browser-gateway-owner-command-body";
import { encodeTranscriptMessageDetail } from "./dataPlane/transcriptBlockDetail.js";
import { boundTranscriptMediaForWire } from "./wireTranscriptMedia.js";
import type { BrowserGatewayDetachedSessionSelection } from "@agentlink/protocol/browser-gateway-detached-session-selection";
import type { BrowserGatewayThemeSnapshot } from "@agentlink/protocol/browser-gateway-theme";
import type { BgSessionInfo } from "@agentlink/protocol/background-result";
import {
  getDevelopmentStreamingBaselineMetrics,
  type StreamingBaselineMetrics,
  utf8ByteLength,
} from "../shared/streamingBaselineMetrics.js";

import type { ChatViewProvider } from "../agent/ChatViewProvider.js";
import type { BrowserGatewayInstanceStatusSummary } from "./protocol.js";
import type { BrowserGatewayChatWorkspaceSummary } from "./dataPlane/protocol.js";
import type { McpFormElicitationRequest } from "@agentlink/protocol/mcp-elicitation";
import type { McpUrlElicitationRequest } from "@agentlink/protocol/mcp-url-elicitation";
import type {
  AgentUiEvent,
  ReadableAgentUiEventHub,
  SessionUiEvent,
} from "../agent/AgentUiPublisher.js";

import type { ApprovalRequest } from "@agentlink/protocol/approval-transport";
import type { CommandApprovalPolicy } from "@agentlink/protocol/command-approval-policy";

import {
  diffSnapshotHub,
  type DiffSnapshotPreview,
} from "./DiffSnapshotHub.js";
import type { BrowserGatewayRepositoryInfo } from "./BrowserGatewayRepositoryObserver.js";
import type {
  BrowserGatewayOwnerProjectionReadSet,
  BrowserGatewayOwnerProjectionSourceKind,
  BrowserGatewayOwnerProjectionSources,
} from "./dataPlane/ownerProjectionSources.js";

export type { BrowserGatewayRepositoryInfo } from "./BrowserGatewayRepositoryObserver.js";
export type { BrowserGatewayDetachedSessionSelection } from "@agentlink/protocol/browser-gateway-detached-session-selection";

const REPOSITORY_INFO_CACHE_MS = 1_000;
const DEFAULT_FOREGROUND_PUBLICATION_COALESCE_MS = 150;

interface BrowserGatewayServiceTimerOptions {
  foregroundCoalesceMs?: number;
  setTimeout?: (
    callback: () => void,
    timeoutMs: number,
  ) => ReturnType<typeof setTimeout>;
  clearTimeout?: (timer: ReturnType<typeof setTimeout>) => void;
}

export type QuestionProgressState = StructuredQuestionProgress;

export interface BrowserGatewayUiState {
  approval: ApprovalRequest | undefined;
  question: StructuredQuestionRequest | undefined;
  questionProgress: QuestionProgressState | undefined;
  formElicitation: McpFormElicitationRequest | undefined;
  urlElicitation: McpUrlElicitationRequest | undefined;
  recentEvents: AgentUiEvent[];
}

export interface BrowserGatewayWireState {
  approval: ApprovalRequest | null;
  question: StructuredQuestionRequest | null;
  questionProgress: QuestionProgressState | null;
  formElicitation: McpFormElicitationRequest | null;
  urlElicitation: McpUrlElicitationRequest | null;
  recentEvents: AgentUiEvent[];
  mcpStatusInfos: ReturnType<ChatViewProvider["getBrowserMcpStatusInfos"]>;
}

export type BrowserGatewayProjectInfo = ChatProjectInfo;

export interface BrowserGatewaySessionState {
  projects: BrowserGatewayProjectInfo[];
  defaultProjectId: string | null;
  sessions: SessionSummary[];
  chatWorkspace: BrowserGatewayChatWorkspaceSummary | null;
  repository: BrowserGatewayRepositoryInfo | null;
  foreground:
    | {
        sessionId: string;
        project: BrowserGatewayProjectInfo;
        title: string;
        originalPrompt?: string;
        mode: string;
        model: string;
        status: string;
        interactiveExecutionPhase?: import("../agent/types.js").InteractiveExecutionPhase;
        streaming: boolean;
        interrupted?: boolean;
        messages: AgentMessage[];
        projectedMessages: ChatMessage[];
        statusOverride: string | null;
        thinkingEnabled: boolean;
        reasoningEffort: import("../agent/providers/types.js").ReasoningEffort;
        serviceTier: import("@agentlink/protocol/model-catalog").CoreServiceTierSelection;
        lastInputTokens: number;
        lastOutputTokens: number;
        lastCacheReadTokens: number;
        estimatedTotalUsed: number;
        messageQueue: AppState["messageQueue"];
        autoContinue?: BrowserGatewayAutoContinueState;
        questionRequest: StructuredQuestionRequest | null;
        detectedQuestion: AppState["detectedQuestion"];
        todos: TodoItem[];
        mcpResourceWatches: AppState["mcpResourceWatches"];
        debugInfo: AppState["debugInfo"];
        systemPrompt: AppState["systemPrompt"];
        loadedInstructions: AppState["loadedInstructions"];
        restoringSession: AppState["restoringSession"];
        revertRecoveryNotice: AppState["revertRecoveryNotice"];
        contextBudget?: ChatState["contextBudget"];
        contextHealth: AppState["contextHealth"];
        condenseThreshold?: number;
        commandApprovalPolicy: CommandApprovalPolicy;
        approvalPolicy: NonNullable<ChatState["approvalPolicy"]>;
        approvalReviewer: NonNullable<ChatState["approvalReviewer"]>;
        executionPreset: NonNullable<ChatState["executionPreset"]>;
        configuredCommandApprovalPolicy: Exclude<
          CommandApprovalPolicy,
          "approve-for-me"
        >;
      }
    | undefined;
}

export interface BrowserGatewayWireSessionState {
  projects: BrowserGatewayProjectInfo[];
  defaultProjectId: string | null;
  sessions: SessionSummary[];
  chatWorkspace: BrowserGatewayChatWorkspaceSummary | null;
  repository: BrowserGatewayRepositoryInfo | null;
  foreground: {
    sessionId: string;
    project: BrowserGatewayProjectInfo;
    title: string;
    originalPrompt?: string;
    mode: string;
    model: string;
    status: string;
    interactiveExecutionPhase?: import("../agent/types.js").InteractiveExecutionPhase;
    streaming: boolean;
    interrupted?: boolean;
    projectedMessages: ChatMessage[];
    statusOverride: string | null;
    thinkingEnabled: boolean;
    reasoningEffort: import("../agent/providers/types.js").ReasoningEffort;
    serviceTier: import("@agentlink/protocol/model-catalog").CoreServiceTierSelection;
    lastInputTokens: number;
    lastOutputTokens: number;
    lastCacheReadTokens: number;
    estimatedTotalUsed: number;
    messageQueue: AppState["messageQueue"];
    /** Host-owned Auto Continue, shared with VS Code. */
    autoContinue?: BrowserGatewayAutoContinueState;
    questionRequest: StructuredQuestionRequest | null;
    detectedQuestion: AppState["detectedQuestion"];
    todos: TodoItem[];
    mcpResourceWatches: AppState["mcpResourceWatches"];
    debugInfo: AppState["debugInfo"];
    systemPrompt: AppState["systemPrompt"];
    loadedInstructions: AppState["loadedInstructions"];
    restoringSession: AppState["restoringSession"];
    revertRecoveryNotice: AppState["revertRecoveryNotice"];
    contextBudget?: ChatState["contextBudget"];
    contextHealth: AppState["contextHealth"];
    condenseThreshold?: number;
    agentWriteApproval: "prompt" | "session" | "project" | "global";
    commandApprovalPolicy: CommandApprovalPolicy;
    approvalPolicy: NonNullable<ChatState["approvalPolicy"]>;
    approvalReviewer: NonNullable<ChatState["approvalReviewer"]>;
    executionPreset: NonNullable<ChatState["executionPreset"]>;
    configuredCommandApprovalPolicy: Exclude<
      CommandApprovalPolicy,
      "approve-for-me"
    >;
  } | null;
}

export interface BrowserGatewayDetachedSessionUiState {
  approval: ApprovalRequest | null;
  question: StructuredQuestionRequest | null;
  questionProgress: QuestionProgressState | null;
  formElicitation: McpFormElicitationRequest | null;
  urlElicitation: McpUrlElicitationRequest | null;
}

export interface BrowserGatewayAutoContinueState {
  enabled: boolean;
  status: string;
}

/**
 * Provider-owned per-session state: queued browser messages for a session the
 * foreground projection does not track, and the shared Auto Continue toggle.
 */
export interface BrowserGatewayDetachedSessionOwnerState {
  messageQueue: AppState["messageQueue"];
  autoContinue?: BrowserGatewayAutoContinueState;
}

export interface BrowserGatewayDetachedSessionDetail {
  selection: BrowserGatewayDetachedSessionSelection;
  session: NonNullable<BrowserGatewayWireSessionState["foreground"]>;
  ui: BrowserGatewayDetachedSessionUiState;
  revertRecoveryState: ReturnType<
    AgentSessionManager["getRevertRecoveryState"]
  >;
}

export interface BrowserGatewaySnapshotState {
  ui: BrowserGatewayWireState;
  session: BrowserGatewayWireSessionState;
  background: BgSessionInfo[];
  diffs: DiffSnapshotPreview[];
  theme: BrowserGatewayThemeSnapshot;
  /**
   * Monotonic counter bumped when the provider model list/capabilities change
   * (e.g. Anthropic dynamic capability refresh). Browser clients re-fetch
   * `/api/models` when this changes — keeps model metadata in parity without a
   * dedicated event (Target A / Q7).
   */
  modelsVersion: number;
  /** Monotonic invalidation signal for the lazily fetched plugin manager. */
  pluginsVersion?: number;
}

export interface BrowserGatewaySnapshotPublication {
  readonly revision: number;
  readonly snapshot: BrowserGatewaySnapshotState;
  readonly serialized: string;
  readonly bytes: number;
}

export class BrowserGatewayService implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly onDidChangeEmitter =
    new vscode.EventEmitter<BrowserGatewaySnapshotPublication>();
  private readonly onDidChangeOwnerProjectionEmitter =
    new vscode.EventEmitter<BrowserGatewayOwnerProjectionSourceKind>();
  private foregroundInvalidationTimer:
    | ReturnType<typeof setTimeout>
    | undefined;
  private foregroundInvalidationGeneration = 0;
  private foregroundInvalidationPublishWithoutClients = false;
  private lastSerializedSnapshot = "";
  private snapshotRevision = 0;
  // Optional probe, set by the gateway server, reporting whether any browser
  // client is currently connected. Explicit invalidations skip snapshot work when
  // nobody is listening; newly connected clients receive a fresh connect snapshot.
  private hasActiveClientsProbe: (() => boolean) | undefined;
  private approval: ApprovalRequest | undefined;
  private approvalSessionId: string | undefined;
  private question: StructuredQuestionRequest | undefined;
  private questionSessionId: string | undefined;
  private questionProgress: QuestionProgressState | undefined;
  private formElicitation: McpFormElicitationRequest | undefined;
  private formElicitationSessionId: string | undefined;
  private urlElicitation: McpUrlElicitationRequest | undefined;
  private urlElicitationSessionId: string | undefined;
  private seededForegroundSessionId: string | undefined;
  private disposed = false;
  private recentEvents: AgentUiEvent[] = [];
  private modelsVersion = 0;
  private pluginsVersion = 0;
  private repositoryInfoCache:
    | { value: BrowserGatewayRepositoryInfo | null; expiresAt: number }
    | undefined;
  private getRepositoryInfoProvider: () => BrowserGatewayRepositoryInfo | null =
    () => null;
  private getChatWorkspaceSnapshot: () =>
    | ChatWorkspaceViewSnapshot
    | undefined = () => undefined;
  private getCommandApprovalPolicy: () => CommandApprovalPolicy = () => "safe";
  private getConfiguredCommandApprovalPolicy: (
    projectScope?: Parameters<
      ChatViewProvider["getConfiguredCommandApprovalPolicy"]
    >[0],
  ) => Exclude<CommandApprovalPolicy, "approve-for-me"> = () => "safe";

  readonly onDidChange = this.onDidChangeEmitter.event;

  /**
   * Register a probe used to skip explicit snapshot work when no browser client
   * is connected. The gateway server wires this to its active SSE client set.
   */
  setHasActiveClientsProbe(probe: (() => boolean) | undefined): void {
    this.hasActiveClientsProbe = probe;
  }

  /**
   * Register the provider-owned state for sessions the foreground projection
   * does not track, such as messages the browser queued on a VS Code tab that
   * is not focused.
   */
  setDetachedSessionStateProvider(
    getState: (sessionId: string) => BrowserGatewayDetachedSessionOwnerState,
  ): void {
    this.getDetachedSessionOwnerState = getState;
  }

  private getDetachedSessionOwnerState: (
    sessionId: string,
  ) => BrowserGatewayDetachedSessionOwnerState = () => ({ messageQueue: [] });

  constructor(
    private readonly uiEventHub: ReadableAgentUiEventHub,
    private readonly sessionManager: AgentSessionManager,
    private readonly getThemeSnapshot: () => BrowserGatewayThemeSnapshot,
    private readonly getAgentWriteApprovalState: (
      sessionId?: string,
    ) => ReturnType<ChatViewProvider["getBrowserAgentWriteApprovalState"]>,
    private readonly getThinkingEnabledState: () => ReturnType<
      ChatViewProvider["getBrowserThinkingEnabledState"]
    >,
    private readonly getReasoningEffortState: () => ReturnType<
      ChatViewProvider["getBrowserReasoningEffortState"]
    >,
    private readonly getProjectedForegroundState: () => ReturnType<
      ChatViewProvider["getBrowserProjectedForegroundState"]
    >,
    private readonly getMcpStatusInfos: () => ReturnType<
      ChatViewProvider["getBrowserMcpStatusInfos"]
    >,
    private readonly maxRecentEvents = 20,
    private readonly streamingMetrics: StreamingBaselineMetrics = getDevelopmentStreamingBaselineMetrics(
      "vscode-gateway",
      __DEV_BUILD__,
    ),
    private readonly timers: BrowserGatewayServiceTimerOptions = {},
  ) {
    this.seedForegroundUiState();

    this.disposables.push(
      uiEventHub.onDidPublish((event) => {
        this.applyEvent(event);
        this.onDidChangeOwnerProjectionEmitter.fire("ui");
        if (affectsChatTabAttention(event.event)) {
          this.onDidChangeOwnerProjectionEmitter.fire("sessions");
          this.invalidateBrowserSnapshot();
        }
      }),
      diffSnapshotHub.onDidChange(() => {
        this.onDidChangeOwnerProjectionEmitter.fire("diffs");
        this.invalidateBrowserSnapshot({ immediate: true });
      }),
    );
  }

  getCurrentThemeSnapshot(): BrowserGatewayThemeSnapshot {
    return this.getThemeSnapshot();
  }

  getOwnerProjectionSources(): BrowserGatewayOwnerProjectionSources {
    return {
      capture: () => this.captureOwnerProjectionReadSet(),
      findTranscriptMessage: (sessionId, messageId) =>
        this.findTranscriptMessage(sessionId, messageId),
      onDidChange: (listener) =>
        this.onDidChangeOwnerProjectionEmitter.event(listener),
    };
  }

  notifyOwnerProjectionSource(
    source: BrowserGatewayOwnerProjectionSourceKind,
  ): void {
    this.onDidChangeOwnerProjectionEmitter.fire(source);
  }

  setRepositoryInfoProvider(
    getRepositoryInfo: () => BrowserGatewayRepositoryInfo | null,
  ): void {
    this.getRepositoryInfoProvider = getRepositoryInfo;
    this.repositoryInfoCache = undefined;
  }

  setChatWorkspaceProvider(
    getSnapshot: () => ChatWorkspaceViewSnapshot | undefined,
    onDidChange: (listener: () => void) => { dispose(): void },
  ): void {
    this.getChatWorkspaceSnapshot = getSnapshot;
    this.disposables.push(
      onDidChange(() => {
        this.onDidChangeOwnerProjectionEmitter.fire("sessions");
        this.invalidateBrowserSnapshot();
      }),
    );
  }

  subscribeToRepositoryChanges(
    onDidChangeRepository: (listener: () => void) => { dispose(): void },
  ): void {
    this.disposables.push(
      onDidChangeRepository(() => {
        this.repositoryInfoCache = undefined;
        this.onDidChangeOwnerProjectionEmitter.fire("repository");
        this.invalidateBrowserSnapshot();
      }),
    );
  }

  setDefaultProject(projectId: string): boolean {
    return this.sessionManager.setBrowserPreferredProject(projectId);
  }

  getProjectAvailability(
    projectId: string,
  ): "available" | "unavailable" | "unknown" {
    const project = this.sessionManager
      .getWorkspaceProjects()
      .find((candidate) => candidate.id === projectId);
    if (!project) return "unknown";
    return project.availability.status === "available"
      ? "available"
      : "unavailable";
  }

  getSessionProjectId(sessionId: string): string | undefined {
    return (
      this.sessionManager.getSession(sessionId)?.projectScope.projectId ??
      this.sessionManager
        .listPersistedSessions()
        .find((session) => session.id === sessionId)?.projectScope?.projectId
    );
  }

  setCommandApprovalPolicyGetters(
    getEffective: () => ReturnType<
      ChatViewProvider["getBrowserCommandApprovalPolicy"]
    >,
    getConfigured: (
      projectScope?: Parameters<
        ChatViewProvider["getConfiguredCommandApprovalPolicy"]
      >[0],
    ) => ReturnType<ChatViewProvider["getConfiguredCommandApprovalPolicy"]>,
  ): void {
    this.getCommandApprovalPolicy = getEffective;
    this.getConfiguredCommandApprovalPolicy = getConfigured;
  }

  subscribeToProjectedForegroundChanges(
    onDidChangeProjectedForeground: (listener: () => void) => {
      dispose(): void;
    },
  ): void {
    this.disposables.push(
      onDidChangeProjectedForeground(() => {
        this.onDidChangeOwnerProjectionEmitter.fire("foreground");
        this.invalidateBrowserSnapshot();
      }),
    );
  }

  subscribeToSessionChanges(
    onDidChangeSessions: (listener: () => void) => { dispose(): void },
  ): void {
    this.disposables.push(
      onDidChangeSessions(() => {
        this.seedForegroundUiState();
        this.onDidChangeOwnerProjectionEmitter.fire("sessions");
        this.invalidateBrowserSnapshot();
      }),
    );
  }

  subscribeToSurfaceChanges(
    onDidChangeSurface: (
      listener: (kind: "background" | "mcp" | "plugins" | "theme") => void,
    ) => {
      dispose(): void;
    },
  ): void {
    this.disposables.push(
      onDidChangeSurface((kind) => {
        if (kind === "plugins") this.pluginsVersion += 1;
        this.onDidChangeOwnerProjectionEmitter.fire(kind);
        this.invalidateBrowserSnapshot({
          publishWithoutClients: kind === "theme",
        });
      }),
    );
  }

  invalidateBrowserSnapshot(
    options: { immediate?: boolean; publishWithoutClients?: boolean } = {},
  ): void {
    if (
      !options.publishWithoutClients &&
      this.hasActiveClientsProbe &&
      !this.hasActiveClientsProbe()
    ) {
      return;
    }

    if (options.immediate) {
      this.cancelPendingForegroundInvalidation();
      this.emitSnapshotIfChanged(options.publishWithoutClients);
      return;
    }

    this.foregroundInvalidationPublishWithoutClients ||=
      options.publishWithoutClients === true;
    if (this.foregroundInvalidationTimer) return;

    const generation = ++this.foregroundInvalidationGeneration;
    this.foregroundInvalidationTimer = this.scheduleTimeout(() => {
      if (generation !== this.foregroundInvalidationGeneration) return;
      this.foregroundInvalidationTimer = undefined;
      const publishWithoutClients =
        this.foregroundInvalidationPublishWithoutClients;
      this.foregroundInvalidationPublishWithoutClients = false;
      this.emitSnapshotIfChanged(publishWithoutClients);
    }, this.timers.foregroundCoalesceMs ?? DEFAULT_FOREGROUND_PUBLICATION_COALESCE_MS);
  }

  getUiState(): BrowserGatewayUiState {
    const ownPending = this.getForegroundOwnPendingUi();
    const question = this.getForegroundQuestion(ownPending);
    const questionProgress = this.getForegroundQuestionProgress(
      question?.id,
      ownPending,
    );
    const formElicitation = this.formElicitation ?? ownPending?.formElicitation;
    const urlElicitation = this.urlElicitation ?? ownPending?.urlElicitation;
    return {
      approval: this.approval ?? ownPending?.approval ?? undefined,
      question,
      questionProgress,
      formElicitation: formElicitation
        ? cloneFormElicitationRequest(formElicitation)
        : undefined,
      urlElicitation: urlElicitation ? { ...urlElicitation } : undefined,
      recentEvents: [...this.recentEvents],
    };
  }

  getSessionState(): BrowserGatewaySessionState {
    const projects = this.sessionManager
      .getWorkspaceProjects()
      .map((project) => ({
        projectId: project.id,
        displayName: project.name,
        availability:
          project.availability.status === "available"
            ? ("available" as const)
            : ("unavailable" as const),
      }));
    const defaultProjectId =
      this.sessionManager.getDefaultProjectScope()?.projectId ?? null;
    const projectsById = new Map(
      projects.map((project) => [project.projectId, project]),
    );
    const sessionInfos = this.sessionManager.getSessionInfos();
    const sessions = this.sessionManager
      .listPersistedSessions()
      .map((session) => {
        const projectId = session.projectScope?.projectId;
        const project = projectId
          ? (projectsById.get(projectId) ?? {
              projectId,
              displayName:
                session.projectScope?.displayName ?? "Project unavailable",
              availability: "unavailable" as const,
            })
          : undefined;
        return {
          id: session.id,
          project,
          mode: session.mode,
          model: session.model,
          title: session.title,
          messageCount: session.messageCount,
          totalInputTokens: session.totalInputTokens,
          totalOutputTokens: session.totalOutputTokens,
          createdAt: session.createdAt,
          lastActiveAt: session.lastActiveAt,
        };
      });
    const foreground = this.sessionManager.getForegroundSession();
    if (!foreground) {
      return {
        projects,
        defaultProjectId,
        sessions,
        chatWorkspace: this.createChatWorkspaceSummary(sessionInfos),
        repository: this.getRepositoryInfo(),
        foreground: undefined,
      };
    }

    const projected = this.getProjectedForegroundState();
    const projectedMatchesForeground =
      projected && projected.sessionId === foreground.id;
    // Loading persisted messages synchronously reads every attachment back from
    // disk (hundreds of megabytes in an image-heavy chat), and this runs on
    // every snapshot and status poll. Only do so when nothing is in memory.
    const liveMessages = foreground.getAllMessages();
    const sourceMessages =
      projectedMatchesForeground || liveMessages.length > 0
        ? liveMessages
        : (this.sessionManager.getPersistedSessionMessages(foreground.id) ??
          liveMessages);
    const foregroundAutoContinue = this.getDetachedSessionOwnerState(
      foreground.id,
    ).autoContinue;
    const configuredCommandApprovalPolicy =
      this.getConfiguredCommandApprovalPolicy(foreground.projectScope);
    const approvalMode = this.sessionManager.getSessionApprovalMode(
      foreground.id,
      configuredCommandApprovalPolicy,
    );

    const projectionStartedAt = this.streamingMetrics.enabled
      ? performance.now()
      : 0;
    // Deterministic ids keep repeated snapshots of an unchanged transcript
    // stable; random ids made the browser treat every snapshot as a new user
    // turn and yank the transcript back to the bottom.
    const projectedMessages = projectedMatchesForeground
      ? projected.projectedMessages
      : agentMessagesToChatMessages(sourceMessages, { baseIndex: 0 });
    if (this.streamingMetrics.enabled) {
      this.streamingMetrics.record({
        type: "message_projection",
        surface: "vscode-gateway",
        durationMs: performance.now() - projectionStartedAt,
        messageCount: projectedMessages.length,
      });
    }

    const firstUserMessage = (messages: readonly ChatMessage[]) =>
      messages.find((message) => message.role === "user")?.content;
    const foregroundProject = projectsById.get(
      foreground.projectScope.projectId,
    );
    const interactiveExecutionPhase = sessionInfos.find(
      (session) => session.id === foreground.id,
    )?.interactiveExecutionPhase;
    return {
      projects,
      defaultProjectId,
      sessions,
      chatWorkspace: this.createChatWorkspaceSummary(
        sessionInfos,
        projectedMatchesForeground ? projected : undefined,
      ),
      repository: this.getRepositoryInfo(),
      foreground: {
        sessionId: foreground.id,
        project: {
          projectId: foreground.projectScope.projectId,
          displayName: foreground.projectScope.displayName,
          availability:
            foreground.projectAvailability === "available" &&
            foregroundProject?.availability === "available"
              ? "available"
              : "unavailable",
        },
        title: foreground.title,
        originalPrompt:
          (projectedMatchesForeground ? projected.originalPrompt : undefined) ??
          firstUserMessage(projectedMessages) ??
          (projectedMatchesForeground
            ? firstUserMessage(
                agentMessagesToChatMessages(sourceMessages, { baseIndex: 0 }),
              )
            : undefined),
        mode: projectedMatchesForeground ? projected.mode : foreground.mode,
        model: projectedMatchesForeground ? projected.model : foreground.model,
        status: foreground.status,
        interactiveExecutionPhase,
        streaming:
          this.sessionManager.isTurnStarting?.(foreground.id) === true ||
          (projectedMatchesForeground
            ? projected.streaming
            : foreground.status === "streaming" ||
              foreground.status === "tool_executing" ||
              foreground.status === "awaiting_approval"),
        interrupted: projectedMatchesForeground
          ? Boolean(projected.interrupted)
          : Boolean(
              foreground.runState?.phase === "running" &&
              foreground.status !== "streaming" &&
              foreground.status !== "tool_executing" &&
              foreground.status !== "awaiting_approval",
            ),
        messages: sourceMessages,
        projectedMessages,
        statusOverride: projectedMatchesForeground
          ? projected.statusOverride
          : null,
        thinkingEnabled: projectedMatchesForeground
          ? projected.thinkingEnabled
          : this.getThinkingEnabledState(),
        reasoningEffort: projectedMatchesForeground
          ? projected.reasoningEffort
          : this.getReasoningEffortState(),
        serviceTier: projectedMatchesForeground
          ? projected.serviceTier
          : (foreground.serviceTier ?? "standard"),
        lastInputTokens: projectedMatchesForeground
          ? projected.lastInputTokens
          : foreground.lastInputTokens,
        lastOutputTokens: projectedMatchesForeground
          ? projected.lastOutputTokens
          : foreground.lastOutputTokens,
        lastCacheReadTokens: projectedMatchesForeground
          ? projected.lastCacheReadTokens
          : foreground.lastCacheReadTokens,
        estimatedTotalUsed: projectedMatchesForeground
          ? projected.estimatedTotalUsed
          : foreground.estimatedTotalUsed,
        messageQueue: projectedMatchesForeground ? projected.messageQueue : [],
        ...(foregroundAutoContinue
          ? { autoContinue: { ...foregroundAutoContinue } }
          : {}),
        questionRequest: projectedMatchesForeground
          ? projected.questionRequest
          : null,
        detectedQuestion: projectedMatchesForeground
          ? projected.detectedQuestion
          : null,
        todos: projectedMatchesForeground ? projected.todos : [],
        mcpResourceWatches:
          this.sessionManager.getMcpResourceWatches?.(foreground.id) ?? [],
        debugInfo: projectedMatchesForeground ? projected.debugInfo : null,
        systemPrompt: projectedMatchesForeground
          ? projected.systemPrompt
          : null,
        loadedInstructions: projectedMatchesForeground
          ? projected.loadedInstructions
          : null,
        restoringSession: projectedMatchesForeground
          ? projected.restoringSession
          : false,
        revertRecoveryNotice: projectedMatchesForeground
          ? projected.revertRecoveryNotice
          : null,
        contextBudget: projectedMatchesForeground
          ? projected.contextBudget
          : undefined,
        contextHealth: projectedMatchesForeground
          ? projected.contextHealth
          : null,
        condenseThreshold: projectedMatchesForeground
          ? projected.condenseThreshold
          : undefined,
        commandApprovalPolicy: projectedMatchesForeground
          ? (projected.commandApprovalPolicy ??
            approvalMode.commandApprovalPolicy)
          : approvalMode.commandApprovalPolicy,
        approvalPolicy: projectedMatchesForeground
          ? (projected.approvalPolicy ?? approvalMode.approvalPolicy)
          : approvalMode.approvalPolicy,
        approvalReviewer: projectedMatchesForeground
          ? (projected.approvalReviewer ?? approvalMode.approvalReviewer)
          : approvalMode.approvalReviewer,
        executionPreset: projectedMatchesForeground
          ? (projected.executionPreset ?? approvalMode.executionPreset)
          : approvalMode.executionPreset,
        configuredCommandApprovalPolicy,
      },
    };
  }

  getSerializableSessionDetail(
    selection: BrowserGatewayDetachedSessionSelection,
  ): BrowserGatewayDetachedSessionDetail | null {
    const workspace = this.getChatWorkspaceSnapshot();
    if (
      !workspace ||
      workspace.controllerEpoch !== selection.controllerEpoch ||
      !workspace.tabs.some(
        (tab) =>
          tab.tabId === selection.tabId &&
          tab.sessionId === selection.sessionId,
      )
    ) {
      return null;
    }

    const session = this.sessionManager.getSession(selection.sessionId);
    if (!session) return null;

    // Detached detail is available only for materialized sessions. Prefer the
    // live in-memory transcript here so browser tabs do not lag the active tail
    // by the persistence interval used by the global foreground snapshot.
    const messages = session.getAllMessages();
    const projected = this.getProjectedForegroundState();
    const projectedMatchesSession = projected?.sessionId === session.id;
    const detachedOwnerState = this.getDetachedSessionOwnerState(session.id);
    const projectedMessages = projectedMatchesSession
      ? projected.projectedMessages
      : agentMessagesToChatMessages(messages, { baseIndex: 0 });
    const sessionInfo = this.sessionManager
      .getSessionInfos()
      .find((candidate) => candidate.id === session.id);
    const configuredCommandApprovalPolicy =
      this.getConfiguredCommandApprovalPolicy(session.projectScope);
    const approvalMode = this.sessionManager.getSessionApprovalMode(
      session.id,
      configuredCommandApprovalPolicy,
    );
    const ui = createDetachedSessionUiState(
      this.uiEventHub.getSnapshot(session.id),
    );
    const pendingQuestion = this.sessionManager.getPendingQuestionRecovery(
      session.id,
    );
    if (!ui.question && pendingQuestion) {
      ui.question = {
        id: pendingQuestion.questionRequestId,
        toolCallId: pendingQuestion.toolUseId,
        context: pendingQuestion.context,
        questions: structuredClone(pendingQuestion.questions),
      };
    }
    // Background work with no chat tab of its own is shown in every tab, as in
    // VS Code. Everything else stays in its owning session's tab: the browser
    // no longer borrows the focused session's cards for other tabs.
    const global = this.getGlobalBackgroundUi(session.id);
    if (!ui.approval && global.approval) {
      ui.approval = structuredClone(global.approval);
    }
    if (!ui.question && global.question) {
      ui.question = structuredClone(global.question);
      ui.questionProgress = global.questionProgress
        ? structuredClone(global.questionProgress)
        : null;
    }

    return {
      selection: { ...selection },
      session: {
        sessionId: session.id,
        project: {
          projectId: session.projectScope.projectId,
          displayName: session.projectScope.displayName,
          availability:
            session.projectAvailability === "available"
              ? "available"
              : "unavailable",
        },
        title: session.title,
        originalPrompt:
          (projectedMatchesSession ? projected.originalPrompt : undefined) ??
          projectedMessages.find((message) => message.role === "user")?.content,
        mode: projectedMatchesSession ? projected.mode : session.mode,
        model: projectedMatchesSession ? projected.model : session.model,
        status: session.status,
        interactiveExecutionPhase: sessionInfo?.interactiveExecutionPhase,
        streaming:
          this.sessionManager.isTurnStarting?.(session.id) === true ||
          (projectedMatchesSession
            ? projected.streaming
            : session.status === "streaming" ||
              session.status === "tool_executing" ||
              session.status === "awaiting_approval"),
        interrupted: projectedMatchesSession
          ? Boolean(projected.interrupted)
          : Boolean(
              session.runState?.phase === "running" &&
              session.status !== "streaming" &&
              session.status !== "tool_executing" &&
              session.status !== "awaiting_approval",
            ),
        projectedMessages: boundTranscriptMediaForWire(projectedMessages),
        statusOverride: projectedMatchesSession
          ? projected.statusOverride
          : null,
        contextHealth: projectedMatchesSession ? projected.contextHealth : null,
        thinkingEnabled: projectedMatchesSession
          ? projected.thinkingEnabled
          : session.reasoningEffort !== "none",
        reasoningEffort: projectedMatchesSession
          ? projected.reasoningEffort
          : session.reasoningEffort,
        serviceTier: projectedMatchesSession
          ? projected.serviceTier
          : (session.serviceTier ?? "standard"),
        lastInputTokens: projectedMatchesSession
          ? projected.lastInputTokens
          : session.lastInputTokens,
        lastOutputTokens: projectedMatchesSession
          ? projected.lastOutputTokens
          : session.lastOutputTokens,
        lastCacheReadTokens: projectedMatchesSession
          ? projected.lastCacheReadTokens
          : session.lastCacheReadTokens,
        estimatedTotalUsed: projectedMatchesSession
          ? projected.estimatedTotalUsed
          : session.estimatedTotalUsed,
        messageQueue: projectedMatchesSession
          ? projected.messageQueue
          : detachedOwnerState.messageQueue,
        ...(detachedOwnerState.autoContinue
          ? { autoContinue: { ...detachedOwnerState.autoContinue } }
          : {}),
        questionRequest: projectedMatchesSession
          ? (projected.questionRequest ?? ui.question)
          : ui.question,
        detectedQuestion: projectedMatchesSession
          ? projected.detectedQuestion
          : null,
        mcpResourceWatches:
          this.sessionManager.getMcpResourceWatches?.(session.id) ?? [],
        todos: projectedMatchesSession
          ? structuredClone(projected.todos)
          : structuredClone(getLatestTodoState(messages)),
        debugInfo: projectedMatchesSession ? projected.debugInfo : null,
        systemPrompt: projectedMatchesSession ? projected.systemPrompt : null,
        loadedInstructions: projectedMatchesSession
          ? projected.loadedInstructions
          : null,
        restoringSession: projectedMatchesSession
          ? projected.restoringSession
          : false,
        revertRecoveryNotice: projectedMatchesSession
          ? projected.revertRecoveryNotice
          : null,
        contextBudget: projectedMatchesSession
          ? projected.contextBudget
          : undefined,
        condenseThreshold: projectedMatchesSession
          ? projected.condenseThreshold
          : undefined,
        agentWriteApproval: this.getAgentWriteApprovalState(session.id),
        commandApprovalPolicy: projectedMatchesSession
          ? (projected.commandApprovalPolicy ??
            approvalMode.commandApprovalPolicy)
          : approvalMode.commandApprovalPolicy,
        approvalPolicy: projectedMatchesSession
          ? (projected.approvalPolicy ?? approvalMode.approvalPolicy)
          : approvalMode.approvalPolicy,
        approvalReviewer: projectedMatchesSession
          ? (projected.approvalReviewer ?? approvalMode.approvalReviewer)
          : approvalMode.approvalReviewer,
        executionPreset: projectedMatchesSession
          ? (projected.executionPreset ?? approvalMode.executionPreset)
          : approvalMode.executionPreset,
        configuredCommandApprovalPolicy,
      },
      ui,
      revertRecoveryState: this.sessionManager.getRevertRecoveryState(
        session.id,
      ),
    };
  }

  getSerializableState(): BrowserGatewayWireState {
    const ui = this.getUiState();
    return {
      approval: ui.approval ?? null,
      question: ui.question ?? null,
      questionProgress: ui.questionProgress ?? null,
      formElicitation: ui.formElicitation ?? null,
      urlElicitation: ui.urlElicitation ?? null,
      recentEvents: ui.recentEvents,
      mcpStatusInfos: this.getMcpStatusInfos(),
    };
  }

  getSerializableSessionState(): BrowserGatewayWireSessionState {
    const sessionState = this.getSessionState();
    // The browser renders only the projected transcript. Do not also serialize
    // raw AgentMessage[] here: long sessions otherwise cross the wire twice.
    return {
      projects: sessionState.projects,
      defaultProjectId: sessionState.defaultProjectId,
      sessions: sessionState.sessions,
      chatWorkspace: sessionState.chatWorkspace,
      repository: sessionState.repository,
      foreground: sessionState.foreground
        ? {
            sessionId: sessionState.foreground.sessionId,
            project: sessionState.foreground.project,
            title: sessionState.foreground.title,
            originalPrompt: sessionState.foreground.originalPrompt,
            mode: sessionState.foreground.mode,
            model: sessionState.foreground.model,
            status: sessionState.foreground.status,
            interactiveExecutionPhase:
              sessionState.foreground.interactiveExecutionPhase,
            streaming: sessionState.foreground.streaming,
            interrupted: sessionState.foreground.interrupted,
            projectedMessages: sessionState.foreground.projectedMessages,
            statusOverride: sessionState.foreground.statusOverride,
            thinkingEnabled: sessionState.foreground.thinkingEnabled,
            reasoningEffort: sessionState.foreground.reasoningEffort,
            serviceTier: sessionState.foreground.serviceTier,
            lastInputTokens: sessionState.foreground.lastInputTokens,
            lastOutputTokens: sessionState.foreground.lastOutputTokens,
            lastCacheReadTokens: sessionState.foreground.lastCacheReadTokens,
            estimatedTotalUsed: sessionState.foreground.estimatedTotalUsed,
            messageQueue: sessionState.foreground.messageQueue,
            ...(sessionState.foreground.autoContinue
              ? { autoContinue: sessionState.foreground.autoContinue }
              : {}),
            questionRequest: sessionState.foreground.questionRequest,
            detectedQuestion: sessionState.foreground.detectedQuestion,
            todos: sessionState.foreground.todos,
            mcpResourceWatches: sessionState.foreground.mcpResourceWatches,
            debugInfo: sessionState.foreground.debugInfo,
            systemPrompt: sessionState.foreground.systemPrompt,
            loadedInstructions: sessionState.foreground.loadedInstructions,
            restoringSession: sessionState.foreground.restoringSession,
            revertRecoveryNotice: sessionState.foreground.revertRecoveryNotice,
            contextBudget: sessionState.foreground.contextBudget,
            contextHealth: sessionState.foreground.contextHealth,
            condenseThreshold: sessionState.foreground.condenseThreshold,
            agentWriteApproval: this.getAgentWriteApprovalState(
              sessionState.foreground.sessionId,
            ),
            commandApprovalPolicy:
              sessionState.foreground.commandApprovalPolicy,
            approvalPolicy: sessionState.foreground.approvalPolicy,
            approvalReviewer: sessionState.foreground.approvalReviewer,
            executionPreset: sessionState.foreground.executionPreset,
            configuredCommandApprovalPolicy:
              sessionState.foreground.configuredCommandApprovalPolicy,
          }
        : null,
    };
  }

  getChatWorkspaceSummary(): BrowserGatewayChatWorkspaceSummary | null {
    const sessionInfos = this.sessionManager.getSessionInfos();
    const foreground = this.sessionManager.getForegroundSession();
    const projected = foreground ? this.getProjectedForegroundState() : null;
    const projectedMatchesForeground = Boolean(
      foreground && projected && projected.sessionId === foreground.id,
    );
    return this.createChatWorkspaceSummary(
      sessionInfos,
      projectedMatchesForeground ? projected : undefined,
    );
  }

  getInstanceStatusSummary(): BrowserGatewayInstanceStatusSummary {
    const ui = this.getUiState();
    const foreground = this.sessionManager.getForegroundSession();
    const projected = foreground ? this.getProjectedForegroundState() : null;
    const projectedMatchesForeground = Boolean(
      foreground && projected && projected.sessionId === foreground.id,
    );
    const status = foreground?.status;
    const statusOverride = projectedMatchesForeground
      ? (projected?.statusOverride ?? null)
      : null;
    const title = foreground?.title;
    const questionRequest = projectedMatchesForeground
      ? (projected?.questionRequest ?? null)
      : null;
    const streaming = foreground
      ? this.sessionManager.isTurnStarting?.(foreground.id) === true ||
        (projectedMatchesForeground
          ? Boolean(projected?.streaming)
          : status === "streaming" ||
            status === "tool_executing" ||
            status === "awaiting_approval")
      : false;

    if (status === "error") {
      return {
        kind: "error",
        label: "Error",
        detail: statusOverride ?? status,
        sessionTitle: title,
      };
    }

    if (
      ui.approval ||
      ui.question ||
      ui.formElicitation ||
      ui.urlElicitation ||
      questionRequest
    ) {
      return {
        kind: "awaiting_approval",
        label: ui.formElicitation
          ? "MCP Form"
          : ui.urlElicitation
            ? "MCP URL"
            : ui.question || questionRequest
              ? "Question"
              : "Approval",
        detail: statusOverride ?? "Awaiting response",
        sessionTitle: title,
      };
    }

    if (
      streaming ||
      status === "streaming" ||
      status === "tool_executing" ||
      status === "awaiting_approval"
    ) {
      return {
        kind: "working",
        label:
          status === "tool_executing"
            ? "Tool running"
            : status === "awaiting_approval"
              ? "Waiting"
              : "Working",
        detail:
          statusOverride ??
          (status === "awaiting_approval"
            ? "Awaiting interaction details"
            : status),
        sessionTitle: title,
      };
    }

    return {
      kind: "idle",
      label: "Idle",
      detail: statusOverride ?? status,
      sessionTitle: title,
    };
  }

  private findTranscriptMessage(
    sessionId: string,
    messageId: string,
  ): ChatMessage | undefined {
    const session = this.sessionManager.getSession(sessionId);
    if (!session) return undefined;
    const projected = this.getProjectedForegroundState();
    const messages =
      projected?.sessionId === session.id
        ? projected.projectedMessages
        : agentMessagesToChatMessages(session.getAllMessages(), {
            baseIndex: 0,
          });
    return messages.find((message) => message.id === messageId);
  }

  /** Resolves media that wire snapshots reference instead of inlining. */
  getTranscriptDetailContent(
    request: Extract<
      BrowserGatewayOwnerCommandBody,
      { kind: "transcript.block-detail" }
    >,
  ): Uint8Array {
    return encodeTranscriptMessageDetail(
      request,
      this.findTranscriptMessage(request.sessionId, request.messageId),
    );
  }

  /** Snapshot for HTTP and SSE clients, with large media left out. */
  getWireSnapshotState(): BrowserGatewaySnapshotState {
    const snapshot = this.getSerializableSnapshotState();
    const foreground = snapshot.session.foreground;
    if (!foreground) return snapshot;
    return {
      ...snapshot,
      session: {
        ...snapshot.session,
        foreground: {
          ...foreground,
          projectedMessages: boundTranscriptMediaForWire(
            foreground.projectedMessages,
          ),
        },
      },
    };
  }

  /** Full in-process snapshot. Never serialize it; use the wire snapshot. */
  getSerializableSnapshotState(): BrowserGatewaySnapshotState {
    return {
      ui: this.getSerializableState(),
      session: this.getSerializableSessionState(),
      background: this.sessionManager.getBgSessionInfos(),
      diffs: diffSnapshotHub.list().map((diff) => ({
        requestId: diff.requestId,
        filePath: diff.filePath,
        operation: diff.operation,
        originalPreview: diff.originalContent.slice(0, 600),
        proposedPreview: diff.proposedContent.slice(0, 600),
        outsideWorkspace: diff.outsideWorkspace,
        createdAt: diff.createdAt,
      })),
      theme: this.getThemeSnapshot(),
      modelsVersion: this.modelsVersion,
      pluginsVersion: this.pluginsVersion,
    };
  }

  /**
   * Signal that provider model metadata changed so browser clients re-fetch
   * `/api/models`. Bumps the snapshot's `modelsVersion` and invalidates immediately.
   */
  bumpModelsVersion(): void {
    this.modelsVersion += 1;
    this.onDidChangeOwnerProjectionEmitter.fire("model_catalog");
    this.invalidateBrowserSnapshot({ immediate: true });
  }

  dispose(): void {
    this.disposed = true;
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.cancelPendingForegroundInvalidation();
    this.clearInteractionState();
    this.seededForegroundSessionId = undefined;
    this.recentEvents = [];
    this.lastSerializedSnapshot = "";
    this.snapshotRevision = 0;
    this.onDidChangeEmitter.dispose();
    this.onDidChangeOwnerProjectionEmitter.dispose();
  }

  private captureOwnerProjectionReadSet(): BrowserGatewayOwnerProjectionReadSet {
    const snapshot = this.getSerializableSnapshotState();
    const foreground = snapshot.session.foreground;
    const interactionPayload = {
      approval: snapshot.ui.approval,
      question: snapshot.ui.question,
      questionProgress: snapshot.ui.questionProgress,
      formElicitation: snapshot.ui.formElicitation,
      urlElicitation: snapshot.ui.urlElicitation,
    };
    const interaction = snapshot.ui.approval
      ? {
          requestId: snapshot.ui.approval.id,
          kind: "approval" as const,
          payload: interactionPayload,
        }
      : snapshot.ui.question
        ? {
            requestId: snapshot.ui.question.id,
            kind: "question" as const,
            payload: interactionPayload,
            ...(snapshot.ui.question.backgroundTask
              ? { backgroundTask: snapshot.ui.question.backgroundTask }
              : {}),
            ...(snapshot.ui.questionProgress
              ? { step: snapshot.ui.questionProgress.step }
              : {}),
            totalSteps: snapshot.ui.question.questions.length,
          }
        : snapshot.ui.formElicitation
          ? {
              requestId: snapshot.ui.formElicitation.id,
              kind: "form" as const,
              payload: interactionPayload,
            }
          : snapshot.ui.urlElicitation
            ? {
                requestId: snapshot.ui.urlElicitation.id,
                kind: "url" as const,
                payload: interactionPayload,
              }
            : null;
    const background = snapshot.background.map((session) => ({
      sessionId: session.id,
      title: session.task,
      status: session.status,
      ...(session.lastActiveAt !== undefined
        ? { updatedAt: session.lastActiveAt }
        : {}),
    }));
    return {
      catalog: {
        projects: snapshot.session.projects,
        sessions: snapshot.session.sessions.map((session) => ({
          sessionId: session.id,
          projectId: session.project?.projectId ?? null,
          title: session.title,
          mode: session.mode,
          model: session.model,
          messageCount: session.messageCount,
          createdAt: session.createdAt,
          updatedAt: session.lastActiveAt,
        })),
        defaultProjectId: snapshot.session.defaultProjectId,
        foregroundSessionId: foreground?.sessionId ?? null,
        chatWorkspace: snapshot.session.chatWorkspace,
      },
      foreground: foreground
        ? {
            sessionId: foreground.sessionId,
            title: foreground.title,
            originalPrompt: foreground.originalPrompt,
            mode: foreground.mode,
            model: foreground.model,
            status: foreground.status,
            interactiveExecutionPhase: foreground.interactiveExecutionPhase,
            streaming: foreground.streaming,
            interrupted: foreground.interrupted,
            estimatedTokens: foreground.estimatedTotalUsed,
            statusOverride: foreground.statusOverride,
            thinkingEnabled: foreground.thinkingEnabled,
            reasoningEffort: foreground.reasoningEffort,
            serviceTier: foreground.serviceTier,
            lastInputTokens: foreground.lastInputTokens,
            lastOutputTokens: foreground.lastOutputTokens,
            lastCacheReadTokens: foreground.lastCacheReadTokens,
            contextBudget: foreground.contextBudget
              ? { ...foreground.contextBudget }
              : undefined,
            contextHealth: foreground.contextHealth
              ? {
                  memory: { ...foreground.contextHealth.memory },
                  retrieval: { ...foreground.contextHealth.retrieval },
                  index: { ...foreground.contextHealth.index },
                }
              : null,
            condenseThreshold: foreground.condenseThreshold,
            restoringSession: foreground.restoringSession,
            revertRecoveryNotice: foreground.revertRecoveryNotice
              ? { ...foreground.revertRecoveryNotice }
              : null,
            messages: foreground.projectedMessages,
            earlierCursor: null,
            hasEarlier: false,
            cursorBeforeMessage: (messageId) => {
              const index = foreground.projectedMessages.findIndex(
                (message) => message.id === messageId,
              );
              return `${foreground.sessionId}:${Math.max(0, index)}`;
            },
            queue: foreground.messageQueue,
            todos: foreground.todos,
            mcpResourceWatches: foreground.mcpResourceWatches,
          }
        : null,
      interaction,
      background,
      fleet: [],
      diffs: snapshot.diffs.map((diff) => ({
        requestId: diff.requestId,
        filePath: diff.filePath,
        operation: diff.operation,
        outsideWorkspace: diff.outsideWorkspace,
        createdAt: diff.createdAt,
      })),
      repository: snapshot.session.repository,
      theme: snapshot.theme,
      modelCatalogRevision: String(snapshot.modelsVersion),
      pluginCatalogRevision: String(snapshot.pluginsVersion),
      mcp: snapshot.ui.mcpStatusInfos.map((server) => ({
        name: server.name,
        status: server.status,
      })),
      policies: {
        agentWriteApproval: foreground?.agentWriteApproval ?? "prompt",
        commandApprovalPolicy: foreground?.commandApprovalPolicy ?? "safe",
        approvalPolicy: foreground?.approvalPolicy ?? "on-request",
        approvalReviewer: foreground?.approvalReviewer ?? "user",
        executionPreset: foreground?.executionPreset ?? "native-manual",
        configuredCommandApprovalPolicy:
          foreground?.configuredCommandApprovalPolicy ?? "safe",
      },
    };
  }

  private createChatWorkspaceSummary(
    sessionInfos: readonly SessionInfo[],
    projected?: ReturnType<
      ChatViewProvider["getBrowserProjectedForegroundState"]
    >,
  ): BrowserGatewayChatWorkspaceSummary | null {
    const workspace = this.getChatWorkspaceSnapshot();
    if (!workspace) return null;
    const sessionsById = new Map(
      sessionInfos.map((session) => [session.id, session]),
    );
    return {
      controllerEpoch: workspace.controllerEpoch,
      focusedTabId: workspace.focusedTabId,
      tabs: workspace.tabs.map((tab) => {
        const session = tab.sessionId
          ? sessionsById.get(tab.sessionId)
          : undefined;
        const pendingInput = tab.sessionId
          ? this.hasPendingSessionInput(tab.sessionId)
          : false;
        const lifecycleStatus = getChatTabViewStatus(session);
        const status =
          lifecycleStatus === "failed"
            ? lifecycleStatus
            : pendingInput
              ? "needs_input"
              : lifecycleStatus;
        const projectedMatches = projected?.sessionId === tab.sessionId;
        return {
          ...tab,
          status,
          busy:
            status !== "failed" &&
            (pendingInput || isChatTabSessionBusy(session)),
          needsAttention: status === "needs_input" || status === "failed",
          ...(session?.mode ? { mode: session.mode } : {}),
          ...(session?.model ? { model: session.model } : {}),
          ...(session?.interactiveExecutionPhase
            ? {
                interactiveExecutionPhase: session.interactiveExecutionPhase,
              }
            : {}),
          ...(projectedMatches
            ? {
                estimatedTokens: projected.estimatedTotalUsed,
                ...(projected.contextBudget?.contextWindow !== undefined
                  ? { maximumTokens: projected.contextBudget.contextWindow }
                  : {}),
              }
            : {}),
        };
      }),
    };
  }

  private hasPendingSessionInput(sessionId: string): boolean {
    return this.uiEventHub
      .getSnapshot(sessionId)
      .some(({ event }) => isPendingSessionInput(event));
  }

  /**
   * The foreground session's own pending cards, read from the per-session
   * event hub. The single-slot fields above can lose a card when another one
   * overwrites it or when the foreground session changes; the hub keeps every
   * pending request until it is resolved.
   */
  private getForegroundOwnPendingUi(): BrowserGatewayDetachedSessionUiState | null {
    if (this.disposed) return null;
    const sessionId = this.sessionManager.getForegroundSession()?.id;
    if (!sessionId) return null;
    return createDetachedSessionUiState(this.uiEventHub.getSnapshot(sessionId));
  }

  private sessionHasChatTab(sessionId: string): boolean {
    return Boolean(
      this.getChatWorkspaceSnapshot()?.tabs.some(
        (tab) => tab.sessionId === sessionId,
      ),
    );
  }

  /** Background cards from sessions with no chat tab, excluding one session. */
  private getGlobalBackgroundUi(excludeSessionId: string): {
    approval: ApprovalRequest | undefined;
    question: StructuredQuestionRequest | undefined;
    questionProgress: QuestionProgressState | undefined;
  } {
    const approval =
      this.approval?.backgroundTask &&
      this.approvalSessionId &&
      this.approvalSessionId !== excludeSessionId &&
      !this.sessionHasChatTab(this.approvalSessionId)
        ? this.approval
        : undefined;
    const question =
      this.question?.backgroundTask &&
      this.questionSessionId &&
      this.questionSessionId !== excludeSessionId &&
      !this.sessionHasChatTab(this.questionSessionId)
        ? this.question
        : undefined;
    return {
      approval,
      question,
      questionProgress:
        question && this.questionProgress?.id === question.id
          ? this.questionProgress
          : undefined,
    };
  }

  private getForegroundQuestion(
    ownPending: BrowserGatewayDetachedSessionUiState | null = this.getForegroundOwnPendingUi(),
  ): BrowserGatewayUiState["question"] {
    const foreground = this.sessionManager.getForegroundSession();
    const projected = this.getProjectedForegroundState();
    if (foreground && projected?.sessionId === foreground.id) {
      const foregroundQuestion = projected.questionRequest;
      if (foregroundQuestion) {
        return {
          id: foregroundQuestion.id,
          ...(foregroundQuestion.toolCallId
            ? { toolCallId: foregroundQuestion.toolCallId }
            : {}),
          context: foregroundQuestion.context,
          questions: foregroundQuestion.questions.map((question) => ({
            ...question,
          })),
          ...(foregroundQuestion.backgroundTask
            ? { backgroundTask: foregroundQuestion.backgroundTask }
            : {}),
        };
      }
    }

    if (this.question?.backgroundTask) {
      return {
        id: this.question.id,
        context: this.question.context,
        questions: this.question.questions.map((question) => ({ ...question })),
        backgroundTask: this.question.backgroundTask,
      };
    }

    // The projection only records a question asked while its session was
    // focused, and drops it when the focused session changes, so a question
    // asked in a tab that was not focused never reached the browser once that
    // tab was focused. The hub copy can be stale, so fall back to the session's
    // `awaiting_question` run state, which is cleared when it is answered.
    const pendingQuestion = foreground
      ? this.sessionManager.getPendingQuestionRecovery?.(foreground.id)
      : undefined;
    if (pendingQuestion) {
      const hubQuestion =
        ownPending?.question?.id === pendingQuestion.questionRequestId
          ? ownPending.question
          : undefined;
      return hubQuestion
        ? structuredClone(hubQuestion)
        : {
            id: pendingQuestion.questionRequestId,
            toolCallId: pendingQuestion.toolUseId,
            context: pendingQuestion.context,
            questions: structuredClone(pendingQuestion.questions),
          };
    }

    return undefined;
  }

  private getForegroundQuestionProgress(
    questionId: string | undefined,
    ownPending: BrowserGatewayDetachedSessionUiState | null = null,
  ): QuestionProgressState | undefined {
    if (
      questionId &&
      this.questionProgress?.id !== questionId &&
      ownPending?.questionProgress?.id === questionId
    ) {
      return structuredClone(ownPending.questionProgress);
    }
    // Progress is broadcast through the UI event hub, while the visible question
    // may come from the foreground projection. Both paths use the same request id.
    if (!questionId || this.questionProgress?.id !== questionId) {
      return undefined;
    }
    return {
      ...this.questionProgress,
      answers: { ...this.questionProgress.answers },
      notes: { ...this.questionProgress.notes },
    };
  }

  private getRepositoryInfo(): BrowserGatewayRepositoryInfo | null {
    const now = Date.now();
    if (this.repositoryInfoCache && this.repositoryInfoCache.expiresAt > now) {
      return this.repositoryInfoCache.value;
    }

    const value = this.getRepositoryInfoProvider();
    this.repositoryInfoCache = {
      value,
      expiresAt: now + REPOSITORY_INFO_CACHE_MS,
    };
    return value;
  }

  private seedForegroundUiState(): void {
    const sessionId = this.sessionManager.getForegroundSession()?.id;
    if (sessionId === this.seededForegroundSessionId) return;
    this.seededForegroundSessionId = sessionId;
    // Only background work with no chat tab of its own stays visible across a
    // focus change. A card owned by a tabbed session (accepted while that
    // session was focused) belongs to its own tab and must not mask or appear
    // in the newly focused session.
    const keepAcrossFocus = (ownerSessionId: string | undefined): boolean =>
      ownerSessionId === sessionId ||
      !ownerSessionId ||
      !this.sessionHasChatTab(ownerSessionId);
    const visibleBackgroundApproval =
      this.approval?.backgroundTask && keepAcrossFocus(this.approvalSessionId)
        ? this.approval
        : undefined;
    const visibleBackgroundApprovalSessionId = visibleBackgroundApproval
      ? this.approvalSessionId
      : undefined;
    // Keep a background question across a focus change the same way as a
    // background approval: nothing re-sends it, so clearing it here lost the
    // card for good and left the agent waiting.
    const visibleBackgroundQuestion =
      this.question?.backgroundTask &&
      this.questionSessionId !== sessionId &&
      keepAcrossFocus(this.questionSessionId)
        ? this.question
        : undefined;
    const visibleBackgroundQuestionSessionId = visibleBackgroundQuestion
      ? this.questionSessionId
      : undefined;
    const visibleBackgroundQuestionProgress =
      visibleBackgroundQuestion &&
      this.questionProgress?.id === visibleBackgroundQuestion.id
        ? this.questionProgress
        : undefined;
    this.clearInteractionState();
    this.approval = visibleBackgroundApproval;
    this.approvalSessionId = visibleBackgroundApprovalSessionId;
    this.question = visibleBackgroundQuestion;
    this.questionSessionId = visibleBackgroundQuestionSessionId;
    this.questionProgress = visibleBackgroundQuestionProgress;
    if (!sessionId) return;
    for (const event of this.uiEventHub.getSnapshot(sessionId)) {
      if (visibleBackgroundApproval && event.event.type === "showApproval") {
        continue;
      }
      if (
        visibleBackgroundQuestion &&
        (event.event.type === "agentQuestionRequest" ||
          event.event.type === "agentQuestionProgress")
      ) {
        continue;
      }
      this.applyEvent(event, false);
    }
  }

  private clearInteractionState(): void {
    this.approval = undefined;
    this.approvalSessionId = undefined;
    this.question = undefined;
    this.questionSessionId = undefined;
    this.questionProgress = undefined;
    this.formElicitation = undefined;
    this.formElicitationSessionId = undefined;
    this.urlElicitation = undefined;
    this.urlElicitationSessionId = undefined;
  }

  private applyEvent(envelope: SessionUiEvent, recordRecent = true): void {
    const { sessionId, event } = envelope;
    const selectedSessionId = this.sessionManager.getForegroundSession()?.id;
    const isSelectedSession = sessionId === selectedSessionId;
    // Background work is promoted to every tab only when its session has no
    // chat tab of its own. VS Code publishes a child agent's request under its
    // root chat tab's session, where the per-session detail already shows it;
    // promoting it as well put the card in whichever tab was being viewed.
    const isAttributedBackgroundRequest =
      ((event.type === "showApproval" &&
        Boolean(event.request.backgroundTask)) ||
        (event.type === "agentQuestionRequest" &&
          Boolean(event.backgroundTask))) &&
      (isSelectedSession || !this.sessionHasChatTab(sessionId));
    // Only approvals and questions can be Fleet-attributed background work.
    // Form and URL elicitations remain selected-session-only and are restored
    // from that session's snapshot when it becomes foreground.
    const matchesVisibleBackgroundInteraction =
      (event.type === "idle" && this.approvalSessionId === sessionId) ||
      ((event.type === "agentQuestionCleared" ||
        event.type === "agentQuestionProgress") &&
        this.questionSessionId === sessionId &&
        Boolean(this.question?.backgroundTask));
    if (
      !isSelectedSession &&
      !isAttributedBackgroundRequest &&
      !matchesVisibleBackgroundInteraction
    ) {
      return;
    }

    switch (event.type) {
      case "showApproval":
        this.approval = event.request;
        this.approvalSessionId = sessionId;
        break;
      case "idle":
        if (
          this.approvalSessionId === sessionId &&
          this.approval?.id === event.id
        ) {
          const clearedBackgroundApproval = Boolean(
            this.approval.backgroundTask,
          );
          this.approval = undefined;
          this.approvalSessionId = undefined;
          if (clearedBackgroundApproval && selectedSessionId) {
            for (const selectedEvent of this.uiEventHub.getSnapshot(
              selectedSessionId,
            )) {
              if (selectedEvent.event.type === "showApproval") {
                this.applyEvent(selectedEvent, false);
              }
            }
          }
        }
        break;
      case "agentQuestionRequest":
        this.question = {
          id: event.id,
          ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
          context: event.context,
          questions: event.questions,
          ...(event.backgroundTask
            ? { backgroundTask: event.backgroundTask }
            : {}),
        };
        this.questionSessionId = sessionId;
        this.questionProgress = undefined;
        break;
      case "agentQuestionCleared": {
        const matchesQuestion =
          this.questionSessionId === sessionId &&
          this.question?.id === event.id;
        if (matchesQuestion) {
          this.question = undefined;
          this.questionProgress = undefined;
          this.questionSessionId = undefined;
        }
        break;
      }
      case "agentQuestionProgress":
        if (
          this.questionSessionId === sessionId &&
          this.question?.id === event.id
        ) {
          this.questionProgress = {
            id: event.id,
            step: event.step,
            answers: { ...event.answers },
            notes: { ...event.notes },
            origin: event.origin,
          };
        }
        break;
      case "agentFormElicitationRequest":
        this.formElicitation = cloneFormElicitationRequest(event.request);
        this.formElicitationSessionId = sessionId;
        break;
      case "agentFormElicitationCleared":
        if (
          this.formElicitationSessionId === sessionId &&
          this.formElicitation?.id === event.id
        ) {
          this.formElicitation = undefined;
          this.formElicitationSessionId = undefined;
        }
        break;
      case "agentUrlElicitationRequest":
        this.urlElicitation = { ...event.request };
        this.urlElicitationSessionId = sessionId;
        break;
      case "agentUrlElicitationCleared":
        if (
          this.urlElicitationSessionId === sessionId &&
          this.urlElicitation?.id === event.id
        ) {
          this.urlElicitation = undefined;
          this.urlElicitationSessionId = undefined;
        }
        break;
    }

    if (!recordRecent) return;
    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxRecentEvents) {
      this.recentEvents.splice(
        0,
        this.recentEvents.length - this.maxRecentEvents,
      );
    }
    this.invalidateBrowserSnapshot({ immediate: true });
  }

  createSnapshotPublication(): BrowserGatewaySnapshotPublication {
    const snapshotStartedAt = this.streamingMetrics.enabled
      ? performance.now()
      : 0;
    const snapshot = this.getWireSnapshotState();
    this.recordSnapshotBuild(snapshot, snapshotStartedAt);
    const serializationStartedAt = this.streamingMetrics.enabled
      ? performance.now()
      : 0;
    const serialized = JSON.stringify(snapshot);
    const bytes = this.recordSerialization(serialized, serializationStartedAt);
    this.lastSerializedSnapshot = serialized;
    return this.createPublication(snapshot, serialized, bytes);
  }

  private cancelPendingForegroundInvalidation(): void {
    this.foregroundInvalidationGeneration += 1;
    this.foregroundInvalidationPublishWithoutClients = false;
    if (!this.foregroundInvalidationTimer) return;
    this.cancelTimeout(this.foregroundInvalidationTimer);
    this.foregroundInvalidationTimer = undefined;
  }

  private scheduleTimeout(
    callback: () => void,
    timeoutMs: number,
  ): ReturnType<typeof setTimeout> {
    return (this.timers.setTimeout ?? setTimeout)(callback, timeoutMs);
  }

  private cancelTimeout(timer: ReturnType<typeof setTimeout>): void {
    (this.timers.clearTimeout ?? clearTimeout)(timer);
  }

  private emitSnapshotIfChanged(publishWithoutClients = false): void {
    // No browser client connected → skip the snapshot build and serialization.
    // The server creates a fresh snapshot for each client on connect. Theme changes
    // bypass this gate while the server persists its shared theme cache.
    if (
      !publishWithoutClients &&
      this.hasActiveClientsProbe &&
      !this.hasActiveClientsProbe()
    ) {
      return;
    }
    const snapshotStartedAt = this.streamingMetrics.enabled
      ? performance.now()
      : 0;
    const snapshot = this.getWireSnapshotState();
    this.recordSnapshotBuild(snapshot, snapshotStartedAt);
    const serializationStartedAt = this.streamingMetrics.enabled
      ? performance.now()
      : 0;
    const serialized = JSON.stringify(snapshot);
    const bytes = this.recordSerialization(serialized, serializationStartedAt);
    if (serialized === this.lastSerializedSnapshot) {
      return;
    }
    this.lastSerializedSnapshot = serialized;
    this.onDidChangeEmitter.fire(
      this.createPublication(snapshot, serialized, bytes),
    );
  }

  private recordSnapshotBuild(
    snapshot: BrowserGatewaySnapshotState,
    startedAt: number,
  ): void {
    if (!this.streamingMetrics.enabled) return;
    this.streamingMetrics.record({
      type: "snapshot_build",
      surface: "vscode-gateway",
      durationMs: performance.now() - startedAt,
      messageCount: snapshot.session.foreground?.projectedMessages.length ?? 0,
    });
  }

  private createPublication(
    snapshot: BrowserGatewaySnapshotState,
    serialized: string,
    bytes: number,
  ): BrowserGatewaySnapshotPublication {
    this.snapshotRevision += 1;
    return {
      revision: this.snapshotRevision,
      snapshot,
      serialized,
      bytes,
    };
  }

  private recordSerialization(serialized: string, startedAt: number): number {
    const bytes = utf8ByteLength(serialized);
    if (this.streamingMetrics.enabled) {
      this.streamingMetrics.record({
        type: "serialization",
        surface: "vscode-gateway",
        durationMs: performance.now() - startedAt,
        bytes,
      });
    }
    return bytes;
  }
}

function affectsChatTabAttention(event: AgentUiEvent): boolean {
  switch (event.type) {
    case "showApproval":
    case "idle":
    case "agentQuestionRequest":
    case "agentQuestionCleared":
    case "agentFormElicitationRequest":
    case "agentFormElicitationCleared":
    case "agentUrlElicitationRequest":
    case "agentUrlElicitationCleared":
      return true;
    case "agentQuestionProgress":
      return false;
  }
}

function isPendingSessionInput(event: AgentUiEvent): boolean {
  return (
    event.type === "showApproval" ||
    event.type === "agentQuestionRequest" ||
    event.type === "agentFormElicitationRequest" ||
    event.type === "agentUrlElicitationRequest"
  );
}

function createDetachedSessionUiState(
  events: readonly SessionUiEvent[],
): BrowserGatewayDetachedSessionUiState {
  const state: BrowserGatewayDetachedSessionUiState = {
    approval: null,
    question: null,
    questionProgress: null,
    formElicitation: null,
    urlElicitation: null,
  };

  for (const { event } of events) {
    switch (event.type) {
      case "showApproval":
        state.approval = structuredClone(event.request);
        break;
      case "agentQuestionRequest":
        state.question = {
          id: event.id,
          ...(event.toolCallId ? { toolCallId: event.toolCallId } : {}),
          context: event.context,
          questions: structuredClone(event.questions),
          ...(event.backgroundTask
            ? { backgroundTask: event.backgroundTask }
            : {}),
        };
        break;
      case "agentQuestionProgress":
        if (state.question?.id === event.id) {
          state.questionProgress = {
            id: event.id,
            step: event.step,
            answers: structuredClone(event.answers),
            notes: { ...event.notes },
            origin: event.origin,
          };
        }
        break;
      case "agentFormElicitationRequest":
        state.formElicitation = cloneFormElicitationRequest(event.request);
        break;
      case "agentUrlElicitationRequest":
        state.urlElicitation = { ...event.request };
        break;
      case "idle":
      case "agentQuestionCleared":
      case "agentFormElicitationCleared":
      case "agentUrlElicitationCleared":
        break;
    }
  }

  return state;
}

function cloneFormElicitationRequest(
  request: McpFormElicitationRequest,
): McpFormElicitationRequest {
  return {
    ...request,
    fields: request.fields.map((field) => {
      if (field.kind === "single-select") {
        return {
          ...field,
          options: field.options.map((option) => ({ ...option })),
        };
      }
      if (field.kind === "multi-select") {
        return {
          ...field,
          options: field.options.map((option) => ({ ...option })),
          ...(field.default ? { default: [...field.default] } : {}),
        };
      }
      return { ...field };
    }),
  };
}
