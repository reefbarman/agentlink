import { Fragment, type CSSProperties, type JSX } from "preact";
import type { CoreServiceTierSelection } from "@agentlink/protocol/model-catalog";
import type { ChatSessionHistorySummary as SessionSummary } from "@agentlink/protocol/chat-session-history";
import type {
  ChatMessage,
  TodoItem,
} from "@agentlink/protocol/chat-transcript";
import type {
  ChatModeInfo as ModeInfo,
  ChatModelInfo as WebviewModelInfo,
  ChatProjectInfo as ProjectInfo,
  ChatReasoningEffort as ReasoningEffort,
  ChatSlashCommandInfo as SlashCommandInfo,
  ExplicitSkillSelection,
} from "@agentlink/protocol/chat-catalog";
import type { UserQuestion as Question } from "@agentlink/protocol/structured-question";

import type {
  McpElicitationFieldErrors,
  McpFormElicitationRequest,
} from "@agentlink/protocol/mcp-elicitation";
import type { McpUrlElicitationRequest } from "@agentlink/protocol/mcp-url-elicitation";
import type {
  McpConfigBatchMutation,
  McpConfigMutationResult,
  McpConfigSnapshot,
  McpManagerScope,
  McpManagerServerDraft,
  McpManagerView,
} from "@agentlink/protocol/mcp-manager";
import type { AgentPluginManagerSnapshot } from "@agentlink/protocol/agent-plugin-manager";
import type { DetectedQuestion } from "@agentlink/protocol/question-detection";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";

import type {
  ApprovalRequest,
  DecisionMessage,
} from "@agentlink/protocol/approval-transport";
import {
  ApprovalPanelEmbed,
  DEFAULT_APPROVAL_PANEL_HEIGHT,
  MIN_APPROVAL_PANEL_HEIGHT,
} from "../../agent/webview/components/ApprovalPanelEmbed";
import { ChatHeader } from "../../agent/webview/components/ChatHeader";
import { DesktopSidebar, storedSidebarWidth } from "./DesktopSidebar";
import { WorkspaceTabList } from "./WorkspaceTabList";
import {
  WORKSPACE_MAIN_INTERACTION_MESSAGE,
  WORKSPACE_TAB_ACTION_MESSAGE,
  WORKSPACE_TABS_HOST_MESSAGE,
  WORKSPACE_TABS_MESSAGE,
  isWorkspaceTabGroups,
  isWorkspaceTabAction,
  type WorkspaceTabAction,
  type WorkspaceTabGroup,
} from "./workspaceTabsBridge";
import { AssistantProjectSwitcher } from "./AssistantProjects";
import { AssistantHub } from "./AssistantJobs";
import { ChatTaskStrip, type ChatTaskCard } from "./AssistantTasks";
import { RememberedStrip, type RememberedCard } from "./AssistantMemory";
import { DesktopRemotePane } from "./DesktopRemotePane";
import { AssistantLauncher } from "./AssistantLauncher";
import type {
  DesktopAssistantState,
  DesktopMode,
  DesktopQuickAskSubmission,
  DesktopMcpManagerOpenRequest,
} from "../../shared/desktopBridge";
import { DesktopMoreActions } from "./DesktopMoreActions";
import { LiveLinkIndicator } from "../../agent/webview/components/LiveLinkIndicator";
import { ChatView } from "../../agent/webview/components/ChatView";
import type { TranscriptBlockDetailRequest } from "../dataPlane/transcriptBlockDetail";
import { RemoteToolDetailProvider } from "../../agent/webview/components/RemoteToolDetail";
import { MarkdownImageProvider } from "../../agent/webview/components/MarkdownImage";
import type {
  MarkdownImageResolution,
  MarkdownImageResolveRequest,
} from "../../shared/markdownImageSource";
import {
  loadRemoteDisplayImage,
  loadRemoteFinalResult,
  loadRemoteTranscriptBlockDetail,
  loadRemoteWorkSummary,
  requestDirectTranscriptDetail,
} from "./toolDetailTransport";
import { showFileOpenFailure } from "../../agent/webview/components/fileLinkFeedback";
import { ContextUsageRow } from "../../agent/webview/components/ContextUsageRow";
import { EnvironmentPanel } from "../../agent/webview/components/EnvironmentPanel";
import { ProviderUsagePanel } from "../../agent/webview/components/ProviderUsageBlock";
import type { ProviderUsageSnapshot } from "../../shared/providerUsage";
import { BackgroundSessionStrip } from "../../agent/webview/components/BackgroundSessionStrip";
import { ModelSetupCard } from "../../agent/webview/components/ModelSetupCard";
import { BrowserDiffViewer } from "./components/BrowserDiffViewer";
import { BrowserFileViewer } from "./components/BrowserFileViewer";
import { downloadTextFile } from "./downloadTextFile";
import { LazyAgentPluginManagerPanel } from "./components/LazyAgentPluginManagerPanel";
import { LazyMcpManagerPanel } from "./components/LazyMcpManagerPanel";
import {
  InputArea,
  type ComposerContextMode,
  type ComposerMedia,
  type MediaPickerSource,
} from "../../agent/webview/components/InputArea";
import { MessageQueuePanel } from "../../agent/webview/components/MessageQueuePanel";
import { useBrowserVoiceInput } from "./useBrowserVoiceInput";
import {
  QuestionCard,
  type QuestionComposerState,
} from "../../agent/webview/components/QuestionCard";
import { useQuestionDrafts } from "../../agent/webview/components/useQuestionDrafts";
import { SessionHistory } from "../../agent/webview/components/SessionHistory";
import { StreamingStatusBar } from "../../agent/webview/components/StreamingStatusBar";
import { TodoPanel } from "../../agent/webview/components/TodoPanel";
import { BrowserBackgroundTranscript } from "./components/BrowserBackgroundTranscript";

import {
  agentMessagesToChatMessages,
  type AppState,
  type LoadedInstructionDebugInfo,
} from "../../shared/chatProjection";
import { isForwardedBuiltinCommand } from "@agentlink/protocol/builtin-command-forwarding";
import { deriveModelSetupState } from "@agentlink/protocol/model-setup";
import { randomId } from "../../shared/randomId";
import type {
  EditInForkRequest,
  RewindToUserMessageRequest,
} from "../../shared/editInFork";
import {
  isWriteApprovalSelection,
  toHttpSelectionRequest,
  type WriteApprovalSelection,
} from "@agentlink/protocol/selection-commands";
import {
  isCommandApprovalPolicy,
  type CommandApprovalPolicy,
} from "@agentlink/protocol/command-approval-policy";
import type {
  TerminalApprovalPolicy,
  TerminalApprovalReviewer,
  TerminalExecutionPreset,
} from "@agentlink/protocol/terminal";
import { getDevelopmentStreamingBaselineMetrics } from "../../shared/streamingBaselineMetrics";

import { EmptyState, PaneCard, PaneHeader } from "../../shared/ui/Panes";
import { ChatActivityShelf } from "../../shared/ui/ChatActivityShelf";
import {
  McpResourceWatchPanel,
  McpResourcePendingIndicator,
  useMcpResourceWatchReveal,
} from "../../shared/ui/McpResourceUpdates";
import { SessionHandoffPanel } from "../../shared/ui/SessionHandoffPanel";
import type { SessionHandoffDraft } from "../../agent/sessionHandoff";

import { ReleaseUpdateIndicator } from "../../shared/ui/ReleaseUpdateIndicator";
import type { ReleaseUpdateState } from "../../updates/releaseUpdateTypes";
import type { ReleaseInstallState } from "../../updates/releaseInstall";
import { MemoryPanel } from "../../shared/ui/MemoryPanel";
import { memoryMutationError } from "../../shared/memoryMutationError";
import {
  McpFormElicitationCard,
  McpUrlElicitationCard,
} from "../../shared/ui/McpElicitationCard";
import type {
  ManageMemoryToolInput,
  ManageMemoryResult,
  MemoryArchiveV1,
  MemoryInspectionQueryRequest,
  MemoryPanelSnapshot,
} from "@agentlink/protocol/autonomous-memory";

import type { BrowserGatewayThemeSnapshot } from "@agentlink/protocol/browser-gateway-theme";
import type { RevertRecoveryNotice } from "@agentlink/protocol/session-hydration";
import type { BgSessionInfo } from "@agentlink/protocol/background-result";
import {
  normalizeBrowserGatewayDataPlaneMode,
  type BrowserGatewayDataPlaneMode,
} from "../browserGatewayDataPlaneMode";
import type { BrowserGatewayInstanceStatusSummary } from "../protocol";
import type {
  BrowserGatewayChatTabStatus,
  BrowserGatewayChatTabSummary,
  BrowserGatewayChatWorkspaceSummary,
} from "../dataPlane/protocol";
import type { BrowserGatewayDetachedSessionDetail } from "../BrowserGatewayService";
import {
  BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
  BROWSER_GATEWAY_ASK_AGENT_TAB_TITLE,
} from "../askAgentTabs";
import { BROWSER_GATEWAY_ASK_AGENT_SESSION_ID_PREFIX } from "../browserGatewayAskAgentIdentity";
import { ASK_AGENT_QUEUE_INTERJECT_CAPABILITY } from "../askAgentCapabilities";
import {
  RELAY_SHADOW_OVERRIDE_STORAGE_KEY,
  resolveRelayClientEnabled,
} from "./relay/relayClientSelection";
import {
  createRelaySourceEventPaintQueue,
  queueAcceptedRelaySourceEventPaint,
  type RelaySourceEventPaintMarker,
  useRelayGatewayConnection,
} from "./relay/useRelayGatewayConnection";
import { useGatewaySnapshotConnection } from "./useGatewaySnapshotConnection";
import {
  AskAgentSendTransport,
  AskAgentSendUnconfirmedError,
  type AskAgentSendResponse,
} from "./AskAgentSendTransport";
import {
  requestDirectSessionDetail,
  type BrowserGatewaySessionDetailRequest,
} from "./sessionDetailTransport";
import {
  BrowserGatewayNotificationTracker,
  browserGatewayNotificationPromptDismissed,
  notificationPermissionState,
  notificationsAvailable,
  readBrowserGatewayNotificationPreference,
  registerBrowserGatewayNotificationServiceWorker,
  requestBrowserGatewayNotificationPermission,
  showBrowserGatewayNotification,
  writeBrowserGatewayNotificationPreference,
  writeBrowserGatewayNotificationPromptDismissed,
  type BrowserGatewayNotificationPreference,
} from "./browserGatewayNotifications";

const DEFAULT_MAX_TOKENS = 200_000;

/** How often the Assistant refreshes chat and project status. */
const ASSISTANT_STATUS_REFRESH_MS = 5_000;
/** Why the Assistant kept a chat it was asked to delete, in plain words. */
const DELETE_SESSION_ERRORS: Readonly<Record<string, string>> = {
  ask_agent_turn_in_progress:
    "This chat is still working. Stop it first, then delete it.",
  session_busy: "This chat is still working. Stop it first, then delete it.",
  session_waiting:
    "This chat is waiting for your approval. Answer it first, then delete the chat.",
  session_agent_running:
    "A background agent in this chat is still running. Stop it first, then delete the chat.",
  session_command_running:
    "A command in this chat is still running. Stop it first, then delete the chat.",
  ask_agent_task_chat:
    "This chat belongs to a coding task. Delete the task in Tasks to delete its chat.",
};
const THEME_CACHE_KEY = "agentlink.browserGateway.themeSnapshot.v1";
const SIDE_PANE_WIDTH_KEY = "agentlink.browserGateway.sidePaneWidth.v1";
const SELECTION_CACHE_KEY = "agentlink.browserGateway.selection.v1";
const WORKSPACE_SELECTION_KEY = "agentlink.browserGateway.lastWorkspace.v1";
const TAB_FLASH_INTERVAL_MS = 1_000;
const TAB_FLASH_TITLE = "⚠ Action needed — AgentLink";
const DEFAULT_SIDE_PANE_PERCENT = 36;
const MIN_SIDE_PANE_PERCENT = 22;
const MAX_SIDE_PANE_PERCENT = 70;
const MIN_SIDE_PANE_WIDTH = 280;
const MIN_CHAT_PANE_WIDTH = 420;
const SIDE_PANE_KEYBOARD_STEP = 32;
// Phones (and iPhone Duo's outer screen and split view, ~385px) stay below
// 600px; the Duo's upright inner screen (669px) gets the tablet layout.
// Keep in sync with the phone-layout block in styles.css.
const MOBILE_LAYOUT_MEDIA_QUERY = "(max-width: 600px)";
const TOUCH_POINTER_MEDIA_QUERY = "(hover: none) and (pointer: coarse)";
/** Minimum spacing between detail refreshes for a tab VS Code has not focused. */
const DETACHED_DETAIL_REFRESH_MIN_INTERVAL_MS = 1_000;
/** Poll interval for a busy or waiting tab that VS Code has not focused. */
const DETACHED_DETAIL_POLL_INTERVAL_MS = 2_000;
const ASK_AGENT_MOBILE_MEDIA_PICKER_SOURCES: readonly MediaPickerSource[] = [
  "files",
  "photos",
  "camera",
];
const DISCONNECTED_INSTANCE_RETENTION_MS = 3 * 60 * 1_000;
const MAX_DETACHED_SESSION_DETAIL_CACHE_ENTRIES = 4;

/**
 * Run `callback` after the browser has had a chance to paint the current
 * update. Used to let a cheap frame (e.g. the tab switch highlight + loading
 * state) reach the screen before committing a render heavy enough to block
 * the main thread.
 */
function scheduleAfterNextPaint(callback: () => void): void {
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      window.setTimeout(callback, 0);
    });
  } else {
    window.setTimeout(callback, 0);
  }
}
const streamingBaselineMetrics = __DEV_BUILD__
  ? getDevelopmentStreamingBaselineMetrics("browser-webview", true)
  : undefined;
const queueRelaySourceEventPaint = streamingBaselineMetrics
  ? createRelaySourceEventPaintQueue({
      scheduleAfterNextPaint,
      record: (measurement) => {
        streamingBaselineMetrics.record({
          type: "source_event_paint",
          surface: "browser-webview",
          ...measurement,
        });
      },
    })
  : undefined;
const observeGatewayConnection = streamingBaselineMetrics
  ? (observation: {
      phase: "created" | "open" | "first_commit" | "error";
      elapsedMs: number;
    }) => {
      streamingBaselineMetrics.record({
        type: "browser_connection",
        surface: "browser-webview",
        ...observation,
      });
    }
  : undefined;

function serializeInstancesIgnoringLastSeen(
  instances: BrowserGatewayInstanceOption[],
): string {
  return JSON.stringify(
    instances.map(({ lastSeenAt: _lastSeenAt, ...rest }) => rest),
  );
}

/**
 * Pick the freshest `chatWorkspace` between the live snapshot cache and the
 * polled `/api/instances` list. Switching to another window previously reverted
 * to an old cached workspace until the next relay checkpoint arrived.
 */
function resolveInstanceChatWorkspace(
  polledWorkspace: BrowserGatewayChatWorkspaceSummary | null | undefined,
  polledAt: number | undefined,
  cached: { snapshot: GatewaySnapshot; updatedAt: number } | undefined,
  preferCachedOnTie: boolean,
): BrowserGatewayChatWorkspaceSummary | null | undefined {
  const cachedWorkspace = cached?.snapshot.session.chatWorkspace;
  if (!cachedWorkspace) return polledWorkspace;
  if (!polledWorkspace) return cachedWorkspace;
  const cachedAt = cached.updatedAt;
  const pollTime = polledAt ?? 0;
  if (pollTime > cachedAt) return polledWorkspace;
  if (cachedAt > pollTime) return cachedWorkspace;
  return preferCachedOnTie ? cachedWorkspace : polledWorkspace;
}

function dedupeBackgroundSessions(sessions: BgSessionInfo[]): BgSessionInfo[] {
  if (sessions.length <= 1) return sessions;

  const byId = new Map<string, BgSessionInfo>();
  let changed = false;
  for (const session of sessions) {
    if (byId.has(session.id)) {
      changed = true;
    }
    byId.set(session.id, session);
  }

  return changed ? Array.from(byId.values()) : sessions;
}

/** The VS Code host's Auto Continue state for one session. */
interface BrowserAutoContinueState {
  enabled: boolean;
  status: string;
}

const DEFAULT_BROWSER_MODES: ModeInfo[] = [
  { slug: "code", name: "Code", icon: "symbol-misc" },
  { slug: "architect", name: "Architect", icon: "symbol-misc" },
  { slug: "ask", name: "Ask", icon: "symbol-misc" },
  { slug: "debug", name: "Debug", icon: "symbol-misc" },
  { slug: "review", name: "Review", icon: "symbol-misc" },
];

type AskAgentCapabilityStatus = {
  capabilityId: string;
  state: string;
  reason?: string;
};

type AskAgentModelCatalogStatus = {
  source: "cached" | "fallback" | "unknown";
  publishedByOwnerId?: string;
  publishedAt?: number;
  modelCount: number;
};

type AskAgentStatusNotice = {
  kind: "info" | "warning";
  title: string;
  message: string;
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

type AskAgentAutonomousMemoryHealth = {
  status: "ready" | "degraded" | "unavailable";
  retrieval: "lexical-only" | "hybrid" | "unavailable";
  crud: boolean;
  auditUndo: boolean;
  recordCount: number;
  activeRecordCount: number;
  auditEventCount: number;
  reason?: string;
};

type AskAgentAutonomousMemoryDisposition =
  | "created"
  | "updated"
  | "same-fact"
  | "superseded"
  | "contested"
  | "forgotten"
  | "restored"
  | "undone"
  | "rejected-sensitive"
  | "rejected-quota"
  | "not-found"
  | "stale-revision";

type AskAgentAutonomousMemoryEvent = {
  id: string;
  operation:
    | "remember"
    | "update"
    | "supersede"
    | "forget"
    | "restore"
    | "undo";
  disposition: string;
  occurredAt: string;
  changes: Array<{
    recordId: string;
    before: { statement: string } | null;
    after: { statement: string } | null;
  }>;
  undoneAuditEventId?: string;
};

type AskAgentMemoryCandidateNudge = {
  id: string;
  sessionId: string;
  createdAt: number;
  kind: "preference" | "correction" | "gotcha" | "workflow";
  matchedPhrase: string;
  suggestedScope: "global";
  suggestedTier: "memory";
  title: string;
  rationale: string;
  content: string;
};

type AskAgentMemoryClearConfirmation = "idle" | "confirming";

function autonomousMemoryChanged(
  disposition: AskAgentAutonomousMemoryDisposition | undefined,
): boolean {
  return (
    disposition === "created" ||
    disposition === "updated" ||
    disposition === "same-fact" ||
    disposition === "superseded" ||
    disposition === "contested" ||
    disposition === "forgotten" ||
    disposition === "restored" ||
    disposition === "undone"
  );
}

type AskAgentProjectHandoff = {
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
};

type AskAgentReadGrant = {
  id: string;
  createdAt: number;
  rootPath: string;
  label: string;
  kind: "file" | "directory";
  access?: "read" | "read_commands" | "commands";
  editsWithoutAsking?: boolean;
};

type AskAgentCommandPolicy = {
  approveForMe: boolean;
  rules: Array<{
    id: string;
    pattern: string;
    mode: "prefix" | "exact" | "regex";
    decision: "allow" | "prompt" | "forbidden";
    scope: "session" | "project" | "global";
    root?: string;
    createdAt: number;
  }>;
  /** Older helpers do not send destination rules. */
  destinations?: Array<{
    id: string;
    protocol: "http" | "https" | "tcp";
    host: string;
    port: number;
    scope: "session" | "project" | "global";
    root?: string;
    createdAt: number;
  }>;
};

type BrowserGatewayInstanceOption = {
  instanceId: string;
  workspaceName: string;
  workspacePath: string;
  url: string;
  status?: BrowserGatewayInstanceStatusSummary;
  chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
  lastSeenAt: number;
  disconnectedAt?: number;
};

type BrowserLogicalTabSelection = BrowserGatewaySessionDetailRequest;

type StoredBrowserSelection =
  | { kind: "ask-agent" }
  | {
      kind: "workspace";
      instanceId: string;
      workspacePath?: string;
      logical?: BrowserLogicalTabSelection;
    };

type AskAgentSessionResponse = {
  ok: true;
  ownerRegistration?: {
    capabilities?: AskAgentCapabilityStatus[];
  };
  session?: {
    capabilities?: AskAgentCapabilityStatus[];
  };
  snapshot: GatewaySnapshot;
};

type GatewaySnapshotReadResult = {
  snapshot: GatewaySnapshot;
  askAgentCapabilities?: AskAgentCapabilityStatus[];
};

export type GatewaySnapshot = {
  ui: {
    approval: ApprovalRequest | null;
    question: {
      id: string;
      toolCallId?: string;
      context: string;
      questions: Question[];
      backgroundTask?: string;
    } | null;
    questionProgress: {
      id: string;
      step: number;
      answers: Record<string, string | string[] | number | boolean | undefined>;
      notes: Record<string, string>;
      origin: string;
    } | null;
    formElicitation: McpFormElicitationRequest | null;
    urlElicitation: McpUrlElicitationRequest | null;
    recentEvents: Array<{ type: string; id?: string }>;
    memoryCandidateNudge?: AskAgentMemoryCandidateNudge | null;
    projectHandoff?: AskAgentProjectHandoff | null;
    readGrants?: AskAgentReadGrant[];
    commandPolicy?: AskAgentCommandPolicy;
    mcpStatusInfos: Array<{
      name: string;
      status: string;
      error?: string;
      toolCount: number;
      resourceCount: number;
      promptCount: number;
      tools: Array<{ name: string; description?: string }>;
      awaitingSignIn?: boolean;
    }>;
  };
  session: {
    projects?: ProjectInfo[];
    defaultProjectId?: string | null;
    chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
    repository: {
      projectId: string;
      branch?: string;
      dirty?: boolean;
    } | null;
    sessions: Array<{
      id: string;
      mode: string;
      model: string;
      title: string;
      messageCount: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      createdAt: number;
      lastActiveAt: number;
      project?: ProjectInfo;
    }>;
    foreground: {
      sessionId: string;
      project?: ProjectInfo;
      title: string;
      originalPrompt?: string;
      mode: string;
      model: string;
      status: string;
      streaming: boolean;
      interrupted?: boolean;
      projectedMessages: ChatMessage[];
      statusOverride: string | null;
      thinkingEnabled?: boolean;
      reasoningEffort?: ReasoningEffort;
      serviceTier?: CoreServiceTierSelection;
      lastInputTokens: number;
      lastOutputTokens: number;
      lastCacheReadTokens: number;
      estimatedTotalUsed: number;
      messageQueue: AppState["messageQueue"];
      /** VS Code sessions: the host-owned Auto Continue toggle. */
      autoContinue?: BrowserAutoContinueState;
      /** Ask Agent: queued messages can interject the running turn. */
      queueInterjectionAvailable?: boolean;
      questionRequest: {
        id: string;
        toolCallId?: string;
        context: string;
        questions: Question[];
        backgroundTask?: string;
      } | null;
      detectedQuestion: (DetectedQuestion & { messageId: string }) | null;
      todos: TodoItem[];
      mcpResourceWatches?: import("@agentlink/protocol/chat-transcript").McpResourceWatchView[];
      debugInfo: Record<string, string | number> | null;
      systemPrompt: string | null;
      loadedInstructions: LoadedInstructionDebugInfo[] | null;
      restoringSession: boolean;
      revertRecoveryNotice: RevertRecoveryNotice | null;
      contextBudget?: {
        contextWindow: number;
        maxInputTokens: number;
        usedInputTokens: number;
        outputReservation: number;
        safetyBufferTokens: number;
        softThresholdBudget: number;
        hardBudget: number;
      };
      contextHealth: AppState["contextHealth"];
      condenseThreshold?: number;
      agentWriteApproval: "prompt" | "session" | "project" | "global";
      commandApprovalPolicy: CommandApprovalPolicy;
      approvalPolicy: TerminalApprovalPolicy;
      approvalReviewer: TerminalApprovalReviewer;
      executionPreset: TerminalExecutionPreset;
      configuredCommandApprovalPolicy: Exclude<
        CommandApprovalPolicy,
        "approve-for-me"
      >;
    } | null;
  };
  background: BgSessionInfo[];
  /** The Assistant's per-chat approval mode; absent elsewhere. */
  approvalMode?: "autonomous" | "ask";
  /** The Assistant's unread inbox count and jobs/inbox revision. */
  assistant?: {
    inboxUnread: number;
    revision: number;
    maintenance?: "draining" | "drained";
    version?: string;
  };
  /** The Assistant's coding tasks from the open chat; absent elsewhere. */
  tasks?: ChatTaskCard[];
  /** What the Assistant just remembered in the open chat; absent elsewhere. */
  memories?: RememberedCard[];
  diffs: Array<{
    requestId: string;
    filePath: string;
    operation: string;
    originalPreview: string;
    proposedPreview: string;
    outsideWorkspace: boolean;
    createdAt: number;
  }>;
  theme: BrowserGatewayThemeSnapshot;
  modelsVersion?: number;
  pluginsVersion?: number;
};

function logicalTabDomId(instanceId: string, tabId: string): string {
  return `logical-tab-${encodeURIComponent(instanceId)}-${encodeURIComponent(tabId)}`;
}

function instanceGroupColor(instanceId: string): string {
  let hash = 0;
  for (const character of instanceId) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return `hsl(${hash % 360} 55% 55%)`;
}

function logicalTabSelectionKey(selection: BrowserLogicalTabSelection): string {
  return [
    selection.instanceId,
    selection.controllerEpoch,
    selection.tabId,
    selection.sessionId,
  ].join("\u0000");
}

function readStoredBrowserSelection(
  browserWorkspace: boolean,
): StoredBrowserSelection {
  try {
    const raw = browserWorkspace
      ? window.localStorage.getItem(WORKSPACE_SELECTION_KEY)
      : window.sessionStorage.getItem(SELECTION_CACHE_KEY);
    if (!raw) return { kind: "ask-agent" };
    const parsed = JSON.parse(raw) as Partial<StoredBrowserSelection>;
    if (parsed.kind === "ask-agent") return { kind: "ask-agent" };
    if (
      parsed.kind !== "workspace" ||
      typeof parsed.instanceId !== "string" ||
      !parsed.instanceId.trim()
    ) {
      return { kind: "ask-agent" };
    }
    const logical = parsed.logical as
      | Partial<BrowserLogicalTabSelection>
      | undefined;
    return {
      kind: "workspace",
      instanceId: parsed.instanceId,
      ...(typeof parsed.workspacePath === "string" &&
      parsed.workspacePath.trim()
        ? { workspacePath: parsed.workspacePath.trim() }
        : {}),
      ...(logical &&
      logical.instanceId === parsed.instanceId &&
      typeof logical.controllerEpoch === "string" &&
      Boolean(logical.controllerEpoch.trim()) &&
      typeof logical.tabId === "string" &&
      Boolean(logical.tabId.trim()) &&
      typeof logical.sessionId === "string" &&
      Boolean(logical.sessionId.trim())
        ? { logical: logical as BrowserLogicalTabSelection }
        : {}),
    };
  } catch {
    return { kind: "ask-agent" };
  }
}

function writeStoredBrowserSelection(
  selection: StoredBrowserSelection,
  browserWorkspace: boolean,
): void {
  try {
    if (browserWorkspace) {
      window.localStorage.setItem(
        WORKSPACE_SELECTION_KEY,
        JSON.stringify(selection),
      );
    } else {
      window.sessionStorage.setItem(
        SELECTION_CACHE_KEY,
        JSON.stringify(selection),
      );
    }
  } catch {
    // Best effort when the browser blocks storage.
  }
}

export function cacheDetachedSessionDetail(
  cache: Map<string, BrowserGatewayDetachedSessionDetail>,
  key: string,
  detail: BrowserGatewayDetachedSessionDetail,
  maxEntries = MAX_DETACHED_SESSION_DETAIL_CACHE_ENTRIES,
): void {
  cache.delete(key);
  cache.set(key, detail);
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (typeof oldestKey !== "string") return;
    cache.delete(oldestKey);
  }
}

export function pruneDetachedSessionDetailCache(
  cache: Map<string, BrowserGatewayDetachedSessionDetail>,
  instanceId: string,
  workspace: BrowserGatewayChatWorkspaceSummary,
): void {
  const validKeys = new Set(
    workspace.tabs.flatMap((tab) => {
      const selection = logicalTabSelection(instanceId, workspace, tab);
      return selection ? [logicalTabSelectionKey(selection)] : [];
    }),
  );
  const instancePrefix = `${instanceId}\u0000`;
  for (const key of cache.keys()) {
    if (key.startsWith(instancePrefix) && !validKeys.has(key)) {
      cache.delete(key);
    }
  }
}

function selectableLogicalTabs(
  workspace: BrowserGatewayChatWorkspaceSummary,
): BrowserGatewayChatTabSummary[] {
  return workspace.tabs.filter((tab) => Boolean(tab.sessionId));
}

function logicalTabSelection(
  instanceId: string,
  workspace: BrowserGatewayChatWorkspaceSummary,
  tab: BrowserGatewayChatTabSummary,
): BrowserLogicalTabSelection | null {
  if (!tab.sessionId) return null;
  return {
    instanceId,
    controllerEpoch: workspace.controllerEpoch,
    tabId: tab.tabId,
    sessionId: tab.sessionId,
  };
}

function rebindLogicalTabSnapshot(
  ownerSnapshot: GatewaySnapshot,
  selection: BrowserLogicalTabSelection,
): GatewaySnapshot {
  const workspace = ownerSnapshot.session.chatWorkspace;
  if (!workspace || workspace.controllerEpoch !== selection.controllerEpoch) {
    return ownerSnapshot;
  }
  return {
    ...ownerSnapshot,
    session: {
      ...ownerSnapshot.session,
      chatWorkspace: {
        ...workspace,
        tabs: workspace.tabs.map((tab) =>
          tab.tabId === selection.tabId
            ? { ...tab, sessionId: selection.sessionId }
            : tab,
        ),
      },
    },
  };
}

/**
 * Project a helper snapshot onto an empty Ask Agent chat with the given id,
 * keeping the helper's model, thinking level, capabilities and session list.
 * New Chat uses this optimistically before the helper confirms the session.
 */
export function projectEmptyAskAgentSession(
  base: GatewaySnapshot,
  sessionId: string,
): GatewaySnapshot {
  const foreground = base.session.foreground;
  if (!foreground) return base;
  return {
    ...base,
    ui: {
      ...base.ui,
      approval: null,
      question: null,
      questionProgress: null,
    },
    session: {
      ...base.session,
      foreground: {
        ...foreground,
        sessionId,
        title: BROWSER_GATEWAY_ASK_AGENT_TAB_TITLE,
        originalPrompt: undefined,
        status: "idle",
        streaming: false,
        interrupted: undefined,
        projectedMessages: [],
        messageQueue: [],
        questionRequest: null,
        detectedQuestion: null,
        todos: [],
        restoringSession: false,
        revertRecoveryNotice: null,
        lastInputTokens: 0,
        lastOutputTokens: 0,
        lastCacheReadTokens: 0,
        estimatedTotalUsed: 0,
      },
    },
  };
}

/**
 * Decide what to render when an Ask Agent snapshot belongs to a different
 * session than the one this page targets. Returns `null` to reject it.
 *
 * Rejecting stops an out-of-order update from switching the chat back to a
 * previous session. But when the helper does not know the targeted session
 * (an empty new chat lost to a helper restart or another client rewriting
 * shared history), rejecting forever strands the page with no snapshot: the
 * model picker shows a placeholder and model changes appear not to apply.
 * In that case keep the empty targeted chat and adopt the helper's current
 * state; the next send still materializes the session by id.
 */
export function reconcileAskAgentSessionTarget(
  next: GatewaySnapshot,
  targetSessionId: string,
  cached: GatewaySnapshot | undefined,
): GatewaySnapshot | null {
  const foreground = next.session.foreground;
  if (!foreground || foreground.sessionId === targetSessionId) return next;
  // The helper has a transcript for the target; it is just not active here.
  if (next.session.sessions.some((session) => session.id === targetSessionId)) {
    return null;
  }
  const cachedForeground = cached?.session.foreground;
  if (
    cachedForeground?.sessionId === targetSessionId &&
    (cachedForeground.projectedMessages?.length ?? 0) > 0
  ) {
    // Never replace a transcript this page is already showing.
    return null;
  }
  return projectEmptyAskAgentSession(next, targetSessionId);
}

type ApprovalSubmitResponseBody = {
  ok?: boolean;
  error?: string;
  message?: string;
  snapshot?: GatewaySnapshot;
};

/** Explain, next to the approval card, why a browser decision did not land. */
export function describeApprovalSubmitFailure(
  status: number | undefined,
  body: Pick<ApprovalSubmitResponseBody, "error" | "message">,
): string {
  if (
    status === 502 ||
    body.error === "proxy_error" ||
    body.error === "network_error"
  ) {
    return "Couldn't reach VS Code, so this decision wasn't applied. Answer it in VS Code, or reload that VS Code window to reconnect the browser.";
  }
  if (status === 404 && !body.error && !body.message) {
    return "VS Code is no longer waiting on this approval. It may have been answered elsewhere; check the chat in VS Code.";
  }
  return `This decision wasn't applied: ${body.message ?? body.error ?? `HTTP ${status ?? "error"}`}.`;
}

function isSessionDetailTooLarge(error: unknown): boolean {
  return (
    error instanceof Error && /session_detail_too_large/.test(error.message)
  );
}

export function mergeDetachedSessionDetail(
  ownerSnapshot: GatewaySnapshot,
  detail: BrowserGatewayDetachedSessionDetail,
): GatewaySnapshot {
  return {
    ...ownerSnapshot,
    ui: {
      ...ownerSnapshot.ui,
      // Show only this tab's own cards. The owner snapshot's cards belong to
      // the session VS Code has focused; borrowing them put another session's
      // approval in this tab, where answering it acted on the wrong session.
      // VS Code adds background cards that have no tab of their own to every
      // tab's detail, and other tabs' cards surface as tab attention badges.
      approval: detail.ui.approval,
      question: detail.ui.question,
      questionProgress: detail.ui.questionProgress,
      formElicitation: detail.ui.formElicitation,
      urlElicitation: detail.ui.urlElicitation,
    },
    session: {
      ...ownerSnapshot.session,
      foreground: detail.session,
    },
  };
}

/**
 * Relay checkpoints carry no Ask Agent grants or command policy, so a relay
 * snapshot would otherwise blank them. Keep the last known values; Approve
 * for Me itself rides on the foreground command approval policy.
 */
export function carryAskAgentAccessState(
  next: GatewaySnapshot,
  previous: GatewaySnapshot | undefined,
): GatewaySnapshot {
  if (next.ui.commandPolicy && next.ui.readGrants) return next;
  const previousPolicy = previous?.ui.commandPolicy;
  const relayPolicy = next.session.foreground?.commandApprovalPolicy;
  const commandPolicy =
    next.ui.commandPolicy ??
    (previousPolicy || relayPolicy
      ? {
          ...(previousPolicy ?? { rules: [] }),
          approveForMe: relayPolicy
            ? relayPolicy === "approve-for-me"
            : (previousPolicy?.approveForMe ?? false),
        }
      : undefined);
  const readGrants = next.ui.readGrants ?? previous?.ui.readGrants;
  return {
    ...next,
    ui: {
      ...next.ui,
      ...(commandPolicy ? { commandPolicy } : {}),
      ...(readGrants ? { readGrants } : {}),
    },
  };
}

function isGatewaySnapshot(value: unknown): value is GatewaySnapshot {
  return Boolean(
    value &&
    typeof value === "object" &&
    "session" in value &&
    "ui" in value &&
    "background" in value &&
    "diffs" in value &&
    "theme" in value,
  );
}

async function readGatewaySnapshotResponse(
  response: Response,
): Promise<GatewaySnapshotReadResult> {
  const data = (await response.json()) as
    | GatewaySnapshot
    | AskAgentSessionResponse;
  if (data && typeof data === "object" && "snapshot" in data && data.snapshot) {
    if (!isGatewaySnapshot(data.snapshot)) {
      throw new Error("invalid_gateway_snapshot");
    }
    return {
      snapshot: data.snapshot,
      askAgentCapabilities:
        data.session?.capabilities ?? data.ownerRegistration?.capabilities,
    };
  }
  if (!isGatewaySnapshot(data)) {
    throw new Error("invalid_gateway_snapshot");
  }
  return { snapshot: data as GatewaySnapshot };
}

function buildAskAgentStatusNotice(params: {
  isAskAgentSelected: boolean;
  standaloneDesktop: boolean;
  foreground: GatewaySnapshot["session"]["foreground"] | null;
  capabilities: AskAgentCapabilityStatus[];
  modelCatalog: AskAgentModelCatalogStatus | null;
}): AskAgentStatusNotice | null {
  if (!params.isAskAgentSelected || !params.foreground) return null;

  const modelAuth = params.capabilities.find(
    (capability) => capability.capabilityId === "model-auth",
  );
  if (modelAuth && modelAuth.state !== "enabled") {
    return {
      kind: "warning",
      title: "Model credentials needed",
      message:
        modelAuth.reason ||
        "Ask Agent needs cached model credentials before it can answer.",
    };
  }

  if (params.modelCatalog?.source === "fallback") {
    if (params.standaloneDesktop) return null;
    return {
      kind: "info",
      title: "Model list may be stale",
      message:
        "Ask Agent is using the fallback model list until a VS Code AgentLink window publishes the current catalog.",
    };
  }

  return null;
}

/**
 * How long a queued Ask Agent message the owner has confirmed stays shown
 * through updates that lack it. Covers a live update built before the
 * message was queued but applied after the queued response.
 */
const ASK_AGENT_STALE_QUEUE_GRACE_MS = 2_000;

export function isQuestionResolvedInTranscript(
  messages: readonly ChatMessage[],
  toolCallId: string | undefined,
): boolean {
  if (!toolCallId) return false;
  return messages.some((message) =>
    message.blocks.some(
      (block) =>
        (block.type === "question_answer" && block.toolCallId === toolCallId) ||
        (block.type === "tool_call" &&
          block.id === toolCallId &&
          block.complete === true),
    ),
  );
}

function isWithinStaleQueueGrace(
  confirmedAt: number,
  streaming: boolean | undefined,
): boolean {
  return (
    Boolean(streaming) &&
    Date.now() - confirmedAt < ASK_AGENT_STALE_QUEUE_GRACE_MS
  );
}

interface BrowserGatewayAppProps {
  authToken: string;
  currentInstanceId: string;
  workspaceName: string;
  routeByInstance?: boolean;
  askAgentOnly?: boolean;
  /**
   * Which product the Ask Agent shell presents as. The standalone AgentLink
   * Assistant reuses this UI with its own name, copy and violet accent.
   */
  product?: BrowserGatewayProduct;
  /** Desktop quick-ask panel: renders only the composer and hands sends to the main window. */
  quickAsk?: boolean;
  workspaceOnly?: boolean;
  browserWorkspace?: boolean;
  browserShell?: boolean;
  externalBrowserUnavailable?: boolean;
  initialTheme?: BrowserGatewayThemeSnapshot;
  dataPlaneMode?: BrowserGatewayDataPlaneMode;
  reloadPage?: () => void;
}

const SHELL_VIEW_KEY = "agentlink.browserShellView";

function readStoredShellView(): DesktopMode {
  try {
    const value = window.localStorage.getItem(SHELL_VIEW_KEY);
    // The Assistant view depends on a remote server that may not be up yet.
    return value === "vscode" ? "vscode" : "ask";
  } catch {
    return "ask";
  }
}

function writeStoredShellView(mode: DesktopMode): void {
  try {
    window.localStorage.setItem(SHELL_VIEW_KEY, mode);
  } catch {
    // Private windows may refuse storage; the view lasts this page only.
  }
}

function readCachedTheme(): BrowserGatewayThemeSnapshot | null {
  try {
    const raw = window.localStorage.getItem(THEME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BrowserGatewayThemeSnapshot;
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.cssVariables || typeof parsed.cssVariables !== "object") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedTheme(theme: BrowserGatewayThemeSnapshot): void {
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, JSON.stringify(theme));
  } catch {
    // Ignore storage failures; the live theme still applies for this page load.
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Last path segment, e.g. `plans/foo.md` -> `foo.md`. */
function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/[/\\]+$/, "");
  const lastSlash = Math.max(
    normalized.lastIndexOf("/"),
    normalized.lastIndexOf("\\"),
  );
  return lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
}

/** Directory portion, e.g. `plans/foo.md` -> `plans`; empty when at root. */
function dirnameOf(filePath: string): string {
  const normalized = filePath.replace(/[/\\]+$/, "");
  const lastSlash = Math.max(
    normalized.lastIndexOf("/"),
    normalized.lastIndexOf("\\"),
  );
  return lastSlash <= 0 ? "" : normalized.slice(0, lastSlash);
}

function clampSidePanePercentForWidth(
  percent: number,
  totalWidth: number,
): number {
  if (!Number.isFinite(totalWidth) || totalWidth <= 0) {
    return clampNumber(percent, MIN_SIDE_PANE_PERCENT, MAX_SIDE_PANE_PERCENT);
  }

  const minWidth = Math.min(
    totalWidth,
    Math.max(MIN_SIDE_PANE_WIDTH, totalWidth * (MIN_SIDE_PANE_PERCENT / 100)),
  );
  const maxWidth = Math.max(
    minWidth,
    Math.min(
      totalWidth - MIN_CHAT_PANE_WIDTH,
      totalWidth * (MAX_SIDE_PANE_PERCENT / 100),
    ),
  );
  const nextWidth = clampNumber(
    totalWidth * (percent / 100),
    minWidth,
    maxWidth,
  );

  return clampNumber(
    (nextWidth / totalWidth) * 100,
    MIN_SIDE_PANE_PERCENT,
    MAX_SIDE_PANE_PERCENT,
  );
}

function readCachedSidePanePercent(): number {
  try {
    const raw = window.localStorage.getItem(SIDE_PANE_WIDTH_KEY);
    if (!raw) return DEFAULT_SIDE_PANE_PERCENT;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_SIDE_PANE_PERCENT;
    return clampNumber(parsed, MIN_SIDE_PANE_PERCENT, MAX_SIDE_PANE_PERCENT);
  } catch {
    return DEFAULT_SIDE_PANE_PERCENT;
  }
}

function writeCachedSidePanePercent(percent: number): void {
  try {
    window.localStorage.setItem(SIDE_PANE_WIDTH_KEY, String(percent));
  } catch {
    // Best-effort UI preference only.
  }
}

function applyRuntimeTheme(
  theme: BrowserGatewayThemeSnapshot,
  appliedThemeKeys: Set<string>,
): Set<string> {
  const rootStyle = document.documentElement.style;
  const nextKeys = new Set<string>();

  for (const [key, value] of Object.entries(theme.cssVariables ?? {})) {
    nextKeys.add(key);
    rootStyle.setProperty(key, value);
  }

  for (const prevKey of appliedThemeKeys) {
    if (!nextKeys.has(prevKey)) {
      rootStyle.removeProperty(prevKey);
    }
  }

  if (theme.colorScheme === "light" || theme.colorScheme === "hc-light") {
    rootStyle.colorScheme = "light";
  } else if (theme.colorScheme === "dark" || theme.colorScheme === "hc") {
    rootStyle.colorScheme = "dark";
  }

  return nextKeys;
}

function formatTranscriptTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "unknown time";
  return new Date(timestamp).toISOString();
}

function messageTextForExport(message: ChatMessage): string {
  const content = message.content.trim();
  const blockText = message.blocks
    .map((block) => {
      if (block.type === "text" || block.type === "thinking") {
        return content ? "" : block.text;
      }
      if (block.type === "tool_call") {
        return [
          `[Tool: ${block.name}]`,
          block.inputJson ? `Input:\n${block.inputJson}` : "",
          block.result ? `Result:\n${block.result}` : "",
        ]
          .filter(Boolean)
          .join("\n");
      }
      if (content) return "";
      if (block.type === "skill_load") {
        return [
          `[Skill: ${block.skillName ?? block.path ?? "unknown"}]`,
          block.result,
        ]
          .filter(Boolean)
          .join("\n");
      }
      if (block.type === "question_answer") {
        return block.items
          .map((item) => `Q: ${item.question}\nA: ${String(item.answer ?? "")}`)
          .join("\n\n");
      }
      if (block.type === "bg_agent_result") {
        return block.resultText ?? block.summary ?? "";
      }
      return "";
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();
  return [content, blockText].filter(Boolean).join("\n\n");
}

function buildAskAgentTranscriptMarkdown(params: {
  title: string;
  model: string;
  messages: ChatMessage[];
}): string {
  const lines = [
    `# ${params.title || "Ask Agent"}`,
    "",
    `- Exported: ${new Date().toISOString()}`,
    `- Model: ${params.model || "unknown"}`,
    "",
  ];

  for (const message of params.messages) {
    if (message.role === "condense") continue;
    const role =
      message.role === "user"
        ? "User"
        : message.role === "assistant"
          ? "Ask Agent"
          : "Notice";
    const text = messageTextForExport(message);
    const errorText = message.error?.message.trim() ?? "";
    if (!text && !errorText) continue;
    lines.push(`## ${role} — ${formatTranscriptTimestamp(message.timestamp)}`);
    if (message.slashCommandLabel) {
      lines.push("", `> ${message.slashCommandLabel}`);
    }
    if (errorText) {
      lines.push("", `> Error: ${errorText}`);
    }
    if (text && text !== errorText) {
      lines.push("", text, "");
    } else {
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function safeTranscriptFilename(title: string): string {
  const base = (title || "ask-agent")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const stamp = new Date().toISOString().slice(0, 10);
  return `${base || "ask-agent"}-${stamp}.md`;
}

export type BrowserGatewayProduct = "ask-agent" | "assistant";

interface ProductCopy {
  readonly name: string;
  readonly placeholder: string;
  readonly welcomeTitle: string;
  readonly welcomeCopy: string;
  readonly starters: readonly {
    readonly icon: string;
    readonly title: string;
    readonly prompt: string;
  }[];
}

const ASK_AGENT_STARTERS = [
  {
    icon: "sparkle",
    title: "Explore an idea",
    prompt: "Help me think through an idea and turn it into a clear plan.",
  },
  {
    icon: "book",
    title: "Learn something",
    prompt: "Teach me something useful today, starting with the big picture.",
  },
  {
    icon: "search",
    title: "Research a topic",
    prompt: "Research a topic with me and separate facts from open questions.",
  },
] as const;

const PRODUCT_COPY: Record<BrowserGatewayProduct, ProductCopy> = {
  "ask-agent": {
    name: "AgentLink",
    placeholder: "Ask AgentLink anything",
    welcomeTitle: "What can I help you with?",
    welcomeCopy:
      "Think, research, create, and work through the details together.",
    starters: ASK_AGENT_STARTERS,
  },
  assistant: {
    name: "AgentLink Assistant",
    placeholder: "Message your assistant",
    welcomeTitle: "What should we work on?",
    welcomeCopy:
      "Your own assistant, running on your machine. It can work in your projects, run commands and keep going while you are away.",
    starters: [
      {
        icon: "folder",
        title: "Get to know this project",
        prompt:
          "Look around this project and tell me what is here and what state it is in.",
      },
      {
        icon: "checklist",
        title: "Plan a task",
        prompt:
          "Help me plan a task, then break it into steps you can work through.",
      },
      {
        icon: "search",
        title: "Research a topic",
        prompt:
          "Research a topic with me and separate facts from open questions.",
      },
    ],
  },
};

function AskAgentWelcome({
  onStart,
  desktop = false,
  copy = PRODUCT_COPY["ask-agent"],
}: {
  onStart: (prompt: string) => void;
  desktop?: boolean;
  copy?: ProductCopy;
}): JSX.Element {
  return (
    <section class="consumer-welcome" aria-labelledby="consumer-welcome-title">
      <div class="consumer-welcome-mark" aria-hidden="true">
        {desktop ? (
          <LiveLinkIndicator motion="static" className="desktop-brand-logo" />
        ) : (
          <>
            <span />
            <span />
          </>
        )}
      </div>
      <p class="consumer-welcome-eyebrow">{copy.name}</p>
      <h1 id="consumer-welcome-title">{copy.welcomeTitle}</h1>
      <p class="consumer-welcome-copy">{copy.welcomeCopy}</p>
      <div class="consumer-starters" aria-label="Conversation starters">
        {copy.starters.map((starter) => (
          <button
            key={starter.title}
            class="consumer-starter"
            onClick={() => onStart(starter.prompt)}
            type="button"
          >
            <i class={`codicon codicon-${starter.icon}`} aria-hidden="true" />
            <span>{starter.title}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function BrowserGatewayApp({
  authToken,
  currentInstanceId,
  workspaceName: _workspaceName,
  routeByInstance = false,
  askAgentOnly = false,
  product = "ask-agent",
  quickAsk = false,
  workspaceOnly = false,
  browserWorkspace = false,
  browserShell = false,
  externalBrowserUnavailable = false,
  initialTheme,
  dataPlaneMode: initialDataPlaneMode,
  reloadPage = () => window.location.reload(),
}: BrowserGatewayAppProps) {
  const consumerShell = askAgentOnly || browserShell;
  const productCopy = PRODUCT_COPY[product];
  // The browser shell reopens the view it was on: mobile browsers often
  // reload a backgrounded page, which otherwise dropped back to Ask Agent.
  const [desktopMode, setDesktopMode] = useState<DesktopMode>(() =>
    browserShell ? readStoredShellView() : "ask",
  );
  const [browserWorkspaceMounted, setBrowserWorkspaceMounted] = useState(
    () => desktopMode === "vscode",
  );
  const desktopModesAvailable =
    browserShell || (askAgentOnly && Boolean(window.agentlinkDesktopShell));
  const selectSurfaceMode = (mode: DesktopMode) => {
    if (mode === "vscode") setBrowserWorkspaceMounted(true);
    setDesktopMode(mode);
    if (browserShell) writeStoredShellView(mode);
    if (browserShell && window.innerWidth <= 720) setDesktopSidebarOpen(false);
  };
  const desktopRemoteSelected = desktopModesAvailable && desktopMode !== "ask";
  // The desktop embeds the Assistant natively; the browser links to it.
  const desktopAssistantAvailable =
    desktopModesAvailable &&
    !browserShell &&
    Boolean(window.agentlinkDesktopShell?.onAssistantState);
  const isEmbeddedWorkspaceFrame =
    browserWorkspace &&
    workspaceOnly &&
    !externalBrowserUnavailable &&
    window.parent !== window;
  const [workspaceFrameHidden, setWorkspaceFrameHidden] = useState(() => {
    if (!isEmbeddedWorkspaceFrame) return false;
    try {
      return Boolean(window.frameElement?.hasAttribute("hidden"));
    } catch {
      return false;
    }
  });
  const workspaceFrameHiddenRef = useRef(workspaceFrameHidden);
  workspaceFrameHiddenRef.current = workspaceFrameHidden;
  useEffect(() => {
    if (!isEmbeddedWorkspaceFrame) return;
    let frame: Element | null = null;
    try {
      frame = window.frameElement;
    } catch {
      return;
    }
    if (!frame || typeof MutationObserver === "undefined") return;
    const syncHidden = () => {
      setWorkspaceFrameHidden(frame.hasAttribute("hidden"));
    };
    syncHidden();
    const observer = new MutationObserver(syncHidden);
    observer.observe(frame, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
    return () => observer.disconnect();
  }, [isEmbeddedWorkspaceFrame]);
  const surfaceActivelyVisible =
    !desktopRemoteSelected && !workspaceFrameHidden;
  const surfaceVisibleRef = useRef(true);
  surfaceVisibleRef.current = surfaceActivelyVisible;
  const [snapshot, setSnapshot] = useState<GatewaySnapshot | null>(null);
  const [associatedInstanceId, setAssociatedInstanceId] =
    useState(currentInstanceId);
  // Browser Ask Agent may borrow a connected VS Code owner's catalog and
  // credentials. Standalone desktop publishes its own catalog to its private
  // helper, so bind requests to that owner instead of a discovered VS Code
  // instance or a stale owner restored from shared Ask Agent preferences.
  const desktopShell = askAgentOnly ? window.agentlinkDesktopShell : undefined;
  const [desktopAskAgentOwner, setDesktopAskAgentOwner] = useState(() => ({
    ownerId:
      typeof desktopShell?.askAgentOwnerId === "string"
        ? desktopShell.askAgentOwnerId.trim()
        : "",
    revision: 0,
  }));
  useEffect(() => {
    if (!desktopShell) return;
    return desktopShell.onAskAgentOwnerIdChanged((ownerId) => {
      const normalized = ownerId.trim();
      if (!normalized) return;
      setDesktopAskAgentOwner((current) => ({
        ownerId: normalized,
        revision: current.revision + 1,
      }));
    });
  }, [desktopShell]);
  const desktopAskAgentOwnerId = desktopAskAgentOwner.ownerId;
  const askAgentAssociatedInstanceId =
    desktopAskAgentOwnerId || associatedInstanceId;
  const [dataPlaneMode, setDataPlaneMode] =
    useState<BrowserGatewayDataPlaneMode>(() =>
      normalizeBrowserGatewayDataPlaneMode(initialDataPlaneMode, "off"),
    );
  const relayClientEnabled = resolveRelayClientEnabled({
    dataPlaneMode,
    developmentBuild: __DEV_BUILD__,
    search: window.location.search,
    storedOverride: window.localStorage.getItem(
      RELAY_SHADOW_OVERRIDE_STORAGE_KEY,
    ),
  });
  const [instanceOptions, setInstanceOptions] = useState<
    BrowserGatewayInstanceOption[]
  >([]);
  const instanceOptionsRef = useRef<BrowserGatewayInstanceOption[]>([]);
  const authRecoveryPendingRef = useRef(false);
  const storedSelectionRef = useRef<StoredBrowserSelection | null>(null);
  if (storedSelectionRef.current === null) {
    storedSelectionRef.current = readStoredBrowserSelection(browserWorkspace);
  }
  const restoredWorkspace =
    routeByInstance &&
    !consumerShell &&
    storedSelectionRef.current.kind === "workspace"
      ? storedSelectionRef.current
      : null;
  const initialSelectedTabId =
    restoredWorkspace?.instanceId ??
    (workspaceOnly ? currentInstanceId : BROWSER_GATEWAY_ASK_AGENT_TAB_ID);
  const [selectedTabId, setSelectedTabId] =
    useState<string>(initialSelectedTabId);
  const selectedTabIdRef = useRef(initialSelectedTabId);
  const selectedTabGenerationRef = useRef(0);
  const snapshotCacheRef = useRef<
    Map<
      string,
      { generation: number; snapshot: GatewaySnapshot; updatedAt: number }
    >
  >(new Map());
  const notificationTrackerRef = useRef(
    new BrowserGatewayNotificationTracker(),
  );
  const [notificationPreference, setNotificationPreference] =
    useState<BrowserGatewayNotificationPreference>(() =>
      readBrowserGatewayNotificationPreference(),
    );
  const notificationPreferenceRef = useRef(notificationPreference);
  notificationPreferenceRef.current = notificationPreference;
  const [notificationPermission, setNotificationPermission] = useState(() =>
    notificationPermissionState(),
  );
  const [notificationSettingsOpen, setNotificationSettingsOpen] =
    useState(false);
  const [notificationPromptOpen, setNotificationPromptOpen] = useState(
    () =>
      !askAgentOnly &&
      !workspaceOnly &&
      notificationPermissionState() === "default" &&
      !browserGatewayNotificationPromptDismissed(),
  );
  const [notificationStatus, setNotificationStatus] = useState("");
  const [productUpdate, setProductUpdate] = useState<{
    hostId: string;
    generationId: string;
    state: ReleaseUpdateState;
  } | null>(null);
  const [productUpdateBusy, setProductUpdateBusy] = useState(false);
  const [productUpdateDetailsOpen, setProductUpdateDetailsOpen] =
    useState(false);
  const [desktopProductUpdate, setDesktopProductUpdate] =
    useState<ReleaseUpdateState | null>(null);
  const [desktopInstallState, setDesktopInstallState] =
    useState<ReleaseInstallState>({ phase: "idle" });
  const [desktopProductUpdateDetailsOpen, setDesktopProductUpdateDetailsOpen] =
    useState(false);
  const workspaceHydrationInFlightRef = useRef<Set<string>>(new Set());
  const workspaceHydrationAttemptedAtRef = useRef<Map<string, number>>(
    new Map(),
  );
  const [ownerSnapshotRevision, setOwnerSnapshotRevision] = useState(0);
  const initialLogicalSelection = restoredWorkspace?.logical ?? null;
  const logicalSelectionByInstanceRef = useRef<
    Map<string, BrowserLogicalTabSelection>
  >(
    initialLogicalSelection
      ? new Map([[initialLogicalSelection.instanceId, initialLogicalSelection]])
      : new Map(),
  );
  const [selectedLogicalTab, setSelectedLogicalTab] =
    useState<BrowserLogicalTabSelection | null>(initialLogicalSelection);
  const selectedLogicalTabRef = useRef<BrowserLogicalTabSelection | null>(
    initialLogicalSelection,
  );
  const logicalSelectionGenerationRef = useRef(0);
  const detachedDetailCacheRef = useRef<
    Map<string, BrowserGatewayDetachedSessionDetail>
  >(new Map());
  const pendingRelaySendSelectionsRef = useRef<
    Map<string, BrowserLogicalTabSelection>
  >(new Map());
  const detachedDetailRefreshIdRef = useRef(0);
  /** Detached selection the logical-tab effect last rendered. */
  const detachedSelectionEffectKeyRef = useRef<string | null>(null);
  const snapshotOriginRef = useRef({
    tabId: initialSelectedTabId,
    generation: 0,
  });
  // Keep Ask Agent's active session separate from the rendered snapshot so an
  // out-of-order stream update cannot switch the chat back to a prior session.
  const askAgentSessionTargetRef = useRef<string | null>(null);
  const touchTabPointerRef = useRef<{
    instanceId: string;
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);

  const isAskAgentSelected = selectedTabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID;
  // Undefined while a workspace's chat tabs are still loading, so text typed
  // in that gap stays put instead of being filed under a temporary key.
  const composerDraftKey = isAskAgentSelected
    ? selectedTabId
    : selectedLogicalTab
      ? `${selectedLogicalTab.instanceId}:${selectedLogicalTab.tabId}`
      : snapshot && !snapshot.session.chatWorkspace
        ? selectedTabId
        : undefined;
  const selectedInstanceId = isAskAgentSelected ? "" : selectedTabId;
  const selectedProjectId =
    snapshot?.session.foreground?.project?.projectId ??
    snapshot?.session.defaultProjectId ??
    snapshot?.session.projects?.[0]?.projectId;
  const selectedProjectIdRef = useRef<string | undefined>(selectedProjectId);
  selectedProjectIdRef.current = selectedProjectId;
  // The Assistant has no editor to reveal files in; file links open a
  // read-only viewer of the selected project's file instead. Ask Agent in
  // the VS Code gateway keeps file links inert, as before.
  const [viewedFile, setViewedFile] = useState<{
    path: string;
    line?: number;
  } | null>(null);
  const closeViewedFile = useCallback(() => setViewedFile(null), []);

  function logAskAgentBrowserEvent(
    event: string,
    fields: Record<string, string | number | boolean | null | undefined> = {},
  ): void {
    void fetch("/api/ask-agent/log", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ event, fields }),
    }).catch(() => undefined);
  }
  // Stable handle for diagnostics logged from memoized callbacks.
  const askAgentDiagnosticLogRef = useRef(logAskAgentBrowserEvent);
  askAgentDiagnosticLogRef.current = logAskAgentBrowserEvent;
  // Last rejection reported, so a stream of identical rejections logs once.
  const lastAskAgentRejectionRef = useRef<string | null>(null);

  function persistStoredBrowserSelection(
    selection: StoredBrowserSelection,
  ): void {
    if (
      browserWorkspace &&
      (selection.kind !== "workspace" || !selection.instanceId)
    ) {
      return;
    }
    const previous = storedSelectionRef.current;
    storedSelectionRef.current = selection;
    // Background snapshots can repeat the same selection without user input.
    if (
      !browserWorkspace ||
      JSON.stringify(previous) !== JSON.stringify(selection)
    ) {
      writeStoredBrowserSelection(selection, browserWorkspace);
    }
  }

  function storedWorkspaceSelection(
    instanceId: string,
    logical?: BrowserLogicalTabSelection | null,
  ): StoredBrowserSelection {
    const workspacePath = instanceOptionsRef.current
      .find((instance) => instance.instanceId === instanceId)
      ?.workspacePath.trim();
    return {
      kind: "workspace",
      instanceId,
      ...(workspacePath ? { workspacePath } : {}),
      ...(logical ? { logical } : {}),
    };
  }

  function selectTab(tabId: string): void {
    const previousTabId = selectedTabIdRef.current;
    if (previousTabId === tabId) return;

    const generation = selectedTabGenerationRef.current + 1;
    selectedTabGenerationRef.current = generation;
    selectedTabIdRef.current = tabId;
    logicalSelectionGenerationRef.current += 1;
    const logicalSelection =
      tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
        ? null
        : (logicalSelectionByInstanceRef.current.get(tabId) ?? null);
    selectedLogicalTabRef.current = logicalSelection;
    setSelectedLogicalTab(logicalSelection);
    snapshotOriginRef.current = { tabId, generation };
    // Switch to the lightweight loading state first so the tab change paints
    // immediately; mounting a cached transcript can block the main thread for
    // long enough (especially on mobile) that the tap appears to do nothing.
    setSnapshot(null);
    const advertisedStatus = instanceOptionsRef.current.find(
      (instance) => instance.instanceId === tabId,
    )?.status?.kind;
    const cachedOwnerSnapshot =
      advertisedStatus === "working" || advertisedStatus === "awaiting_approval"
        ? undefined
        : snapshotCacheRef.current.get(tabId)?.snapshot;
    const cachedSnapshot = (() => {
      if (!cachedOwnerSnapshot) return undefined;
      if (
        !logicalSelection ||
        cachedOwnerSnapshot.session.foreground?.sessionId ===
          logicalSelection.sessionId
      ) {
        return cachedOwnerSnapshot;
      }
      const cachedDetail = detachedDetailCacheRef.current.get(
        logicalTabSelectionKey(logicalSelection),
      );
      return cachedDetail
        ? mergeDetachedSessionDetail(cachedOwnerSnapshot, cachedDetail)
        : undefined;
    })();
    if (cachedSnapshot) {
      scheduleAfterNextPaint(() => {
        if (
          selectedTabIdRef.current !== tabId ||
          selectedTabGenerationRef.current !== generation
        ) {
          return;
        }
        // A fresh snapshot may have landed while waiting for the paint; keep it.
        setSnapshot((current) => current ?? cachedSnapshot);
      });
    }
    setLocalDismissedApprovalId(null);
    setLocalDismissedQuestionId(null);
    setQuestionContextMode(null);
    setTranscriptView(null);
    forwardedFollowUpRef.current = "";
    setSelectedTabId(tabId);
    persistStoredBrowserSelection(
      tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
        ? { kind: "ask-agent" }
        : storedWorkspaceSelection(tabId, logicalSelection),
    );
    logAskAgentBrowserEvent("tab.select", {
      previousTabId,
      nextTabId: tabId,
      askAgentSelected: tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
    });
  }

  const buildApiPathForInstance = useCallback(
    (pathname: string, instanceId: string): string => {
      if (!routeByInstance || !instanceId.trim()) {
        return pathname;
      }
      const separator = pathname.includes("?") ? "&" : "?";
      return `${pathname}${separator}instanceId=${encodeURIComponent(instanceId)}`;
    },
    [routeByInstance],
  );
  const buildApiPath = useCallback(
    (pathname: string, instanceId = selectedInstanceId): string =>
      buildApiPathForInstance(pathname, instanceId),
    [buildApiPathForInstance, selectedInstanceId],
  );
  const buildApiPathForTab = useCallback(
    (pathname: string, tabId: string): string =>
      tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
        ? pathname
        : buildApiPathForInstance(pathname, tabId),
    [buildApiPathForInstance],
  );
  // Dictation records on this device; the selected owner transcribes it with
  // its ChatGPT/Codex subscription (Ask Agent via the helper).
  const voiceEndpoints = useMemo(
    () =>
      quickAsk || isAskAgentSelected
        ? {
            availabilityPath: "/api/ask-agent/voice-input",
            transcribePath: "/api/ask-agent/transcribe",
          }
        : selectedInstanceId
          ? {
              availabilityPath: buildApiPath("/api/voice-input"),
              transcribePath: buildApiPath("/api/transcribe"),
            }
          : null,
    [quickAsk, isAskAgentSelected, selectedInstanceId, buildApiPath],
  );
  const voiceInput = useBrowserVoiceInput({
    endpoints: voiceEndpoints,
    authToken,
  });
  const buildSnapshotApiPath = useCallback(
    (
      instanceId = selectedInstanceId,
      askAgentSelected = isAskAgentSelected,
    ): string =>
      askAgentSelected
        ? "/api/ask-agent/session"
        : buildApiPathForInstance("/api/ui-state", instanceId),
    [buildApiPathForInstance, isAskAgentSelected, selectedInstanceId],
  );
  const buildEventsApiPath = useCallback(
    (instanceId: string, askAgentSelected = isAskAgentSelected): string =>
      askAgentSelected
        ? "/api/ask-agent/events"
        : buildApiPathForInstance("/events", instanceId),
    [buildApiPathForInstance, isAskAgentSelected],
  );

  const commitSnapshot = useCallback(
    (
      incoming: GatewaySnapshot,
      tabId: string,
      generation: number,
      sourceEventPaint?: RelaySourceEventPaintMarker,
    ): boolean => {
      let next = incoming;
      const expectedAskAgentSessionId = askAgentSessionTargetRef.current;
      const reportAskAgentRejection = (reason: string): void => {
        if (tabId !== BROWSER_GATEWAY_ASK_AGENT_TAB_ID || quickAsk) return;
        const incomingSessionId =
          incoming.session.foreground?.sessionId ?? null;
        const key = `${reason}:${incomingSessionId}:${expectedAskAgentSessionId}:${generation}`;
        if (lastAskAgentRejectionRef.current === key) return;
        lastAskAgentRejectionRef.current = key;
        askAgentDiagnosticLogRef.current("snapshot.rejected", {
          reason,
          incomingSessionId,
          targetSessionId: expectedAskAgentSessionId,
          targetInHelperHistory: expectedAskAgentSessionId
            ? incoming.session.sessions.some(
                (session) => session.id === expectedAskAgentSessionId,
              )
            : null,
          generation,
          selectedGeneration: selectedTabGenerationRef.current,
          selectedTabIsAskAgent:
            selectedTabIdRef.current === BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
          cachedGeneration:
            snapshotCacheRef.current.get(tabId)?.generation ?? null,
        });
      };
      // The quick-ask panel never targets a session itself; it follows
      // whichever Ask Agent chat is current so model/thinking stay in sync.
      if (
        !quickAsk &&
        tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID &&
        expectedAskAgentSessionId
      ) {
        const reconciled = reconcileAskAgentSessionTarget(
          incoming,
          expectedAskAgentSessionId,
          snapshotCacheRef.current.get(tabId)?.snapshot,
        );
        if (!reconciled) {
          reportAskAgentRejection("session_target");
          return false;
        }
        next = reconciled;
      }
      const incomingAskAgentSessionId =
        tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
          ? (next.session.foreground?.sessionId ?? null)
          : null;
      if (incomingAskAgentSessionId) {
        askAgentSessionTargetRef.current = incomingAskAgentSessionId;
      }
      const cached = snapshotCacheRef.current.get(tabId);
      const selectedLogicalTab = selectedLogicalTabRef.current;
      const incomingWorkspace = next.session.chatWorkspace;
      const cachedWorkspace = cached?.snapshot.session.chatWorkspace;
      const retainedSelectedTab =
        tabId !== BROWSER_GATEWAY_ASK_AGENT_TAB_ID &&
        selectedLogicalTab?.instanceId === tabId &&
        incomingWorkspace &&
        cachedWorkspace &&
        incomingWorkspace.controllerEpoch ===
          selectedLogicalTab.controllerEpoch &&
        cachedWorkspace.controllerEpoch ===
          selectedLogicalTab.controllerEpoch &&
        !incomingWorkspace.tabs.some(
          (tab) =>
            tab.tabId === selectedLogicalTab.tabId &&
            tab.sessionId === selectedLogicalTab.sessionId,
        ) &&
        !incomingWorkspace.tabs.some(
          (tab) => tab.tabId === selectedLogicalTab.tabId,
        )
          ? cachedWorkspace.tabs.find(
              (tab) =>
                tab.tabId === selectedLogicalTab.tabId &&
                tab.sessionId === selectedLogicalTab.sessionId,
            )
          : undefined;
      const withWorkspace =
        next.session.chatWorkspace == null && cachedWorkspace
          ? {
              ...next,
              session: {
                ...next.session,
                chatWorkspace: cachedWorkspace,
              },
            }
          : retainedSelectedTab && incomingWorkspace
            ? {
                ...next,
                session: {
                  ...next.session,
                  chatWorkspace: {
                    ...incomingWorkspace,
                    tabs: [...incomingWorkspace.tabs, retainedSelectedTab],
                  },
                },
              }
            : next;
      const normalizedNext =
        tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
          ? carryAskAgentAccessState(withWorkspace, cached?.snapshot)
          : withWorkspace;
      if (cached && generation < cached.generation) {
        reportAskAgentRejection("stale_generation");
        return false;
      }
      snapshotCacheRef.current.set(tabId, {
        generation,
        snapshot: normalizedNext,
        updatedAt: Date.now(),
      });
      if (tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID) {
        askAgentSendTransportRef.current.observe(
          normalizedNext.session.foreground,
        );
      }
      setOwnerSnapshotRevision((revision) => revision + 1);
      const currentSelectedTabId = selectedTabIdRef.current;
      const currentLogicalSelection = selectedLogicalTabRef.current;
      const selectedSnapshot =
        snapshotCacheRef.current.get(currentSelectedTabId)?.snapshot;
      const selectedSessionId =
        currentLogicalSelection?.instanceId === currentSelectedTabId
          ? currentLogicalSelection.sessionId
          : (selectedSnapshot?.session.foreground?.sessionId ?? null);
      if (!quickAsk)
        void notificationTrackerRef.current.process({
          scopeKey: `${tabId}:${normalizedNext.session.foreground?.sessionId ?? "none"}`,
          snapshot: {
            approval: normalizedNext.ui.approval,
            question:
              normalizedNext.session.foreground?.questionRequest ??
              normalizedNext.ui.question,
            foreground: normalizedNext.session.foreground,
            background: normalizedNext.background,
          },
          preference: notificationPreferenceRef.current,
          selectedSessionId,
          browser: {
            isDocumentVisible: () =>
              document.visibilityState === "visible" &&
              surfaceVisibleRef.current &&
              !window.frameElement?.hasAttribute("hidden"),
            show: showBrowserGatewayNotification,
          },
        });
      if (
        selectedTabIdRef.current !== tabId ||
        selectedTabGenerationRef.current !== generation
      ) {
        reportAskAgentRejection("inactive_selection");
        return false;
      }
      if (tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID) {
        lastAskAgentRejectionRef.current = null;
      }
      snapshotOriginRef.current = { tabId, generation };
      const logicalSelection = selectedLogicalTabRef.current;
      const workspace = normalizedNext.session.chatWorkspace;
      const logicalSelectionIsCurrent = Boolean(
        logicalSelection &&
        workspace &&
        logicalSelection.instanceId === tabId &&
        logicalSelection.controllerEpoch === workspace.controllerEpoch &&
        workspace.tabs.some(
          (tab) =>
            tab.tabId === logicalSelection.tabId &&
            tab.sessionId === logicalSelection.sessionId,
        ),
      );
      const logicalSelectionIsInvalid = Boolean(
        logicalSelection && workspace && !logicalSelectionIsCurrent,
      );
      if (logicalSelectionIsInvalid) {
        logicalSelectionByInstanceRef.current.delete(tabId);
        selectedLogicalTabRef.current = null;
        logicalSelectionGenerationRef.current += 1;
        setSelectedLogicalTab(null);
      }
      if (
        tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID ||
        !logicalSelection ||
        logicalSelectionIsInvalid ||
        (logicalSelectionIsCurrent &&
          logicalSelection.sessionId ===
            normalizedNext.session.foreground?.sessionId)
      ) {
        setSnapshot(normalizedNext);
      }
      queueAcceptedRelaySourceEventPaint(
        true,
        sourceEventPaint,
        queueRelaySourceEventPaint,
      );
      return true;
    },
    [quickAsk],
  );
  const commitAskAgentSnapshot = useCallback(
    (next: GatewaySnapshot): boolean =>
      commitSnapshot(
        next,
        BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
        selectedTabGenerationRef.current,
      ),
    [commitSnapshot],
  );
  // Main desktop window: quick-ask panel messages start a new Ask Agent chat.
  // The handler is reassigned every render so it never uses stale state.
  const quickAskSubmissionHandlerRef = useRef<
    (submission: DesktopQuickAskSubmission) => void
  >(() => undefined);
  const [pendingQuickAskSend, setPendingQuickAskSend] =
    useState<DesktopQuickAskSubmission | null>(null);
  useEffect(() => {
    if (quickAsk || !desktopShell?.onQuickAskSubmission) return;
    return desktopShell.onQuickAskSubmission((submission) =>
      quickAskSubmissionHandlerRef.current(submission),
    );
  }, [quickAsk, desktopShell]);
  useEffect(() => {
    if (!pendingQuickAskSend) return;
    setPendingQuickAskSend(null);
    // Runs a render after the new session is committed, so the send uses
    // that session's model and thinking level rather than the previous chat's.
    void handleSend(
      pendingQuickAskSend.text,
      [],
      pendingQuickAskSend.displayText,
      pendingQuickAskSend.slashCommandLabel,
      pendingQuickAskSend.media,
    );
  }, [pendingQuickAskSend]);
  // Quick-ask panel: focus and refresh on show, Esc to dismiss.
  useEffect(() => {
    if (!quickAsk || !desktopShell) return;
    document.documentElement.classList.add("quick-ask-document");
    const refreshSession = (): void => {
      void fetch("/api/ask-agent/session", {
        credentials: "same-origin",
        headers: { Authorization: `Bearer ${authToken}` },
      })
        .then(async (response) => {
          if (!response.ok) return;
          const next = await readGatewaySnapshotResponse(response);
          commitAskAgentSnapshot(next.snapshot);
        })
        .catch(() => undefined);
    };
    const unsubscribe = desktopShell.onQuickAskShown?.(() => {
      document
        .querySelector<HTMLTextAreaElement>(".quick-ask-panel textarea")
        ?.focus();
      refreshSession();
    });
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        desktopShell.dismissQuickAsk?.();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unsubscribe?.();
      window.removeEventListener("keydown", onKeyDown);
      document.documentElement.classList.remove("quick-ask-document");
    };
  }, [quickAsk, desktopShell, authToken, commitAskAgentSnapshot]);
  const [questionContextMode, setQuestionContextMode] = useState<{
    requestId: string;
    state: QuestionComposerState;
  } | null>(null);
  const {
    getDraft: getQuestionDraft,
    setProgress: setLocalQuestionProgress,
    setAttachments: setQuestionAttachments,
    clearProgress: clearLocalQuestionProgress,
    removeDraft: removeQuestionDraft,
  } = useQuestionDrafts();
  const [sendStatus, setSendStatus] = useState<string>("");
  const [sendDeliveryError, setSendDeliveryError] = useState<{
    sessionId: string;
    message: string;
  } | null>(null);
  const askAgentSendTransportRef = useRef(new AskAgentSendTransport());
  const [optimisticUserMessages, setOptimisticUserMessages] = useState<
    Array<{
      sessionId: string;
      message: ChatMessage;
      baselineUserMessageCount: number;
    }>
  >([]);
  const [optimisticQueuedMessages, setOptimisticQueuedMessages] = useState<
    Array<{
      sessionId: string;
      message: AppState["messageQueue"][number];
      baselineUserMessageIds: ReadonlySet<string>;
      /**
       * When the owner's queue first listed this message. Ask Agent keeps it
       * shown briefly after that: a live update built before it was queued
       * can land after the queued response and must not make it vanish.
       * Later owner updates are authoritative again.
       */
      confirmedAt?: number;
    }>
  >([]);
  const [handoffDraft, setHandoffDraft] = useState<SessionHandoffDraft | null>(
    null,
  );
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [detachedDetailRefresh, setDetachedDetailRefresh] = useState<{
    id: number;
    selection: BrowserLogicalTabSelection;
  } | null>(null);
  const [queueInterjectionOverrides, setQueueInterjectionOverrides] = useState<
    Map<string, boolean>
  >(() => new Map());
  const queueInterjectionRequestGenerationRef = useRef(
    new Map<string, number>(),
  );
  const queueInterjectionRequestChainRef = useRef(
    new Map<string, Promise<void>>(),
  );
  const [showFleetRequest, setShowFleetRequest] = useState(0);
  const [modeStatus, setModeStatus] = useState<string>("");
  const [status, setStatus] = useState("Connecting…");
  const [thinkingPending, setThinkingPending] = useState(false);
  const [pendingReasoningEffort, setPendingReasoningEffort] =
    useState<ReasoningEffort | null>(null);
  const [pendingServiceTier, setPendingServiceTier] = useState<{
    sessionId: string;
    tier: CoreServiceTierSelection;
  } | null>(null);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [modes, setModes] = useState<ModeInfo[]>([]);
  const [models, setModels] = useState<WebviewModelInfo[]>([]);
  const pendingModelSelectionRef = useRef<Promise<boolean> | null>(null);
  const pendingNewSessionRef = useRef<Promise<GatewaySnapshot | null> | null>(
    null,
  );
  const [askAgentCapabilities, setAskAgentCapabilities] = useState<
    AskAgentCapabilityStatus[]
  >([]);

  const [askAgentModelCatalog, setAskAgentModelCatalog] =
    useState<AskAgentModelCatalogStatus | null>(null);
  const [mobileLayout, setMobileLayout] = useState(
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY).matches,
  );
  const [touchInput, setTouchInput] = useState(
    () =>
      typeof window.matchMedia === "function" &&
      window.matchMedia(TOUCH_POINTER_MEDIA_QUERY).matches,
  );
  const [mobilePane, setMobilePane] = useState<"review" | null>(null);
  const [sessionHistory, setSessionHistory] = useState<SessionSummary[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const newTabPendingRef = useRef(false);
  const [newTabPendingInstance, setNewTabPendingInstance] = useState<
    string | null
  >(null);
  const [newTabError, setNewTabError] = useState<string | null>(null);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 960,
  );
  // Desktop shell: once the embedded Assistant draws the desktop's sidebar
  // itself, it takes the sidebar's space and the shell turns violet, so the
  // Assistant reads as part of the app rather than a window inside it.
  const [desktopAssistant, setDesktopAssistant] =
    useState<DesktopAssistantState | null>(null);
  useEffect(() => {
    if (!desktopAssistantAvailable) return;
    return window.agentlinkDesktopShell?.onAssistantState?.(
      setDesktopAssistant,
    );
  }, [desktopAssistantAvailable]);
  useEffect(() => {
    if (!desktopAssistantAvailable) return;
    return window.agentlinkDesktopShell?.onViewRequest?.(setDesktopMode);
  }, [desktopAssistantAvailable]);
  const desktopAssistantSelected =
    desktopAssistantAvailable && desktopMode === "assistant";
  const assistantDrawsSidebar =
    desktopAssistantSelected &&
    desktopAssistant?.status === "ready" &&
    desktopAssistant.embedded === true;
  useEffect(() => {
    if (!desktopAssistantAvailable) return;
    const sidebarWidth = storedSidebarWidth();
    window.agentlinkDesktopShell?.setAssistantChrome?.({
      sidebarOpen: desktopSidebarOpen,
      ...(sidebarWidth !== undefined ? { sidebarWidth } : {}),
    });
  }, [desktopAssistantAvailable, desktopMode, desktopSidebarOpen]);
  // Inside the desktop's Assistant view: draw the desktop's sidebar (with
  // its view navigation) and follow the shell's open state and width.
  const desktopEmbed =
    product === "assistant" && askAgentOnly
      ? window.agentlinkDesktopEmbed
      : undefined;
  const [embedSidebarWidth, setEmbedSidebarWidth] = useState<number>();
  const [embedOffsetTop, setEmbedOffsetTop] = useState<number>();
  useEffect(() => {
    if (!desktopEmbed) return;
    const stop = desktopEmbed.onChrome((chrome) => {
      setDesktopSidebarOpen(chrome.sidebarOpen);
      setEmbedSidebarWidth(chrome.sidebarWidth);
      setEmbedOffsetTop(chrome.offsetTop);
    });
    desktopEmbed.ready();
    return stop;
  }, [desktopEmbed]);
  // Let the desktop badge its Assistant tab while another view is showing.
  const assistantInboxUnread = snapshot?.assistant?.inboxUnread;
  useEffect(() => {
    if (!desktopEmbed || assistantInboxUnread === undefined) return;
    desktopEmbed.setUnread?.(assistantInboxUnread);
  }, [desktopEmbed, assistantInboxUnread]);
  // Looking at an Assistant chat reads its Inbox entries, so a reply or
  // approval the owner is watching does not badge or notify. Only while
  // the window is in front: a hidden or background page is not looking.
  // The session read marks the open chat viewed on the server.
  const assistantRevision = snapshot?.assistant?.revision;
  useEffect(() => {
    if (product !== "assistant" || !isAskAgentSelected) return;
    const markViewed = () => {
      if (
        !assistantInboxUnread ||
        document.visibilityState !== "visible" ||
        !document.hasFocus()
      ) {
        return;
      }
      void fetch("/api/ask-agent/session", {
        credentials: "same-origin",
        headers: { Authorization: `Bearer ${authToken}` },
      }).catch(() => undefined);
    };
    markViewed();
    window.addEventListener("focus", markViewed);
    document.addEventListener("visibilitychange", markViewed);
    return () => {
      window.removeEventListener("focus", markViewed);
      document.removeEventListener("visibilitychange", markViewed);
    };
  }, [
    product,
    isAskAgentSelected,
    assistantInboxUnread,
    assistantRevision,
    authToken,
  ]);
  const [sessionHistoryError, setSessionHistoryError] = useState<string | null>(
    null,
  );
  const [showAskAgentMemory, setShowAskAgentMemory] = useState(false);
  const [askAgentMemory, setAskAgentMemory] =
    useState<AskAgentDerivedMemoryStatus | null>(null);
  const [askAgentMemoryError, setAskAgentMemoryError] = useState<string | null>(
    null,
  );
  const [askAgentMemoryPending, setAskAgentMemoryPending] = useState(false);
  const [askAgentMemoryClearConfirmation, setAskAgentMemoryClearConfirmation] =
    useState<AskAgentMemoryClearConfirmation>("idle");
  const [askAgentAutonomousMemoryHealth, setAskAgentAutonomousMemoryHealth] =
    useState<AskAgentAutonomousMemoryHealth | null>(null);
  const [askAgentAutonomousMemoryEvents, setAskAgentAutonomousMemoryEvents] =
    useState<AskAgentAutonomousMemoryEvent[]>([]);
  const [askAgentAutonomousMemoryError, setAskAgentAutonomousMemoryError] =
    useState<string | null>(null);
  const [askAgentAutonomousMemoryPending, setAskAgentAutonomousMemoryPending] =
    useState(false);
  const [askAgentAutonomousMemoryUndoId, setAskAgentAutonomousMemoryUndoId] =
    useState<string | null>(null);
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);
  const [memoryPanelSnapshot, setMemoryPanelSnapshot] =
    useState<MemoryPanelSnapshot | null>(null);
  const [memoryPanelPending, setMemoryPanelPending] = useState(false);
  const [memoryPanelError, setMemoryPanelError] = useState<string | null>(null);
  const memoryPanelQueryRef = useRef<MemoryInspectionQueryRequest>({
    scope: "global",
    limit: 100,
  });
  const memoryPanelRequestGenerationRef = useRef(0);
  const [showAskAgentHandoff, setShowAskAgentHandoff] = useState(false);
  const [showAskAgentReadGrants, setShowAskAgentReadGrants] = useState(false);
  const [askAgentReadGrantPath, setAskAgentReadGrantPath] = useState("");
  const [askAgentGrantCommands, setAskAgentGrantCommands] = useState(false);
  /** The manual "Add a folder yourself" form is secondary and folded away. */
  const [showAskAgentManualGrant, setShowAskAgentManualGrant] = useState(false);
  const [askAgentReadGrantPending, setAskAgentReadGrantPending] =
    useState(false);
  /** Result of the last grant attempt, shown inside the panel. */
  const [askAgentReadGrantResult, setAskAgentReadGrantResult] = useState<{
    readonly ok: boolean;
    readonly text: string;
  } | null>(null);
  const [askAgentHandoffTargetId, setAskAgentHandoffTargetId] = useState("");
  const [askAgentHandoffMode, setAskAgentHandoffMode] = useState("code");
  const [askAgentHandoffInstruction, setAskAgentHandoffInstruction] =
    useState("");
  const [askAgentHandoffPending, setAskAgentHandoffPending] = useState(false);
  const [showMcpStatus, setShowMcpStatus] = useState(false);
  const [mcpWatchPanels, setMcpWatchPanels] = useState<Record<string, boolean>>(
    {},
  );
  const [environmentPanelOpen, setEnvironmentPanelOpen] = useState(false);
  const [providerUsage, setProviderUsage] =
    useState<ProviderUsageSnapshot | null>(null);
  const [providerUsageLoading, setProviderUsageLoading] = useState(false);
  const providerUsageRequestRef = useRef(0);
  useEffect(() => {
    // Usage belongs to the selected session; never show it under another.
    providerUsageRequestRef.current += 1;
    setProviderUsage(null);
    setProviderUsageLoading(false);
  }, [selectedTabId, selectedLogicalTab?.sessionId]);
  const [agentPluginManagerOpen, setAgentPluginManagerOpen] = useState(false);
  const [agentPluginManagerSnapshot, setAgentPluginManagerSnapshot] =
    useState<AgentPluginManagerSnapshot | null>(null);
  const [agentPluginManagerProjectId, setAgentPluginManagerProjectId] =
    useState<string | null>(null);
  const [agentPluginManagerError, setAgentPluginManagerError] = useState<
    string | null
  >(null);
  const agentPluginManagerRequestGenerationRef = useRef(0);
  const [mcpManagerSnapshot, setMcpManagerSnapshot] =
    useState<McpConfigSnapshot | null>(null);
  const [mcpManagerView, setMcpManagerView] =
    useState<McpManagerView>("status");
  const [askAgentMcpStatusError, setAskAgentMcpStatusError] = useState<
    string | null
  >(null);
  const [transcriptView, setTranscriptView] = useState<{
    sessionId: string;
    task: string;
    messages: ChatMessage[];
    streaming: boolean;
    visible: boolean;
  } | null>(null);
  const [localDismissedApprovalId, setLocalDismissedApprovalId] = useState<
    string | null
  >(null);
  const [approvalSubmitError, setApprovalSubmitError] = useState<{
    approvalId: string;
    message: string;
  } | null>(null);
  const [localDismissedQuestionId, setLocalDismissedQuestionId] = useState<
    string | null
  >(null);
  const [composerInjection, setComposerInjection] = useState<
    | { type: "context"; context: string }
    | { type: "prompt"; prompt: string; attachments: string[] }
    | null
  >(null);
  const [composerCollapsed, setComposerCollapsed] = useState(false);
  const composerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (composerInjection) setComposerCollapsed(false);
  }, [composerInjection]);
  // Auto Continue runs in the VS Code host per session, shared with VS Code;
  // the browser mirrors that state and toggles it.
  const [autoContinueBySession, setAutoContinueBySession] = useState<
    ReadonlyMap<string, BrowserAutoContinueState>
  >(() => new Map());
  const rememberAutoContinue = useCallback(
    (sessionId: string, next: BrowserAutoContinueState): void => {
      setAutoContinueBySession((previous) => {
        const current = previous.get(sessionId);
        if (current?.enabled === next.enabled && current.status === next.status)
          return previous;
        return new Map(previous).set(sessionId, {
          enabled: next.enabled,
          status: next.status,
        });
      });
    },
    [],
  );
  const [approvalPanelHeight, setApprovalPanelHeight] = useState(
    DEFAULT_APPROVAL_PANEL_HEIGHT,
  );
  const [approvalResizing, setApprovalResizing] = useState(false);
  const [sidePanePercent, setSidePanePercent] = useState(() =>
    readCachedSidePanePercent(),
  );
  const [sidePaneResizing, setSidePaneResizing] = useState(false);
  const browserLayoutRef = useRef<HTMLElement | null>(null);
  const approvalResizeCleanupRef = useRef<(() => void) | null>(null);
  const sidePaneResizeCleanupRef = useRef<(() => void) | null>(null);
  const forwardedFollowUpRef = useRef("");
  const lastVisibleApprovalIdRef = useRef<string | null>(null);
  const appliedThemeKeysRef = useRef<Set<string>>(new Set());
  const questionProgressOriginRef = useRef<string>(
    `br-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`,
  );

  useEffect(() => {
    return () => {
      approvalResizeCleanupRef.current?.();
      sidePaneResizeCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;

    const mobileLayoutQuery = window.matchMedia(MOBILE_LAYOUT_MEDIA_QUERY);
    const touchInputQuery = window.matchMedia(TOUCH_POINTER_MEDIA_QUERY);
    const syncMobilePaneAvailability = () => {
      const isMobileLayout = mobileLayoutQuery.matches;
      setMobileLayout(isMobileLayout);
      setTouchInput(touchInputQuery.matches);
      if (!isMobileLayout) {
        setMobilePane(null);
      }
    };
    syncMobilePaneAvailability();
    mobileLayoutQuery.addEventListener("change", syncMobilePaneAvailability);
    touchInputQuery.addEventListener("change", syncMobilePaneAvailability);
    return () => {
      mobileLayoutQuery.removeEventListener(
        "change",
        syncMobilePaneAvailability,
      );
      touchInputQuery.removeEventListener("change", syncMobilePaneAvailability);
    };
  }, []);

  useEffect(() => {
    const syncSidePanePercent = (): void => {
      const layout = browserLayoutRef.current;
      if (!layout) return;
      const totalWidth = layout.getBoundingClientRect().width;
      setSidePanePercent((current) => {
        const next = clampSidePanePercentForWidth(current, totalWidth);
        if (Math.abs(next - current) < 0.1) return current;
        writeCachedSidePanePercent(next);
        return next;
      });
    };

    syncSidePanePercent();
    window.addEventListener("resize", syncSidePanePercent);
    return () => window.removeEventListener("resize", syncSidePanePercent);
  }, []);

  const refreshDetachedSelection = useCallback(
    (selection: BrowserLogicalTabSelection): void => {
      const ownerSnapshot = snapshotCacheRef.current.get(
        selection.instanceId,
      )?.snapshot;
      if (
        ownerSnapshot?.session.foreground?.sessionId === selection.sessionId
      ) {
        return;
      }
      const current = selectedLogicalTabRef.current;
      if (
        current &&
        logicalTabSelectionKey(current) === logicalTabSelectionKey(selection)
      ) {
        detachedDetailRefreshIdRef.current += 1;
        setDetachedDetailRefresh({
          id: detachedDetailRefreshIdRef.current,
          selection,
        });
      }
    },
    [],
  );

  // Refreshes for a tab VS Code has not focused are throttled rather than
  // debounced: while the focused session streams, owner updates arrive faster
  // than the old 150 ms debounce, so the timer kept restarting and the other
  // tab never refreshed. A request made during an in-flight fetch is replayed
  // once that fetch finishes so the final state is never skipped.
  const detachedRefreshStateRef = useRef<{
    key: string | null;
    timer: number | null;
    lastAt: number;
    inFlight: boolean;
    dirty: boolean;
  }>({ key: null, timer: null, lastAt: 0, inFlight: false, dirty: false });
  const oversizedDetailKeyRef = useRef<string | null>(null);
  const scheduleDetachedRefresh = useCallback(
    (selection: BrowserLogicalTabSelection): void => {
      const state = detachedRefreshStateRef.current;
      const key = logicalTabSelectionKey(selection);
      // Retrying an oversized session only repeats expensive work on its host.
      // Selecting the tab again makes one new attempt.
      if (oversizedDetailKeyRef.current === key) return;
      oversizedDetailKeyRef.current = null;
      if (state.key !== key) {
        // A fetch still running for the previous tab must not hold back or
        // absorb this tab's refresh; its result is discarded by its own
        // selection guard.
        if (state.timer !== null) window.clearTimeout(state.timer);
        state.key = key;
        state.timer = null;
        state.dirty = false;
        state.inFlight = false;
      }
      if (state.inFlight) {
        state.dirty = true;
        return;
      }
      if (state.timer !== null) return;
      const delay = Math.max(
        0,
        DETACHED_DETAIL_REFRESH_MIN_INTERVAL_MS - (Date.now() - state.lastAt),
      );
      state.timer = window.setTimeout(() => {
        state.timer = null;
        state.lastAt = Date.now();
        refreshDetachedSelection(selection);
      }, delay);
    },
    [refreshDetachedSelection],
  );
  useEffect(
    () => () => {
      const state = detachedRefreshStateRef.current;
      if (state.timer !== null) window.clearTimeout(state.timer);
      state.timer = null;
    },
    [],
  );

  useEffect(() => {
    const desktopBridge = askAgentOnly
      ? window.agentlinkDesktopShell
      : undefined;
    if (!desktopBridge?.getReleaseUpdateState) {
      setDesktopProductUpdate(null);
      return;
    }
    let disposed = false;
    const unsubscribe = desktopBridge.onReleaseUpdateState?.((state) => {
      if (!disposed) setDesktopProductUpdate(state);
    });
    const unsubscribeInstall = desktopBridge.onReleaseInstallState?.(
      (state) => {
        if (!disposed) setDesktopInstallState(state);
      },
    );
    void desktopBridge
      .getReleaseInstallState?.()
      .then((state) => {
        if (!disposed) setDesktopInstallState(state);
      })
      .catch(() => undefined);
    void desktopBridge
      .getReleaseUpdateState()
      .then((state) => {
        if (!disposed) setDesktopProductUpdate(state);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unsubscribe?.();
      unsubscribeInstall?.();
    };
  }, [askAgentOnly]);

  useEffect(() => {
    if (!surfaceActivelyVisible) return;
    const PRODUCT_UPDATES_POLL_INTERVAL_MS = 5 * 60_000;
    const PRODUCT_UPDATES_VISIBILITY_REFRESH_MIN_GAP_MS = 30_000;
    const tabId = selectedTabId;
    const generation = selectedTabGenerationRef.current;
    const endpoint = isAskAgentSelected
      ? "/api/ask-agent/product-updates"
      : buildApiPathForInstance("/api/product-updates", selectedInstanceId);
    const controller = new AbortController();
    let disposed = false;
    let timer: number | null = null;
    let lastAttemptAt = 0;
    setProductUpdate(null);
    const isDocumentVisible = () =>
      typeof document === "undefined" || document.visibilityState === "visible";
    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const refreshProductUpdate = async () => {
      if (disposed || !isDocumentVisible()) {
        return;
      }
      lastAttemptAt = Date.now();
      try {
        const response = await fetch(endpoint, {
          credentials: "same-origin",
          headers: { Authorization: `Bearer ${authToken}` },
          signal: controller.signal,
        });
        if (response.status === 204 || !response.ok) {
          if (
            !disposed &&
            selectedTabIdRef.current === tabId &&
            selectedTabGenerationRef.current === generation &&
            (response.status === 204 || response.status === 404)
          )
            setProductUpdate(null);
          return;
        }
        const body = (await response.json()) as {
          hostId?: unknown;
          generationId?: unknown;
          state?: unknown;
        };
        if (
          disposed ||
          selectedTabIdRef.current !== tabId ||
          selectedTabGenerationRef.current !== generation ||
          typeof body.hostId !== "string" ||
          typeof body.generationId !== "string" ||
          !body.state ||
          typeof body.state !== "object"
        )
          return;
        const state = body.state as ReleaseUpdateState;
        const candidate = state.candidate;
        if (candidate) {
          const dismissedKey = `agentlink.browserGateway.productUpdateDismissed:${body.hostId}:${state.identity.product}:${candidate.channel}:${candidate.version}`;
          try {
            if (window.localStorage.getItem(dismissedKey)) {
              state.dismissedVersion = candidate.version;
            }
          } catch {
            // Browser-local dismissal is optional when storage is unavailable.
          }
        }
        setProductUpdate({
          hostId: body.hostId,
          generationId: body.generationId,
          state,
        });
      } catch {
        // Update status is best-effort and must not affect the active session.
      }
    };
    const startPolling = () => {
      if (disposed || timer !== null || !isDocumentVisible()) return;
      timer = window.setInterval(() => {
        if (!isDocumentVisible()) {
          stopPolling();
          return;
        }
        void refreshProductUpdate();
      }, PRODUCT_UPDATES_POLL_INTERVAL_MS);
    };
    if (isDocumentVisible()) {
      void refreshProductUpdate();
      startPolling();
    }
    const onVisibilityChange = () => {
      if (isDocumentVisible()) {
        startPolling();
        if (
          lastAttemptAt === 0 ||
          Date.now() - lastAttemptAt >=
            PRODUCT_UPDATES_VISIBILITY_REFRESH_MIN_GAP_MS
        ) {
          void refreshProductUpdate();
        }
      } else {
        stopPolling();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      controller.abort();
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [
    authToken,
    buildApiPathForInstance,
    isAskAgentSelected,
    selectedInstanceId,
    selectedTabId,
    surfaceActivelyVisible,
  ]);

  useEffect(() => {
    setProductUpdateBusy(false);
    setProductUpdateDetailsOpen(false);
  }, [
    isAskAgentSelected,
    productUpdate?.generationId,
    productUpdate?.hostId,
    selectedInstanceId,
    selectedTabId,
  ]);

  async function checkSelectedProductUpdate(): Promise<void> {
    if (productUpdateBusy || !productUpdate) return;

    const capturedTabId = selectedTabId;
    const capturedTabGeneration = selectedTabGenerationRef.current;
    const capturedHostId = productUpdate.hostId;
    const capturedGenerationId = productUpdate.generationId;
    const askAgentSelected = isAskAgentSelected;
    const endpoint = askAgentSelected
      ? `/api/ask-agent/product-updates/check?${new URLSearchParams({ ownerId: capturedHostId, generationId: capturedGenerationId })}`
      : buildApiPathForInstance(
          "/api/product-updates/check",
          selectedInstanceId,
        );
    const isCapturedSelectionCurrent = () =>
      selectedTabIdRef.current === capturedTabId &&
      selectedTabGenerationRef.current === capturedTabGeneration;
    const updateCapturedStatus = (status: "checking" | "unavailable") => {
      setProductUpdate((current) =>
        current?.hostId === capturedHostId &&
        current.generationId === capturedGenerationId
          ? {
              ...current,
              state: {
                ...current.state,
                status,
                ...(status === "unavailable" ? { stale: true } : {}),
              },
            }
          : current,
      );
    };

    setProductUpdateBusy(true);
    setProductUpdateDetailsOpen(true);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!isCapturedSelectionCurrent()) return;
      if (response.status === 202) {
        updateCapturedStatus("checking");
        return;
      }
      if (!response.ok) {
        updateCapturedStatus("unavailable");
        return;
      }

      const body = (await response.json()) as {
        hostId?: unknown;
        generationId?: unknown;
        state?: unknown;
      };
      if (
        !isCapturedSelectionCurrent() ||
        body.hostId !== capturedHostId ||
        body.generationId !== capturedGenerationId
      ) {
        return;
      }
      if (body.state && typeof body.state === "object") {
        setProductUpdate((current) =>
          current?.hostId === capturedHostId &&
          current.generationId === capturedGenerationId
            ? { ...current, state: body.state as ReleaseUpdateState }
            : current,
        );
      } else {
        updateCapturedStatus("unavailable");
      }
    } catch {
      if (isCapturedSelectionCurrent()) updateCapturedStatus("unavailable");
    } finally {
      if (isCapturedSelectionCurrent()) setProductUpdateBusy(false);
    }
  }

  useGatewaySnapshotConnection({
    enabled: !relayClientEnabled,
    authToken,
    tabId: selectedTabId,
    generation: selectedTabGenerationRef.current,
    instanceId: isAskAgentSelected ? "" : selectedTabId,
    askAgentSelected: isAskAgentSelected,
    routeByInstance,
    streamCoalesceMs:
      typeof window.matchMedia === "function" &&
      window.matchMedia(TOUCH_POINTER_MEDIA_QUERY).matches
        ? 500
        : 150,
    buildSnapshotApiPath,
    buildEventsApiPath,
    readSnapshotResponse: readGatewaySnapshotResponse,
    commitSnapshot,
    setAskAgentCapabilities,
    setStatus,
    fetchModes,
    fetchModels,
    fetchSlashCommands,
    fetchInstances,
    isPollingActive: () => surfaceVisibleRef.current,
    instancePollIntervalMs: consumerShell ? 10_000 : 2_000,
    observeConnection: observeGatewayConnection,
  });
  const {
    dispatchCommand: dispatchRelayCommand,
    requestSessionDetail: requestRelaySessionDetail,
    requestBlockDetail: requestRelayBlockDetail,
    blockDetailScopeKey,
    resync: resyncRelay,
  } = useRelayGatewayConnection({
    enabled: relayClientEnabled,
    selectedTabId,
    selectedTabGeneration: selectedTabGenerationRef.current,
    commitSnapshot,
    setStatus,
    onOperation: (operation) => {
      if (operation.state === "accepted") return;
      if (operation.kind === "session.send") {
        const selection = pendingRelaySendSelectionsRef.current.get(
          operation.operationId,
        );
        pendingRelaySendSelectionsRef.current.delete(operation.operationId);
        if (
          (operation.state === "completed" ||
            operation.state === "uncertain") &&
          selection
        ) {
          refreshDetachedSelection(selection);
        }
        setSendStatus(
          operation.state === "completed"
            ? "Sent"
            : `Send ${operation.state}: ${operation.message ?? "unknown status"}`,
        );
      } else if (operation.kind === "session.stop") {
        setSendStatus(
          operation.state === "completed"
            ? "Stopped"
            : `Stop ${operation.state}: ${operation.message ?? "unknown status"}`,
        );
      } else if (operation.kind === "session.select") {
        setSessionHistoryError(
          operation.state === "completed"
            ? null
            : `Session selection ${operation.state}: ${operation.message ?? "unknown status"}`,
        );
      }
    },
  });

  const requestTranscriptDetail = useCallback(
    (request: TranscriptBlockDetailRequest) =>
      relayClientEnabled || isAskAgentSelected
        ? requestRelayBlockDetail(request)
        : requestDirectTranscriptDetail({
            authToken,
            url: buildApiPathForInstance(
              "/api/transcript-detail",
              selectedTabId,
            ),
            request,
          }),
    [
      authToken,
      buildApiPathForInstance,
      isAskAgentSelected,
      relayClientEnabled,
      requestRelayBlockDetail,
      selectedTabId,
    ],
  );

  useEffect(() => {
    if (!detachedDetailRefresh) return;
    const { selection } = detachedDetailRefresh;
    const detailKey = logicalTabSelectionKey(selection);
    const selectionGeneration = logicalSelectionGenerationRef.current;
    const controller = new AbortController();
    let cancelled = false;
    const refreshState = detachedRefreshStateRef.current;
    refreshState.inFlight = true;
    void (async () => {
      try {
        const detail = relayClientEnabled
          ? ((
              await requestRelaySessionDetail({
                ...selection,
                signal: controller.signal,
              })
            )?.detail ?? null)
          : await requestDirectSessionDetail({
              authToken,
              request: selection,
              buildApiPathForInstance,
              signal: controller.signal,
            });
        if (!detail || cancelled || controller.signal.aborted) return;
        if (
          selectedTabIdRef.current !== selection.instanceId ||
          logicalSelectionGenerationRef.current !== selectionGeneration ||
          !selectedLogicalTabRef.current ||
          logicalTabSelectionKey(selectedLogicalTabRef.current) !== detailKey
        ) {
          return;
        }
        oversizedDetailKeyRef.current = null;
        cacheDetachedSessionDetail(
          detachedDetailCacheRef.current,
          detailKey,
          detail,
        );
        const latestOwner = snapshotCacheRef.current.get(
          selection.instanceId,
        )?.snapshot;
        if (!latestOwner) return;
        setSnapshot(mergeDetachedSessionDetail(latestOwner, detail));
      } catch (error) {
        if (cancelled || controller.signal.aborted) return;
        if (isSessionDetailTooLarge(error)) {
          oversizedDetailKeyRef.current = detailKey;
        }
        setStatus(`Session detail unavailable: ${String(error)}`);
      } finally {
        if (!cancelled) {
          refreshState.inFlight = false;
          // Replay a deferred request only for the tab this fetch served.
          if (
            refreshState.dirty &&
            (refreshState.key ?? detailKey) === detailKey
          ) {
            refreshState.dirty = false;
            scheduleDetachedRefresh(selection);
          }
        }
      }
    })();
    return () => {
      cancelled = true;
      refreshState.inFlight = false;
      controller.abort();
    };
  }, [
    authToken,
    buildApiPathForInstance,
    detachedDetailRefresh,
    relayClientEnabled,
    requestRelaySessionDetail,
    scheduleDetachedRefresh,
  ]);

  // Owner updates only describe the session VS Code has focused, so a busy or
  // waiting tab that is not focused gets nothing to trigger a refresh. Poll it
  // while it is working or waiting for input; idle tabs do not change.
  const [detachedPollSelection, setDetachedPollSelection] =
    useState<BrowserLogicalTabSelection | null>(null);
  useEffect(() => {
    const selection = selectedLogicalTab;
    const ownerSnapshot = snapshotCacheRef.current.get(selectedTabId)?.snapshot;
    const tab =
      selection && !isAskAgentSelected && selection.instanceId === selectedTabId
        ? ownerSnapshot?.session.chatWorkspace?.tabs.find(
            (candidate) =>
              candidate.tabId === selection.tabId &&
              candidate.sessionId === selection.sessionId,
          )
        : undefined;
    const active =
      Boolean(tab) &&
      ownerSnapshot?.session.foreground?.sessionId !== selection?.sessionId &&
      Boolean(tab?.busy || tab?.needsAttention);
    const next = active ? selection : null;
    setDetachedPollSelection((current) =>
      (current ? logicalTabSelectionKey(current) : null) ===
      (next ? logicalTabSelectionKey(next) : null)
        ? current
        : next,
    );
  }, [
    isAskAgentSelected,
    ownerSnapshotRevision,
    selectedLogicalTab,
    selectedTabId,
  ]);
  useEffect(() => {
    if (!detachedPollSelection) return;
    const timer = window.setInterval(
      () => scheduleDetachedRefresh(detachedPollSelection),
      DETACHED_DETAIL_POLL_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
  }, [detachedPollSelection, scheduleDetachedRefresh]);

  useEffect(() => {
    if (isAskAgentSelected) {
      detachedSelectionEffectKeyRef.current = null;
      return;
    }
    const ownerSnapshot = snapshotCacheRef.current.get(selectedTabId)?.snapshot;
    const workspace = ownerSnapshot?.session.chatWorkspace;
    if (!ownerSnapshot || !workspace) return;
    pruneDetachedSessionDetailCache(
      detachedDetailCacheRef.current,
      selectedTabId,
      workspace,
    );

    const tabs = selectableLogicalTabs(workspace);
    const current = selectedLogicalTabRef.current;
    const selectedTab = current
      ? tabs.find(
          (tab) =>
            current.instanceId === selectedTabId &&
            current.controllerEpoch === workspace.controllerEpoch &&
            current.tabId === tab.tabId &&
            current.sessionId === tab.sessionId,
        )
      : undefined;
    if (!selectedTab) {
      const preferred =
        tabs.find((tab) => tab.tabId === workspace.focusedTabId) ??
        tabs.find(
          (tab) =>
            tab.sessionId === ownerSnapshot.session.foreground?.sessionId,
        ) ??
        tabs[0];
      if (!preferred) {
        logicalSelectionByInstanceRef.current.delete(selectedTabId);
        selectedLogicalTabRef.current = null;
        logicalSelectionGenerationRef.current += 1;
        setSelectedLogicalTab(null);
        return;
      }
      const next = logicalTabSelection(selectedTabId, workspace, preferred);
      if (!next) return;
      logicalSelectionByInstanceRef.current.set(selectedTabId, next);
      selectedLogicalTabRef.current = next;
      logicalSelectionGenerationRef.current += 1;
      setSelectedLogicalTab(next);
      persistStoredBrowserSelection(
        storedWorkspaceSelection(selectedTabId, next),
      );
      return;
    }

    const selection = current!;
    logicalSelectionByInstanceRef.current.set(selectedTabId, selection);
    persistStoredBrowserSelection(
      storedWorkspaceSelection(selectedTabId, selection),
    );
    if (ownerSnapshot.session.foreground?.sessionId === selection.sessionId) {
      detachedSelectionEffectKeyRef.current = null;
      setSnapshot(ownerSnapshot);
      return;
    }

    const detailKey = logicalTabSelectionKey(selection);
    const cachedDetail = detachedDetailCacheRef.current.get(detailKey);
    const selectionUnchanged =
      detachedSelectionEffectKeyRef.current === detailKey;
    detachedSelectionEffectKeyRef.current = detailKey;
    if (selectionUnchanged) {
      // Only the owner snapshot changed: keep any cached detail on screen and
      // request a throttled refresh through the refresh effect, which owner
      // updates do not cancel. Restarting the debounced fetch below on every
      // owner update starved this tab while the focused session streamed.
      if (cachedDetail) {
        setSnapshot(mergeDetachedSessionDetail(ownerSnapshot, cachedDetail));
      }
      scheduleDetachedRefresh(selection);
      return;
    }
    if (cachedDetail) {
      setSnapshot(mergeDetachedSessionDetail(ownerSnapshot, cachedDetail));
    } else {
      setSnapshot(null);
    }

    const selectionGeneration = logicalSelectionGenerationRef.current;
    const controller = new AbortController();
    void (async () => {
      try {
        const detail = relayClientEnabled
          ? ((
              await requestRelaySessionDetail({
                ...selection,
                signal: controller.signal,
              })
            )?.detail ?? null)
          : await requestDirectSessionDetail({
              authToken,
              request: selection,
              buildApiPathForInstance,
              signal: controller.signal,
            });
        if (!detail || controller.signal.aborted) return;
        if (
          selectedTabIdRef.current !== selection.instanceId ||
          logicalSelectionGenerationRef.current !== selectionGeneration ||
          !selectedLogicalTabRef.current ||
          logicalTabSelectionKey(selectedLogicalTabRef.current) !== detailKey
        ) {
          return;
        }
        oversizedDetailKeyRef.current = null;
        cacheDetachedSessionDetail(
          detachedDetailCacheRef.current,
          detailKey,
          detail,
        );
        const latestOwner = snapshotCacheRef.current.get(
          selection.instanceId,
        )?.snapshot;
        if (!latestOwner) return;
        setSnapshot(mergeDetachedSessionDetail(latestOwner, detail));
      } catch (error) {
        if (controller.signal.aborted) return;
        if (isSessionDetailTooLarge(error)) {
          oversizedDetailKeyRef.current = detailKey;
        }
        setStatus(`Session detail unavailable: ${String(error)}`);
      }
    })();
    return () => {
      controller.abort();
    };
  }, [
    authToken,
    buildApiPathForInstance,
    isAskAgentSelected,
    ownerSnapshotRevision,
    relayClientEnabled,
    requestRelaySessionDetail,
    selectedLogicalTab,
    selectedTabId,
  ]);

  useEffect(() => {
    if (!relayClientEnabled) {
      pendingRelaySendSelectionsRef.current.clear();
      return;
    }
    return () => pendingRelaySendSelectionsRef.current.clear();
  }, [relayClientEnabled]);

  const fetchInstancesRef = useRef(fetchInstances);
  fetchInstancesRef.current = fetchInstances;
  const previousSurfaceActivelyVisibleRef = useRef(surfaceActivelyVisible);
  useEffect(() => {
    const wasVisible = previousSurfaceActivelyVisibleRef.current;
    previousSurfaceActivelyVisibleRef.current = surfaceActivelyVisible;
    if (!relayClientEnabled && !wasVisible && surfaceActivelyVisible) {
      void fetchInstancesRef.current();
    }
  }, [relayClientEnabled, surfaceActivelyVisible]);

  useEffect(() => {
    if (!relayClientEnabled || !surfaceActivelyVisible) return;
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void fetchInstancesRef.current();
      }
    };
    void fetchInstancesRef.current();
    const timer = window.setInterval(refresh, consumerShell ? 10_000 : 2_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [consumerShell, relayClientEnabled, surfaceActivelyVisible]);

  useEffect(() => {
    if (!relayClientEnabled) return;
    const tabId = selectedTabId;
    const generation = selectedTabGenerationRef.current;
    if (isAskAgentSelected) {
      void fetchModes(selectedInstanceId, tabId, generation);
      void fetchSlashCommands(selectedInstanceId, true, tabId, generation);
    }
    if (isAskAgentSelected || selectedInstanceId) {
      void fetchModels(
        selectedInstanceId,
        isAskAgentSelected,
        tabId,
        generation,
      );
    }
  }, [associatedInstanceId, relayClientEnabled, selectedTabId]);

  useEffect(() => {
    if (!showHistory || isAskAgentSelected || !selectedInstanceId) return;
    void fetchSessions(
      selectedInstanceId,
      false,
      selectedTabId,
      selectedTabGenerationRef.current,
    );
  }, [isAskAgentSelected, selectedInstanceId, selectedTabId, showHistory]);

  useEffect(() => {
    if (!environmentPanelOpen || isAskAgentSelected || !selectedInstanceId) {
      return;
    }
    void fetchDebugInfo(selectedInstanceId);
  }, [environmentPanelOpen, isAskAgentSelected, selectedInstanceId]);

  useEffect(() => {
    if (isAskAgentSelected || !selectedProjectId) {
      return;
    }
    const tabId = selectedTabId;
    const generation = selectedTabGenerationRef.current;
    void fetchModes(selectedInstanceId, tabId, generation, selectedProjectId);
    void fetchSlashCommands(
      selectedInstanceId,
      false,
      tabId,
      generation,
      selectedProjectId,
    );
  }, [selectedTabId, selectedProjectId]);

  // Re-fetch the model list when the gateway signals a model-metadata change
  // (e.g. Anthropic dynamic capability refresh). Keeps browser models in parity
  // without a dedicated event (Target A / Q7).
  const modelsVersion = snapshot?.modelsVersion;
  useEffect(() => {
    if (modelsVersion === undefined || modelsVersion === 0) return;
    void fetchModels();
  }, [modelsVersion]);
  useEffect(() => {
    if (!desktopAskAgentOwnerId || !isAskAgentSelected) return;
    void fetchModels(
      selectedInstanceId,
      true,
      BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
      selectedTabGenerationRef.current,
    );
  }, [
    desktopAskAgentOwner.revision,
    desktopAskAgentOwnerId,
    isAskAgentSelected,
    selectedInstanceId,
  ]);

  const pluginsVersion = snapshot?.pluginsVersion;
  useEffect(() => {
    if (
      !agentPluginManagerOpen ||
      isAskAgentSelected ||
      !agentPluginManagerProjectId
    ) {
      return;
    }
    void refreshAgentPluginManager(agentPluginManagerProjectId);
  }, [pluginsVersion]);

  useEffect(() => {
    if (!agentPluginManagerOpen) return;
    if (isAskAgentSelected || !selectedProjectId) {
      agentPluginManagerRequestGenerationRef.current += 1;
      setAgentPluginManagerOpen(false);
      setAgentPluginManagerSnapshot(null);
      setAgentPluginManagerProjectId(null);
      setAgentPluginManagerError(null);
      return;
    }
    setAgentPluginManagerProjectId(selectedProjectId);
    void refreshAgentPluginManager(selectedProjectId);
  }, [selectedInstanceId, selectedProjectId]);

  const foreground = snapshot?.session.foreground ?? null;
  const [mcpWatchRevealVersion, setMcpWatchRevealVersion] = useState(0);
  const mcpWatchSessionId = foreground?.sessionId ?? "no-session";
  const mcpWatchIdentities = useMcpResourceWatchReveal(
    mcpWatchSessionId,
    foreground?.mcpResourceWatches ?? [],
    () => {
      if (!isAskAgentSelected)
        setMcpWatchPanels((panels) => ({
          ...panels,
          [mcpWatchSessionId]: true,
        }));
    },
  );
  const mcpWatchPanelOpen =
    !isAskAgentSelected &&
    (mcpWatchPanels[mcpWatchSessionId] ??
      (foreground?.mcpResourceWatches?.length ?? 0) > 0);
  const askAgentStatusRef = useRef(status);
  askAgentStatusRef.current = status;
  const askAgentForegroundMissing =
    isAskAgentSelected && !quickAsk && !foreground;
  // Self-heal: an Ask Agent page without a session shows a placeholder model
  // and ignores the saved model until the user picks one. Whatever dropped
  // the initial snapshot (helper restart, a rejected stream update, a data
  // plane switch), fetch the helper's current state and adopt it. Each
  // attempt is logged so the dropped-snapshot cause can be diagnosed.
  useEffect(() => {
    if (!askAgentForegroundMissing) return;
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (delayMs: number): void => {
      if (cancelled || attempt >= 5) return;
      timer = setTimeout(() => void recover(), delayMs);
    };
    const recover = async (): Promise<void> => {
      timer = undefined;
      if (cancelled) return;
      attempt += 1;
      const fields = {
        attempt,
        relayClientEnabled,
        streamStatus: askAgentStatusRef.current,
        targetSessionId: askAgentSessionTargetRef.current,
      };
      try {
        const response = await fetch("/api/ask-agent/session", {
          credentials: "same-origin",
          headers: { Authorization: `Bearer ${authToken}` },
        });
        if (cancelled) return;
        if (!response.ok) {
          askAgentDiagnosticLogRef.current("session.recover", {
            ...fields,
            ok: false,
            status: response.status,
          });
          schedule(3_000);
          return;
        }
        const next = await readGatewaySnapshotResponse(response);
        if (cancelled) return;
        let committed = commitAskAgentSnapshot(next.snapshot);
        let adoptedHelperSession = false;
        if (!committed && next.snapshot.session.foreground) {
          // The page's session target no longer matches the helper. Showing
          // the helper's active chat beats an unusable composer.
          askAgentSessionTargetRef.current = null;
          adoptedHelperSession = true;
          committed = commitAskAgentSnapshot(next.snapshot);
        }
        if (committed && next.askAgentCapabilities) {
          setAskAgentCapabilities(next.askAgentCapabilities);
        }
        askAgentDiagnosticLogRef.current("session.recover", {
          ...fields,
          ok: true,
          committed,
          adoptedHelperSession,
          helperSessionId: next.snapshot.session.foreground?.sessionId ?? null,
          model: next.snapshot.session.foreground?.model ?? null,
        });
        if (!committed) schedule(3_000);
      } catch (error) {
        if (cancelled) return;
        askAgentDiagnosticLogRef.current("session.recover", {
          ...fields,
          ok: false,
          error: String(error),
        });
        schedule(3_000);
      }
    };
    schedule(1_500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [
    askAgentForegroundMissing,
    authToken,
    commitAskAgentSnapshot,
    relayClientEnabled,
  ]);
  // Ask Agent hosts whose turns can take queued messages in at the next
  // break, like VS Code's "Interject at next break".
  const askAgentInterjectionAvailable =
    foreground?.queueInterjectionAvailable === true ||
    askAgentCapabilities.some(
      (capability) =>
        capability.capabilityId === ASK_AGENT_QUEUE_INTERJECT_CAPABILITY &&
        capability.state === "enabled",
    );
  const foregroundProjectedMessages = foreground?.projectedMessages;
  const foregroundMessageQueue = foreground?.messageQueue;
  const messageQueue = useMemo<AppState["messageQueue"]>(() => {
    const confirmedMessages = foregroundMessageQueue ?? [];
    const confirmedIds = new Set(
      confirmedMessages.map((message) => message.id),
    );
    const committedUserMessages = (foregroundProjectedMessages ?? []).filter(
      (message) => message.role === "user",
    );
    const matchedCommittedIds = new Set<string>();
    const optimisticMessages = optimisticQueuedMessages.filter(
      ({ sessionId, message, baselineUserMessageIds, confirmedAt }) => {
        if (
          sessionId !== foreground?.sessionId ||
          confirmedIds.has(message.id) ||
          (confirmedAt !== undefined &&
            !isWithinStaleQueueGrace(confirmedAt, foreground?.streaming))
        ) {
          return false;
        }
        const committed = committedUserMessages.find(
          (candidate) =>
            !matchedCommittedIds.has(candidate.id) &&
            !baselineUserMessageIds.has(candidate.id) &&
            (candidate.id === message.id || candidate.content === message.text),
        );
        if (!committed) return true;
        matchedCommittedIds.add(committed.id);
        return false;
      },
    );
    return [
      ...confirmedMessages,
      ...optimisticMessages.map(({ message }) => message),
    ];
  }, [
    foreground?.sessionId,
    foreground?.streaming,
    foregroundMessageQueue,
    foregroundProjectedMessages,
    optimisticQueuedMessages,
  ]);
  const pendingMessageQueueIds = useMemo(() => {
    const confirmedIds = new Set(
      (foregroundMessageQueue ?? []).map((message) => message.id),
    );
    return new Set(
      optimisticQueuedMessages
        .filter(
          ({ sessionId, message, confirmedAt }) =>
            sessionId === foreground?.sessionId &&
            confirmedAt === undefined &&
            !confirmedIds.has(message.id) &&
            messageQueue.some((queued) => queued.id === message.id),
        )
        .map(({ message }) => message.id),
    );
  }, [
    foreground?.sessionId,
    foregroundMessageQueue,
    messageQueue,
    optimisticQueuedMessages,
  ]);
  const pendingUserMessages = useMemo(() => {
    const confirmedUsers = (foregroundProjectedMessages ?? []).filter(
      (message) => message.role === "user",
    );
    const queuedIds = new Set(
      (foregroundMessageQueue ?? []).map((message) => message.id),
    );
    const matchedIds = new Set<string>();
    return optimisticUserMessages.filter(
      ({ sessionId, message, baselineUserMessageCount }) => {
        if (sessionId !== foreground?.sessionId) return false;
        const committed = confirmedUsers.find(
          (candidate, index) =>
            !matchedIds.has(candidate.id) &&
            (candidate.id === message.id ||
              (index >= baselineUserMessageCount &&
                candidate.origin === "browser" &&
                candidate.content === message.content)),
        );
        if (committed) matchedIds.add(committed.id);
        return !committed && !queuedIds.has(message.id);
      },
    );
  }, [
    foreground?.sessionId,
    foregroundMessageQueue,
    foregroundProjectedMessages,
    optimisticUserMessages,
  ]);
  const messages = useMemo<ChatMessage[]>(
    () => [
      ...(foregroundProjectedMessages ?? []),
      ...pendingUserMessages.map(({ message }) => message),
    ],
    [foregroundProjectedMessages, pendingUserMessages],
  );

  useEffect(() => {
    if (!foregroundProjectedMessages) return;
    const confirmedUsers = foregroundProjectedMessages.filter(
      (message) => message.role === "user",
    );
    const queuedIds = new Set(
      (foregroundMessageQueue ?? []).map((message) => message.id),
    );
    setOptimisticUserMessages((current) => {
      const matchedIds = new Set<string>();
      const next = current.filter(
        ({ sessionId, message, baselineUserMessageCount }) => {
          if (sessionId !== foreground?.sessionId) return true;
          if (queuedIds.has(message.id)) return false;
          const committed = confirmedUsers.find(
            (candidate, index) =>
              !matchedIds.has(candidate.id) &&
              (candidate.id === message.id ||
                (index >= baselineUserMessageCount &&
                  candidate.origin === "browser" &&
                  candidate.content === message.content)),
          );
          if (!committed) return true;
          matchedIds.add(committed.id);
          return false;
        },
      );
      return next.length === current.length ? current : next;
    });
  }, [
    foreground?.sessionId,
    foregroundMessageQueue,
    foregroundProjectedMessages,
  ]);

  useEffect(() => {
    if (!foregroundMessageQueue || !foregroundProjectedMessages) return;
    const confirmedIds = new Set(
      foregroundMessageQueue.map((message) => message.id),
    );
    const committedUserMessages = foregroundProjectedMessages.filter(
      (message) => message.role === "user",
    );
    const streaming = Boolean(foreground?.streaming);
    setOptimisticQueuedMessages((current) => {
      const matchedCommittedIds = new Set<string>();
      let changed = false;
      const next: typeof current = [];
      for (const entry of current) {
        const { sessionId, message, baselineUserMessageIds } = entry;
        if (sessionId !== foreground?.sessionId) {
          changed = true;
          continue;
        }
        const committed = committedUserMessages.find(
          (candidate) =>
            !matchedCommittedIds.has(candidate.id) &&
            !baselineUserMessageIds.has(candidate.id) &&
            (candidate.id === message.id || candidate.content === message.text),
        );
        if (committed) {
          matchedCommittedIds.add(committed.id);
          changed = true;
          continue;
        }
        if (confirmedIds.has(message.id)) {
          // Ask Agent keeps the confirmed copy for a short grace period;
          // elsewhere the owner's queue rules straight away.
          if (!isAskAgentSelected) {
            changed = true;
            continue;
          }
          if (entry.confirmedAt === undefined) {
            next.push({ ...entry, confirmedAt: Date.now() });
            changed = true;
            continue;
          }
        } else if (
          entry.confirmedAt !== undefined &&
          !isWithinStaleQueueGrace(entry.confirmedAt, streaming)
        ) {
          // Gone from a current owner queue: sent or removed.
          changed = true;
          continue;
        }
        next.push(entry);
      }
      return changed ? next : current;
    });
  }, [
    foreground?.sessionId,
    foreground?.streaming,
    foregroundMessageQueue,
    foregroundProjectedMessages,
    isAskAgentSelected,
    optimisticQueuedMessages,
  ]);

  const reasoningEffort: ReasoningEffort = foreground
    ? (foreground.reasoningEffort ??
      (foreground.thinkingEnabled === false ? "none" : "high"))
    : "none";
  const effectiveReasoningEffort =
    thinkingPending && pendingReasoningEffort !== null
      ? pendingReasoningEffort
      : reasoningEffort;
  const effectiveServiceTier =
    pendingServiceTier && pendingServiceTier.sessionId === foreground?.sessionId
      ? pendingServiceTier.tier
      : (foreground?.serviceTier ?? "standard");

  const diffs = snapshot?.diffs ?? [];
  const snapshotBackground = snapshot?.background;
  const background = useMemo(
    () => dedupeBackgroundSessions(snapshotBackground ?? []),
    [snapshotBackground],
  );
  const openTranscriptBackground = useMemo(
    () =>
      transcriptView
        ? background.find((session) => session.id === transcriptView.sessionId)
        : undefined,
    [background, transcriptView],
  );
  // The Assistant reaches the open chat's background agents through its Ask
  // Agent bridge (cookie auth): transcript, stop and steer only. Workspace
  // tabs use the mirrored VS Code window's background API.
  const assistantFleet = product === "assistant" && isAskAgentSelected;
  const postBackground = useCallback(
    (
      endpoint: "stop" | "open-transcript" | "action",
      body: Record<string, unknown>,
    ): Promise<Response> => {
      if (assistantFleet) {
        const route =
          endpoint === "open-transcript"
            ? "transcript"
            : endpoint === "action"
              ? "steer"
              : "stop";
        return fetch(`/api/ask-agent/background/${route}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      }
      return fetch(buildApiPath(`/api/background/${endpoint}`), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(body),
      });
    },
    [assistantFleet, authToken, buildApiPath],
  );
  useEffect(() => {
    if (!transcriptView?.visible || !openTranscriptBackground) return;
    let cancelled = false;
    const sessionId = transcriptView.sessionId;
    void (async () => {
      try {
        const response = await postBackground("open-transcript", {
          sessionId,
        });
        const body = (await response.json()) as {
          ok?: boolean;
          transcript?: {
            sessionId: string;
            task: string;
            messages: unknown[];
          };
        };
        if (cancelled || !body.ok || !body.transcript) return;
        const converted = agentMessagesToChatMessages(body.transcript.messages);
        setTranscriptView((current) => {
          if (current?.sessionId !== sessionId) return current;
          const stillRunning =
            openTranscriptBackground.status === "streaming" ||
            openTranscriptBackground.status === "tool_executing" ||
            openTranscriptBackground.status === "awaiting_approval";
          return {
            ...current,
            task: body.transcript!.task,
            messages:
              stillRunning && converted.length < current.messages.length
                ? current.messages
                : converted,
          };
        });
      } catch {
        // Keep the last transcript snapshot; a later background update can retry.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    postBackground,
    openTranscriptBackground?.completedAt,
    openTranscriptBackground?.errorMessage,
    openTranscriptBackground?.lastActiveAt,
    openTranscriptBackground?.lastProgressAt,
    openTranscriptBackground?.status,
    openTranscriptBackground?.streamingText,
    transcriptView?.sessionId,
    transcriptView?.visible,
  ]);
  useEffect(() => {
    if (askAgentOnly) return;
    void registerBrowserGatewayNotificationServiceWorker();
  }, [askAgentOnly]);

  useEffect(() => {
    const syncNotificationPreference = () => {
      const preference = readBrowserGatewayNotificationPreference();
      notificationPreferenceRef.current = preference;
      setNotificationPreference(preference);
      setNotificationPermission(notificationPermissionState());
    };
    window.addEventListener("storage", syncNotificationPreference);
    return () =>
      window.removeEventListener("storage", syncNotificationPreference);
  }, []);

  async function enableBrowserNotifications(): Promise<void> {
    const permission = await requestBrowserGatewayNotificationPermission();
    setNotificationPermission(permission);
    writeBrowserGatewayNotificationPromptDismissed(true);
    setNotificationPromptOpen(false);
    if (permission === "granted") {
      setNotificationPreference((current) => {
        const next = current === "off" ? "attention" : current;
        writeBrowserGatewayNotificationPreference(next);
        return next;
      });
      setNotificationStatus("Browser notifications enabled");
      return;
    }
    setNotificationStatus(
      permission === "unavailable"
        ? "Notifications require a secure browser origin (HTTPS or localhost)."
        : permission === "denied"
          ? "Notifications are blocked in this browser."
          : "Notification permission was not granted.",
    );
  }

  function dismissBrowserNotificationPrompt(): void {
    writeBrowserGatewayNotificationPromptDismissed(true);
    setNotificationPromptOpen(false);
  }

  function setBrowserNotificationPreference(
    preference: BrowserGatewayNotificationPreference,
  ): void {
    setNotificationPreference(preference);
    writeBrowserGatewayNotificationPreference(preference);
    setNotificationStatus(
      preference === "off"
        ? "Browser notifications turned off"
        : notificationPermission === "granted"
          ? "Browser notification preference saved"
          : "Choose Enable notifications to allow browser alerts.",
    );
  }
  const pendingApproval = snapshot?.ui.approval ?? null;
  const snapshotQuestion =
    foreground?.questionRequest ?? snapshot?.ui.question ?? null;
  const lastPendingQuestionRef = useRef<{
    sessionId: string;
    tabId: string;
    question: NonNullable<typeof snapshotQuestion>;
  } | null>(null);
  if (snapshotQuestion && foreground?.sessionId) {
    lastPendingQuestionRef.current = {
      sessionId: foreground.sessionId,
      tabId: selectedTabId,
      question: snapshotQuestion,
    };
  }
  // Both question sources can briefly disappear while a turn is running. Keep
  // the card mounted unless its request was explicitly cleared.
  const lastPendingQuestion = lastPendingQuestionRef.current;
  // `recentEvents` is a bounded window and is always empty on the relay data
  // plane, so also treat an answered/completed ask_user call in the transcript
  // as cleared. Otherwise a question answered on another surface (VS Code)
  // would stay mounted until the turn ends.
  const questionWasCleared =
    snapshot?.ui.recentEvents.some(
      (event) =>
        event.type === "agentQuestionCleared" &&
        event.id === lastPendingQuestion?.question.id,
    ) ||
    (lastPendingQuestion !== null &&
      isQuestionResolvedInTranscript(
        messages,
        lastPendingQuestion.question.toolCallId,
      ));
  const pendingQuestion =
    snapshotQuestion ??
    ((foreground?.status === "awaiting_approval" || foreground?.streaming) &&
    lastPendingQuestion?.sessionId === foreground.sessionId &&
    lastPendingQuestion?.tabId === selectedTabId &&
    !questionWasCleared
      ? lastPendingQuestion.question
      : null);
  if (!pendingQuestion) lastPendingQuestionRef.current = null;
  const pendingFormElicitation = snapshot?.ui.formElicitation ?? null;
  const pendingUrlElicitation = snapshot?.ui.urlElicitation ?? null;
  const visibleApproval =
    pendingApproval && pendingApproval.id !== localDismissedApprovalId
      ? pendingApproval
      : null;
  // `pendingQuestion` is derived from two sources (foreground projection and the
  // UI event snapshot) that clear at slightly different times during a submit
  // round-trip, so the card can toggle on/off after the user answers. Optimistically
  // hide it once submitted locally, mirroring `visibleApproval` above.
  const visibleQuestion =
    pendingQuestion && pendingQuestion.id !== localDismissedQuestionId
      ? pendingQuestion
      : null;
  const snapshotQuestionProgress = snapshot?.ui.questionProgress ?? null;
  const {
    progress: localQuestionProgress,
    attachments: activeQuestionAttachments,
  } = getQuestionDraft(visibleQuestion?.id);
  const localProgressForVisibleQuestion =
    localQuestionProgress && visibleQuestion
      ? { id: visibleQuestion.id, ...localQuestionProgress }
      : null;
  // The gateway republishes browser-originated progress. Keep the browser's
  // local copy until another surface makes a newer update, so a snapshot-driven
  // card recreation cannot reset it to the first question.
  const remoteQuestionProgress =
    snapshotQuestionProgress &&
    (snapshotQuestionProgress.origin !== questionProgressOriginRef.current ||
      !localProgressForVisibleQuestion)
      ? snapshotQuestionProgress
      : localProgressForVisibleQuestion;

  useEffect(() => {
    setQuestionContextMode(null);
  }, [visibleQuestion?.id]);
  useEffect(() => {
    if (
      snapshotQuestionProgress &&
      snapshotQuestionProgress.id === visibleQuestion?.id &&
      snapshotQuestionProgress.origin !== questionProgressOriginRef.current
    ) {
      clearLocalQuestionProgress(snapshotQuestionProgress.id);
    }
  }, [snapshotQuestionProgress, visibleQuestion?.id]);
  const activeQuestionStep =
    remoteQuestionProgress && remoteQuestionProgress.id === visibleQuestion?.id
      ? remoteQuestionProgress.step
      : 0;
  const activeQuestionContextMode = visibleQuestion
    ? questionContextMode?.requestId === visibleQuestion.id
      ? questionContextMode.state
      : {
          revision: "initial",
          questionId: visibleQuestion.questions[activeQuestionStep]?.id ?? "",
          initialText:
            remoteQuestionProgress?.id === visibleQuestion.id
              ? (remoteQuestionProgress.notes[
                  visibleQuestion.questions[activeQuestionStep]?.id ?? ""
                ] ?? "")
              : "",
          focusComposer:
            visibleQuestion.questions[activeQuestionStep]?.type !== "text" &&
            visibleQuestion.questions[activeQuestionStep]?.type !==
              "confirmation",
          onCommit: () => undefined,
          canGoBack: false,
          onBack: () => undefined,
          primaryLabel: "Submit" as const,
          primaryDisabled: true,
          onPrimary: () => undefined,
          hidePrimaryAction:
            visibleQuestion.questions[activeQuestionStep]?.type ===
            "confirmation",
        }
    : null;
  useEffect(() => {
    if (visibleQuestion?.id) setComposerCollapsed(false);
  }, [visibleQuestion?.id]);

  const visibleApprovalDiff = (() => {
    if (visibleApproval?.kind !== "write") return undefined;
    const exact = diffs.find((diff) => diff.requestId === visibleApproval.id);
    if (exact) return exact;
    if (!visibleApproval.filePath) return undefined;
    const pathMatches = diffs.filter(
      (diff) => diff.filePath === visibleApproval.filePath,
    );
    return pathMatches.length === 1 ? pathMatches[0] : undefined;
  })();
  const reviewPaneVisible = !isAskAgentSelected && Boolean(visibleApprovalDiff);
  const canOpenMobileReview = mobileLayout && reviewPaneVisible;
  const mobileReviewOpen =
    mobileLayout && mobilePane === "review" && canOpenMobileReview;
  const awaitingUserInput = Boolean(
    visibleApproval ||
    visibleQuestion ||
    pendingFormElicitation ||
    pendingUrlElicitation ||
    instanceOptions.some(
      (instance) => instance.status?.kind === "awaiting_approval",
    ),
  );
  const askAgentMemoryCandidateNudge =
    isAskAgentSelected && !visibleApproval
      ? (snapshot?.ui.memoryCandidateNudge ?? null)
      : null;
  const askAgentProjectHandoff =
    isAskAgentSelected && !visibleApproval
      ? (snapshot?.ui.projectHandoff ?? null)
      : null;
  const askAgentReadGrants =
    isAskAgentSelected && !visibleApproval
      ? (snapshot?.ui.readGrants ?? [])
      : [];
  const askAgentCommandPolicy: AskAgentCommandPolicy = (isAskAgentSelected
    ? snapshot?.ui.commandPolicy
    : undefined) ?? { approveForMe: false, rules: [] };
  const askAgentCommandDestinations = askAgentCommandPolicy.destinations ?? [];
  const askAgentHasCommandGrant = askAgentReadGrants.some(
    (grant) => grant.access === "commands" || grant.access === "read_commands",
  );
  const askAgentHandoffTargets = instanceOptions.filter(
    (instance) => instance.disconnectedAt === undefined,
  );
  const askAgentStatusNotice = buildAskAgentStatusNotice({
    isAskAgentSelected,
    standaloneDesktop: askAgentOnly,
    foreground,
    capabilities: askAgentCapabilities,
    modelCatalog: askAgentModelCatalog,
  });

  useEffect(() => {
    const previousVisibleApprovalId = lastVisibleApprovalIdRef.current;
    const currentVisibleApprovalId = visibleApproval?.id ?? null;

    if (
      previousVisibleApprovalId !== null &&
      currentVisibleApprovalId === null &&
      mobilePane === "review"
    ) {
      setMobilePane(null);
    }

    lastVisibleApprovalIdRef.current = currentVisibleApprovalId;
  }, [mobilePane, visibleApproval?.id]);

  useEffect(() => {
    if (!reviewPaneVisible) {
      sidePaneResizeCleanupRef.current?.();
      sidePaneResizeCleanupRef.current = null;
    }
    if (mobilePane === "review" && !canOpenMobileReview) {
      setMobilePane(null);
    }
  }, [canOpenMobileReview, mobilePane, reviewPaneVisible]);

  useEffect(() => {
    if (!thinkingPending || !foreground || pendingReasoningEffort === null)
      return;
    if (foreground.reasoningEffort === pendingReasoningEffort) {
      setThinkingPending(false);
      setPendingReasoningEffort(null);
    }
  }, [
    thinkingPending,
    pendingReasoningEffort,
    foreground,
    foreground?.reasoningEffort,
  ]);

  const foregroundServiceTier = foreground?.serviceTier ?? "standard";
  useEffect(() => {
    if (!pendingServiceTier) return;
    if (
      pendingServiceTier.sessionId === foreground?.sessionId &&
      foregroundServiceTier === pendingServiceTier.tier
    ) {
      setPendingServiceTier(null);
    }
  }, [pendingServiceTier, foreground?.sessionId, foregroundServiceTier]);

  useEffect(() => {
    if (!pendingApproval) {
      setLocalDismissedApprovalId(null);
      return;
    }
    if (
      localDismissedApprovalId !== null &&
      pendingApproval.id !== localDismissedApprovalId
    ) {
      setLocalDismissedApprovalId(null);
    }
  }, [pendingApproval, localDismissedApprovalId]);

  useEffect(() => {
    // Only clear the optimistic dismiss when a genuinely different question
    // arrives. Resetting on a transient null (the two question sources clear at
    // different times) would re-show the card the user just answered.
    if (
      localDismissedQuestionId !== null &&
      pendingQuestion &&
      pendingQuestion.id !== localDismissedQuestionId
    ) {
      setLocalDismissedQuestionId(null);
    }
  }, [pendingQuestion, localDismissedQuestionId]);

  useEffect(() => {
    const originalTitle = document.title;
    if (!awaitingUserInput) {
      return;
    }

    let showAttentionTitle = true;
    const renderTitle = () => {
      document.title = showAttentionTitle ? TAB_FLASH_TITLE : originalTitle;
      showAttentionTitle = !showAttentionTitle;
    };

    renderTitle();
    const timer = window.setInterval(renderTitle, TAB_FLASH_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      document.title = originalTitle;
    };
  }, [awaitingUserInput]);

  useEffect(() => {
    const cachedTheme = readCachedTheme();
    const theme = cachedTheme ?? initialTheme;
    if (!theme) return;
    appliedThemeKeysRef.current = applyRuntimeTheme(
      theme,
      appliedThemeKeysRef.current,
    );
  }, [initialTheme]);

  useEffect(() => {
    const theme = snapshot?.theme;
    if (!theme) return;

    appliedThemeKeysRef.current = applyRuntimeTheme(
      theme,
      appliedThemeKeysRef.current,
    );
    writeCachedTheme(theme);
  }, [snapshot?.theme]);

  function formatTimestamp(value: number | undefined): string {
    if (value === undefined) return "—";
    try {
      return new Date(value).toLocaleString();
    } catch {
      return "—";
    }
  }

  function deriveSelectedInstanceStatus(): BrowserGatewayInstanceStatusSummary {
    if (foreground?.status === "error") {
      return {
        kind: "error",
        label: "Error",
        detail: foreground.statusOverride ?? foreground.status,
        sessionTitle: foreground.title,
      };
    }

    if (
      pendingApproval ||
      pendingQuestion ||
      pendingFormElicitation ||
      pendingUrlElicitation
    ) {
      return {
        kind: "awaiting_approval",
        label: pendingFormElicitation
          ? "MCP Form"
          : pendingUrlElicitation
            ? "MCP URL"
            : pendingQuestion
              ? "Question"
              : "Approval",
        detail: foreground?.statusOverride ?? "Awaiting response",
        sessionTitle: foreground?.title,
      };
    }

    if (
      foreground?.streaming ||
      foreground?.status === "streaming" ||
      foreground?.status === "tool_executing" ||
      foreground?.status === "awaiting_approval"
    ) {
      return {
        kind: "working",
        label:
          foreground.status === "tool_executing"
            ? "Tool running"
            : foreground.status === "awaiting_approval"
              ? "Waiting"
              : "Working",
        detail:
          foreground.statusOverride ??
          (foreground.status === "awaiting_approval"
            ? "Awaiting interaction details"
            : foreground.status),
        sessionTitle: foreground.title,
      };
    }

    return {
      kind: "idle",
      label: "Idle",
      detail: foreground?.statusOverride ?? foreground?.status,
      sessionTitle: foreground?.title,
    };
  }

  function getInstanceStatus(
    instance: (typeof instanceOptions)[number],
  ): BrowserGatewayInstanceStatusSummary {
    if (instance.disconnectedAt !== undefined) {
      return {
        kind: "disconnected",
        label: "Disconnected",
        detail: "Waiting for this VS Code window to reconnect",
        sessionTitle: instance.status?.sessionTitle,
      };
    }
    if (instance.instanceId === selectedInstanceId) {
      return deriveSelectedInstanceStatus();
    }
    return instance.status ?? { kind: "idle", label: "Idle" };
  }

  function getLogicalTabStatus(
    status: BrowserGatewayChatTabStatus,
  ): BrowserGatewayInstanceStatusSummary {
    switch (status) {
      case "streaming":
        return { kind: "working", label: "Working" };
      case "queued_for_provider":
        return { kind: "working", label: "Provider queue" };
      case "queued_for_workspace_write":
        return { kind: "working", label: "Write queue" };
      case "needs_input":
        return { kind: "awaiting_approval", label: "Input" };
      case "failed":
        return { kind: "error", label: "Failed" };
      case "completed":
        return { kind: "idle", label: "Completed" };
      case "idle":
        return { kind: "idle", label: "Idle" };
    }
  }

  function getInstanceStatusIcon(
    kind: BrowserGatewayInstanceStatusSummary["kind"],
  ): string {
    switch (kind) {
      case "working":
        return "sync";
      case "awaiting_approval":
        return "bell-dot";
      case "error":
        return "error";
      case "disconnected":
        return "debug-disconnect";
      case "idle":
        return "circle-filled";
    }
  }

  /**
   * Selection only ever changes automatically when the current selection is
   * missing from the instance list (initial load or a closed window) — never
   * to chase whichever instance is busy; the tab status styling signals that.
   */
  function selectPreferredInstanceId(
    instances: BrowserGatewayInstanceOption[],
    currentServerInstanceId: string,
  ): string {
    const currentSelectedTabId = selectedTabIdRef.current;
    if (
      !workspaceOnly &&
      currentSelectedTabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
    ) {
      return BROWSER_GATEWAY_ASK_AGENT_TAB_ID;
    }
    const liveInstances = instances.filter(
      (instance) => instance.disconnectedAt === undefined,
    );
    // The helper may start before any VS Code window has registered. Keep the
    // saved identity so the next instance list can match it or its replacement.
    if (browserWorkspace && liveInstances.length === 0) {
      return currentSelectedTabId;
    }
    const liveCurrentServerInstance = liveInstances.find(
      (instance) => instance.instanceId === currentServerInstanceId,
    );
    if (currentSelectedTabId.trim()) {
      const currentSelectedInstance = instances.find(
        (instance) => instance.instanceId === currentSelectedTabId,
      );
      if (
        currentSelectedInstance &&
        liveInstances.some(
          (instance) =>
            instance.instanceId === currentSelectedInstance.instanceId,
        )
      ) {
        return currentSelectedTabId;
      }
      const storedSelection = storedSelectionRef.current;
      const selectedWorkspacePath =
        currentSelectedInstance?.workspacePath.trim() ||
        (storedSelection?.kind === "workspace" &&
        storedSelection.instanceId === currentSelectedTabId
          ? storedSelection.workspacePath?.trim()
          : undefined);
      const liveReplacement = selectedWorkspacePath
        ? liveInstances.find(
            (instance) =>
              instance.workspacePath.trim() === selectedWorkspacePath,
          )
        : undefined;
      if (liveReplacement) {
        return liveReplacement.instanceId;
      }
      if (currentSelectedInstance) {
        if (liveCurrentServerInstance) {
          return liveCurrentServerInstance.instanceId;
        }
        return currentSelectedTabId;
      }
      if (liveCurrentServerInstance) {
        return liveCurrentServerInstance.instanceId;
      }
    }

    return (
      liveCurrentServerInstance?.instanceId ||
      liveInstances[0]?.instanceId ||
      instances[0]?.instanceId ||
      (workspaceOnly ? "" : BROWSER_GATEWAY_ASK_AGENT_TAB_ID)
    );
  }

  /**
   * Manual recovery for the selected VS Code window: discard cached relay
   * state and ask VS Code for a fresh checkpoint, re-fetch the selected tab's
   * detail when VS Code has a different tab focused, and refresh the window
   * list and any missing tab list.
   */
  function resyncVsCodeView(): void {
    const instanceId = selectedTabIdRef.current;
    if (!instanceId || isAskAgentSelected) return;
    const previousStatus = status;
    const resyncStatus = "Resyncing with VS Code…";
    setStatus(resyncStatus);
    // The relay reports status only on connection changes, so restore the
    // previous label if nothing else replaced the transient one.
    window.setTimeout(
      () =>
        setStatus((current) =>
          current === resyncStatus ? previousStatus : current,
        ),
      1_500,
    );
    resyncRelay();
    const selection = selectedLogicalTabRef.current;
    if (selection && selection.instanceId === instanceId) {
      refreshDetachedSelection(selection);
    }
    void fetchInstances();
    void hydrateInstanceWorkspace(instanceId, { force: true });
  }

  async function hydrateInstanceWorkspace(
    instanceId: string,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const cachedAtStart = snapshotCacheRef.current.get(instanceId);
    // The selected window normally gets its tabs from its live connection.
    // In relay mode that connection can fail to deliver a checkpoint (owner not
    // yet registered after a helper restart or window reload, heartbeat lapse),
    // which left the workspace listed with no tabs. Fill the gap from a
    // one-off snapshot until the relay catches up.
    const hydrateSelected =
      selectedTabIdRef.current === instanceId &&
      relayClientEnabled &&
      !cachedAtStart?.snapshot.session.chatWorkspace;
    if (
      workspaceHydrationInFlightRef.current.has(instanceId) ||
      (selectedTabIdRef.current === instanceId && !hydrateSelected)
    ) {
      return;
    }
    if (!options.force) {
      if (cachedAtStart?.snapshot.session.chatWorkspace) {
        return;
      }
      const lastAttemptAt =
        workspaceHydrationAttemptedAtRef.current.get(instanceId) ?? 0;
      if (Date.now() - lastAttemptAt < 30_000) {
        return;
      }
    }
    workspaceHydrationAttemptedAtRef.current.set(instanceId, Date.now());
    workspaceHydrationInFlightRef.current.add(instanceId);
    try {
      const response = await fetch(
        buildApiPathForInstance("/api/ui-state", instanceId),
        {
          credentials: "same-origin",
          headers: { Authorization: `Bearer ${authToken}` },
        },
      );
      if (!response.ok) {
        console.warn(
          `[browser-gateway] workspace hydration for ${instanceId} failed: HTTP ${response.status}`,
        );
        return;
      }
      const data = await readGatewaySnapshotResponse(response);
      if (
        (selectedTabIdRef.current === instanceId && !hydrateSelected) ||
        snapshotCacheRef.current.get(instanceId) !== cachedAtStart
      ) {
        return;
      }
      snapshotCacheRef.current.set(instanceId, {
        generation:
          cachedAtStart?.generation ?? selectedTabGenerationRef.current,
        snapshot: data.snapshot,
        updatedAt: Date.now(),
      });
      setOwnerSnapshotRevision((revision) => revision + 1);
    } catch (error) {
      // Best-effort tab-strip hydration; the next instance poll retries.
      console.warn(
        `[browser-gateway] workspace hydration for ${instanceId} failed: ${String(error)}`,
      );
    } finally {
      workspaceHydrationInFlightRef.current.delete(instanceId);
    }
  }

  async function fetchInstances(
    options: { commitSelection?: boolean } = {},
  ): Promise<string | null> {
    try {
      const response = await fetch(buildApiPath("/api/instances"), {
        credentials: "same-origin",
      });
      if (response.status === 401) {
        if (!authRecoveryPendingRef.current) {
          authRecoveryPendingRef.current = true;
          setStatus("Authentication expired — reloading…");
          reloadPage();
        }
        return null;
      }
      if (!response.ok) {
        setStatus(`Instance list failed: ${response.status}`);
        return null;
      }
      const data = (await response.json()) as {
        currentInstanceId: string;
        dataPlaneMode?: BrowserGatewayDataPlaneMode;
        instances: Array<{
          instanceId: string;
          workspaceName: string;
          workspacePath: string;
          url: string;
          status?: BrowserGatewayInstanceStatusSummary;
          chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
        }>;
      };
      if (data.currentInstanceId) {
        setAssociatedInstanceId(data.currentInstanceId);
      }
      if (data.dataPlaneMode !== undefined) {
        setDataPlaneMode(
          normalizeBrowserGatewayDataPlaneMode(data.dataPlaneMode, "off"),
        );
      }
      const now = Date.now();
      const liveInstanceIds = new Set(
        data.instances.map((instance) => instance.instanceId),
      );
      const liveInstances: BrowserGatewayInstanceOption[] = data.instances.map(
        (instance) => ({
          ...instance,
          lastSeenAt: now,
          disconnectedAt: undefined,
        }),
      );
      const liveWorkspacePaths = new Set(
        liveInstances
          .map((instance) => instance.workspacePath.trim())
          .filter(Boolean),
      );
      const retainedDisconnectedInstances = instanceOptionsRef.current
        .filter(
          (instance) =>
            !liveInstanceIds.has(instance.instanceId) &&
            (!instance.workspacePath.trim() ||
              !liveWorkspacePaths.has(instance.workspacePath.trim())),
        )
        .map((instance) => ({
          ...instance,
          status: instance.status ?? { kind: "idle", label: "Idle" },
          disconnectedAt: instance.disconnectedAt ?? now,
        }))
        .filter(
          (instance) =>
            now - (instance.disconnectedAt ?? now) <
            DISCONNECTED_INSTANCE_RETENTION_MS,
        );
      // Keep tab order stable regardless of registry write order.
      const instances = [
        ...liveInstances,
        ...retainedDisconnectedInstances,
      ].sort(
        (a, b) =>
          a.workspaceName.localeCompare(b.workspaceName) ||
          a.instanceId.localeCompare(b.instanceId),
      );
      const nextSelectedTabId = routeByInstance
        ? selectPreferredInstanceId(instances, data.currentInstanceId)
        : BROWSER_GATEWAY_ASK_AGENT_TAB_ID;
      // Make fresh instance metadata available before reconciling selection so a
      // replacement activation can persist its stable workspace identity.
      const previousInstances = instanceOptionsRef.current;
      instanceOptionsRef.current = instances;
      if (
        options.commitSelection !== false &&
        nextSelectedTabId !== selectedTabIdRef.current
      ) {
        const storedSelection = storedSelectionRef.current;
        if (
          storedSelection?.kind === "workspace" &&
          storedSelection.logical &&
          storedSelection.workspacePath &&
          instances.some(
            (instance) =>
              instance.instanceId === nextSelectedTabId &&
              instance.workspacePath.trim() === storedSelection.workspacePath,
          )
        ) {
          const reboundLogicalSelection = {
            ...storedSelection.logical,
            instanceId: nextSelectedTabId,
          };
          logicalSelectionByInstanceRef.current.delete(
            storedSelection.instanceId,
          );
          logicalSelectionByInstanceRef.current.set(
            nextSelectedTabId,
            reboundLogicalSelection,
          );
        }
        selectTab(nextSelectedTabId);
      }
      // The 5s refresh usually returns an identical list; skip the app-wide
      // re-render then. `lastSeenAt` changes every poll but nothing renders it.
      if (
        serializeInstancesIgnoringLastSeen(previousInstances) !==
        serializeInstancesIgnoringLastSeen(instances)
      ) {
        setInstanceOptions(instances);
      }
      for (const trackedId of workspaceHydrationAttemptedAtRef.current.keys()) {
        if (!liveInstanceIds.has(trackedId)) {
          workspaceHydrationAttemptedAtRef.current.delete(trackedId);
        }
      }
      if (!consumerShell) {
        for (const instance of liveInstances) {
          if (instance.chatWorkspace === undefined) {
            void hydrateInstanceWorkspace(instance.instanceId);
          }
        }
      }
      return nextSelectedTabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
        ? null
        : nextSelectedTabId;
    } catch (err) {
      setStatus(`Instance list error: ${String(err)}`);
      return null;
    }
  }

  async function postBrowserToast(
    message: string,
    level: "info" | "warning" | "error" = "info",
  ): Promise<void> {
    const prefix =
      level === "error" ? "Error" : level === "warning" ? "Warning" : "Info";
    setSendStatus(`${prefix}: ${message}`);
  }

  async function fetchSlashCommands(
    instanceId = selectedInstanceId,
    askAgentSelected = isAskAgentSelected,
    tabId = askAgentSelected ? BROWSER_GATEWAY_ASK_AGENT_TAB_ID : instanceId,
    generation = selectedTabGenerationRef.current,
    projectId = selectedProjectId,
  ): Promise<void> {
    if (!askAgentSelected && !projectId) return;
    try {
      const response = await fetch(
        askAgentSelected
          ? "/api/ask-agent/slash-commands"
          : buildApiPathForInstance(
              `/api/slash-commands${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
              instanceId,
            ),
        {
          credentials: "same-origin",
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        },
      );
      if (!response.ok) {
        return;
      }
      const body = (await response.json()) as { commands?: SlashCommandInfo[] };
      if (
        Array.isArray(body.commands) &&
        selectedTabIdRef.current === tabId &&
        selectedTabGenerationRef.current === generation &&
        (askAgentSelected || selectedProjectIdRef.current === projectId)
      ) {
        setSlashCommands(body.commands);
      }
    } catch {
      // best effort only
    }
  }

  async function fetchModes(
    instanceId = selectedInstanceId,
    tabId = isAskAgentSelected ? BROWSER_GATEWAY_ASK_AGENT_TAB_ID : instanceId,
    generation = selectedTabGenerationRef.current,
    projectId = selectedProjectId,
  ): Promise<void> {
    if (instanceId && !projectId) return;
    try {
      const response = await fetch(
        buildApiPathForInstance(
          `/api/modes${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
          instanceId,
        ),
        {
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        },
      );
      if (!response.ok) {
        if (
          selectedTabIdRef.current === tabId &&
          selectedTabGenerationRef.current === generation &&
          selectedProjectIdRef.current === projectId
        ) {
          setModeStatus(`Mode list unavailable (${response.status})`);
        }
        return;
      }
      const body = (await response.json()) as { modes?: ModeInfo[] };
      if (
        selectedTabIdRef.current !== tabId ||
        selectedTabGenerationRef.current !== generation ||
        selectedProjectIdRef.current !== projectId
      ) {
        return;
      }
      setModeStatus((current) =>
        current.startsWith("Mode list unavailable") ? "" : current,
      );
      if (Array.isArray(body.modes) && body.modes.length > 0) {
        setModes(body.modes);
      }
    } catch {
      if (
        selectedTabIdRef.current === tabId &&
        selectedTabGenerationRef.current === generation &&
        selectedProjectIdRef.current === projectId
      ) {
        setModeStatus("Mode list unavailable");
      }
    }
  }

  async function fetchModels(
    instanceId = selectedInstanceId,
    askAgentSelected = isAskAgentSelected,
    tabId = askAgentSelected ? BROWSER_GATEWAY_ASK_AGENT_TAB_ID : instanceId,
    generation = selectedTabGenerationRef.current,
  ): Promise<void> {
    try {
      const response = await fetch(
        askAgentSelected
          ? `/api/ask-agent/models${askAgentAssociatedInstanceId ? `?instanceId=${encodeURIComponent(askAgentAssociatedInstanceId)}` : ""}`
          : buildApiPathForInstance("/api/models", instanceId),
        {
          credentials: "same-origin",
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        },
      );
      if (!response.ok) {
        if (
          selectedTabIdRef.current === tabId &&
          selectedTabGenerationRef.current === generation
        ) {
          setModeStatus(`Model list unavailable (${response.status})`);
        }
        return;
      }
      const body = (await response.json()) as {
        models?: WebviewModelInfo[];
        publishedByOwnerId?: string;
        publishedAt?: number;
        source?: "cached" | "fallback";
      };
      if (
        selectedTabIdRef.current !== tabId ||
        selectedTabGenerationRef.current !== generation
      ) {
        return;
      }
      setModeStatus((current) =>
        current.startsWith("Model list unavailable") ? "" : current,
      );
      if (!askAgentSelected) {
        setAskAgentCapabilities([]);
        setAskAgentModelCatalog(null);
      }
      if (Array.isArray(body.models) && body.models.length > 0) {
        setModels(body.models);
        if (askAgentSelected) {
          const source =
            body.source === "cached" || body.source === "fallback"
              ? body.source
              : "unknown";
          setAskAgentModelCatalog({
            source,
            publishedByOwnerId: body.publishedByOwnerId,
            publishedAt: body.publishedAt,
            modelCount: body.models.length,
          });
        }
      }
    } catch {
      if (
        selectedTabIdRef.current === tabId &&
        selectedTabGenerationRef.current === generation
      ) {
        setModeStatus("Model list unavailable");
      }
    }
  }

  async function fetchSessions(
    instanceId = selectedInstanceId,
    askAgentSelected = isAskAgentSelected,
    tabId = askAgentSelected ? BROWSER_GATEWAY_ASK_AGENT_TAB_ID : instanceId,
    generation = selectedTabGenerationRef.current,
  ): Promise<void> {
    try {
      const response = await fetch(
        askAgentSelected
          ? "/api/ask-agent/sessions"
          : buildApiPathForInstance("/api/sessions", instanceId),
        {
          credentials: "same-origin",
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        },
      );
      if (!response.ok) {
        return;
      }
      const body = (await response.json()) as { sessions?: SessionSummary[] };
      if (
        Array.isArray(body.sessions) &&
        selectedTabIdRef.current === tabId &&
        selectedTabGenerationRef.current === generation
      ) {
        setSessionHistory(body.sessions);
      }
    } catch {
      // best effort only
    }
  }

  async function fetchAskAgentMemory(): Promise<void> {
    if (!isAskAgentSelected) return;
    setAskAgentMemoryPending(true);
    setAskAgentMemoryError(null);
    try {
      const response = await fetch("/api/ask-agent/memory", {
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        memory?: AskAgentDerivedMemoryStatus;
      };
      if (!response.ok || !body.ok || !body.memory) {
        setAskAgentMemoryError(
          `Memory status unavailable (${body.error ?? response.status}).`,
        );
        return;
      }
      setAskAgentMemory(body.memory);
      setAskAgentMemoryClearConfirmation("idle");
    } catch (err) {
      setAskAgentMemoryError(`Memory status error: ${String(err)}`);
    } finally {
      setAskAgentMemoryPending(false);
    }
  }

  async function fetchAskAgentAutonomousMemory(): Promise<void> {
    if (!isAskAgentSelected) return;
    setAskAgentAutonomousMemoryPending(true);
    setAskAgentAutonomousMemoryError(null);
    try {
      const headers = { Authorization: `Bearer ${authToken}` };
      const [healthResponse, activityResponse] = await Promise.all([
        fetch("/api/ask-agent/autonomous-memory/health", {
          credentials: "same-origin",
          headers,
        }),
        fetch("/api/ask-agent/autonomous-memory/activity", {
          credentials: "same-origin",
          headers,
        }),
      ]);
      const healthBody = (await healthResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        health?: AskAgentAutonomousMemoryHealth;
      };
      const activityBody = (await activityResponse
        .json()
        .catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        events?: AskAgentAutonomousMemoryEvent[];
        health?: AskAgentAutonomousMemoryHealth;
      };
      if (!healthResponse.ok || !healthBody.ok || !healthBody.health) {
        throw new Error(healthBody.error ?? String(healthResponse.status));
      }
      if (!activityResponse.ok || !activityBody.ok || !activityBody.events) {
        throw new Error(activityBody.error ?? String(activityResponse.status));
      }
      setAskAgentAutonomousMemoryHealth(
        activityBody.health ?? healthBody.health,
      );
      setAskAgentAutonomousMemoryEvents(activityBody.events);
    } catch (err) {
      setAskAgentAutonomousMemoryError(
        `Autonomous memory status error: ${String(err)}`,
      );
    } finally {
      setAskAgentAutonomousMemoryPending(false);
    }
  }

  async function fetchMemoryPanel(
    request: MemoryInspectionQueryRequest = memoryPanelQueryRef.current,
    selectedId?: string,
  ): Promise<void> {
    if (!isAskAgentSelected) return;
    const generation = ++memoryPanelRequestGenerationRef.current;
    memoryPanelQueryRef.current = request;
    setMemoryPanelPending(true);
    setMemoryPanelError(null);
    try {
      const { scope: _scope, projectId: _projectId, ...query } = request;
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      };
      const [queryResponse, activityResponse, detailResponse] =
        await Promise.all([
          fetch("/api/ask-agent/autonomous-memory/query", {
            method: "POST",
            credentials: "same-origin",
            headers,
            body: JSON.stringify(query),
          }),
          fetch("/api/ask-agent/autonomous-memory/activity", {
            credentials: "same-origin",
            headers: { Authorization: `Bearer ${authToken}` },
          }),
          selectedId
            ? fetch("/api/ask-agent/autonomous-memory/detail", {
                method: "POST",
                credentials: "same-origin",
                headers,
                body: JSON.stringify({ recordId: selectedId }),
              })
            : Promise.resolve(undefined),
        ]);
      const queryBody = (await queryResponse.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        result?: MemoryPanelSnapshot extends {
          records: infer R;
          total: infer T;
        }
          ? { records: R; total: T }
          : never;
        health?: MemoryPanelSnapshot["health"];
      };
      const activityBody = (await activityResponse
        .json()
        .catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        events?: MemoryPanelSnapshot["events"];
      };
      const detailBody = detailResponse
        ? ((await detailResponse.json().catch(() => ({}))) as {
            ok?: boolean;
            error?: string;
            detail?: MemoryPanelSnapshot["selected"];
          })
        : undefined;
      if (
        !queryResponse.ok ||
        !queryBody.ok ||
        !queryBody.result ||
        !queryBody.health ||
        !activityResponse.ok ||
        !activityBody.ok ||
        !activityBody.events ||
        (detailResponse && (!detailResponse.ok || !detailBody?.ok))
      ) {
        throw new Error(
          queryBody.error ??
            activityBody.error ??
            detailBody?.error ??
            "memory_unavailable",
        );
      }
      if (generation !== memoryPanelRequestGenerationRef.current) return;
      setMemoryPanelSnapshot({
        records: queryBody.result.records,
        total: queryBody.result.total,
        events: activityBody.events,
        selected: detailBody?.detail,
        health: queryBody.health,
      });
    } catch {
      if (generation === memoryPanelRequestGenerationRef.current) {
        setMemoryPanelError("Autonomous memory is unavailable.");
      }
    } finally {
      if (generation === memoryPanelRequestGenerationRef.current) {
        setMemoryPanelPending(false);
      }
    }
  }

  async function selectMemoryPanelRecord(recordId: string): Promise<void> {
    const generation = ++memoryPanelRequestGenerationRef.current;
    setMemoryPanelPending(true);
    setMemoryPanelError(null);
    try {
      const response = await fetch("/api/ask-agent/autonomous-memory/detail", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ recordId }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        detail?: MemoryPanelSnapshot["selected"];
      };
      if (!response.ok || !body.ok) {
        throw new Error(body.error ?? "memory_detail_unavailable");
      }
      if (generation !== memoryPanelRequestGenerationRef.current) return;
      setMemoryPanelSnapshot((current) =>
        current ? { ...current, selected: body.detail } : current,
      );
    } catch {
      if (generation === memoryPanelRequestGenerationRef.current) {
        setMemoryPanelError("The selected memory record is unavailable.");
      }
    } finally {
      if (generation === memoryPanelRequestGenerationRef.current) {
        setMemoryPanelPending(false);
      }
    }
  }

  async function mutateMemoryPanel(
    path: "manage" | "clear" | "import",
    body: object,
    selectedId?: string,
  ): Promise<void> {
    const generation = ++memoryPanelRequestGenerationRef.current;
    setMemoryPanelPending(true);
    setMemoryPanelError(null);
    try {
      const response = await fetch(`/api/ask-agent/autonomous-memory/${path}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(body),
      });
      const result = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        result?: ManageMemoryResult;
      };
      if (!response.ok || !result.ok || (path === "manage" && !result.result)) {
        throw new Error(
          "Autonomous memory update failed. Refresh before retrying.",
        );
      }
      if (path === "manage" && result.result) {
        const message = memoryMutationError(result.result.disposition);
        if (message) throw new Error(message);
      }
      if (generation !== memoryPanelRequestGenerationRef.current) return;
      await fetchMemoryPanel(
        memoryPanelQueryRef.current,
        path === "manage"
          ? (result.result?.record?.id ?? selectedId)
          : selectedId,
      );
      await fetchAskAgentAutonomousMemory();
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : "Autonomous memory update failed.";
      if (generation === memoryPanelRequestGenerationRef.current) {
        setMemoryPanelError(message);
        setMemoryPanelPending(false);
      }
      if (path === "manage") throw new Error(message);
    }
  }

  async function exportMemoryPanel(): Promise<void> {
    setMemoryPanelPending(true);
    setMemoryPanelError(null);
    try {
      const response = await fetch("/api/ask-agent/autonomous-memory/export", {
        method: "POST",
        credentials: "same-origin",
        headers: { Authorization: `Bearer ${authToken}` },
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        archive?: MemoryArchiveV1;
      };
      if (!response.ok || !body.ok || !body.archive) {
        throw new Error(body.error ?? "memory_export_failed");
      }
      downloadTextFile(
        `agentlink-memory-global-${new Date().toISOString().slice(0, 10)}.json`,
        `${JSON.stringify(body.archive, null, 2)}\n`,
        "application/json;charset=utf-8",
      );
    } catch {
      setMemoryPanelError("Could not export autonomous memory.");
    } finally {
      setMemoryPanelPending(false);
    }
  }

  async function undoAskAgentAutonomousMemory(
    event: AskAgentAutonomousMemoryEvent,
  ): Promise<void> {
    setAskAgentAutonomousMemoryUndoId(event.id);
    setAskAgentAutonomousMemoryError(null);
    try {
      const response = await fetch("/api/ask-agent/autonomous-memory/manage", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          operation: "undo",
          source_evidence: "Browser user selected undo from memory activity.",
          undo_audit_event_id: event.id,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        result?: { disposition?: AskAgentAutonomousMemoryDisposition };
      };
      if (!response.ok || !body.ok || !body.result?.disposition) {
        throw new Error(body.error ?? String(response.status));
      }
      if (body.result.disposition !== "undone") {
        setAskAgentAutonomousMemoryError(
          `Autonomous memory was not changed (${body.result.disposition}).`,
        );
      } else {
        setSendStatus("Autonomous memory change undone with audit history.");
      }
      await fetchAskAgentAutonomousMemory();
    } catch {
      setAskAgentAutonomousMemoryError("Autonomous memory undo failed.");
    } finally {
      setAskAgentAutonomousMemoryUndoId(null);
    }
  }

  async function rememberAskAgentMemoryCandidate(
    nudge: AskAgentMemoryCandidateNudge,
  ): Promise<void> {
    setSendStatus("Remembering…");
    try {
      const response = await fetch("/api/ask-agent/autonomous-memory/manage", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          nudgeId: nudge.id,
          operation: "remember",
          source_evidence: nudge.rationale,
          kind: nudge.kind === "workflow" ? "workflow_hint" : nudge.kind,
          statement: nudge.content,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        result?: { disposition?: AskAgentAutonomousMemoryDisposition };
        snapshot?: GatewaySnapshot;
      };
      if (
        !response.ok ||
        !body.ok ||
        !body.snapshot ||
        !body.result?.disposition
      ) {
        setSendStatus(`Memory failed: ${body.error ?? response.status}`);
        return;
      }
      setSnapshot(body.snapshot);
      const changed = autonomousMemoryChanged(body.result.disposition);
      setSendStatus(
        changed
          ? "Remembered with audit history."
          : `Memory not changed (${body.result.disposition}).`,
      );
      logAskAgentBrowserEvent("memory.nudge.remember", {
        ok: changed,
        kind: nudge.kind,
        disposition: body.result.disposition,
      });
    } catch (err) {
      setSendStatus(`Memory error: ${String(err)}`);
      logAskAgentBrowserEvent("memory.nudge.remember", {
        ok: false,
        error: String(err),
      });
    }
  }

  async function dismissAskAgentMemoryCandidate(
    nudge: AskAgentMemoryCandidateNudge,
  ): Promise<void> {
    try {
      const response = await fetch("/api/ask-agent/memory/nudge/dismiss", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ id: nudge.id }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        setSendStatus(`Dismiss failed: ${body.error ?? response.status}`);
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
      logAskAgentBrowserEvent("memory.nudge.dismiss", {
        ok: true,
        kind: nudge.kind,
      });
    } catch (err) {
      setSendStatus(`Dismiss error: ${String(err)}`);
      logAskAgentBrowserEvent("memory.nudge.dismiss", {
        ok: false,
        error: String(err),
      });
    }
  }

  async function clearAskAgentMemory(): Promise<void> {
    setAskAgentMemoryPending(true);
    setAskAgentMemoryError(null);
    try {
      const response = await fetch("/api/ask-agent/memory/clear", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ confirm: true }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        memory?: AskAgentDerivedMemoryStatus;
      };
      if (!response.ok || !body.ok || !body.memory) {
        setAskAgentMemoryError(
          `Clear memory failed: ${body.error ?? response.status}`,
        );
        return;
      }
      setAskAgentMemory(body.memory);
      setAskAgentMemoryClearConfirmation("idle");
      setSendStatus("Cleared derived Ask Agent memory summaries.");
      logAskAgentBrowserEvent("memory.clear", {
        ok: true,
      });
    } catch (err) {
      setAskAgentMemoryError(`Clear memory error: ${String(err)}`);
      logAskAgentBrowserEvent("memory.clear", {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentMemoryPending(false);
    }
  }

  async function addAskAgentReadGrant(): Promise<void> {
    const requestedPath = askAgentReadGrantPath.trim();
    if (!requestedPath) {
      setSendStatus(
        "Enter a local file or directory path before granting read access.",
      );
      return;
    }
    const access = askAgentGrantCommands ? "commands" : "read";
    setAskAgentReadGrantPending(true);
    setAskAgentReadGrantResult(null);
    setSendStatus(
      access === "commands"
        ? "Granting read and command access…"
        : "Granting read-only access…",
    );
    try {
      const response = await fetch("/api/ask-agent/read-grants", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ path: requestedPath, confirm: true, access }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        const failure = `Grant failed: ${body.message ?? body.error ?? response.status}`;
        setSendStatus(failure);
        setAskAgentReadGrantResult({ ok: false, text: failure });
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
      setAskAgentReadGrantPath("");
      setAskAgentGrantCommands(false);
      const granted =
        access === "commands"
          ? "Ask Agent can now read this folder and ask to run commands and edit files in it."
          : "Read-only access granted for Ask Agent.";
      setSendStatus(granted);
      setAskAgentReadGrantResult({ ok: true, text: granted });
      logAskAgentBrowserEvent("read_grant.add", { ok: true });
    } catch (err) {
      setSendStatus(`Read grant error: ${String(err)}`);
      setAskAgentReadGrantResult({
        ok: false,
        text: `Grant failed: ${String(err)}`,
      });
      logAskAgentBrowserEvent("read_grant.add", {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentReadGrantPending(false);
    }
  }

  async function openAskAgentScratchFolder(): Promise<void> {
    try {
      const response = await fetch("/api/ask-agent/scratch-folder/open", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: "{}",
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (!response.ok || !body.ok) {
        setAskAgentReadGrantResult({
          ok: false,
          text: `Could not open the scratch folder: ${body.message ?? body.error ?? response.status}`,
        });
      }
    } catch (err) {
      setAskAgentReadGrantResult({
        ok: false,
        text: `Could not open the scratch folder: ${String(err)}`,
      });
    }
  }

  async function setAskAgentGrantEditsWithoutAsking(
    id: string,
    enabled: boolean,
  ): Promise<void> {
    setAskAgentReadGrantPending(true);
    try {
      const response = await fetch("/api/ask-agent/read-grants/edits", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ id, enabled }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        setAskAgentReadGrantResult({
          ok: false,
          text: `Could not change edit approval: ${body.error ?? response.status}`,
        });
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
    } catch (err) {
      setAskAgentReadGrantResult({
        ok: false,
        text: `Could not change edit approval: ${String(err)}`,
      });
    } finally {
      setAskAgentReadGrantPending(false);
    }
  }

  async function revokeAskAgentReadGrant(id: string): Promise<void> {
    setAskAgentReadGrantPending(true);
    try {
      const response = await fetch("/api/ask-agent/read-grants/revoke", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ id }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        setSendStatus(
          `Read grant revoke failed: ${body.error ?? response.status}`,
        );
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
      setSendStatus("Local access revoked.");
      logAskAgentBrowserEvent("read_grant.revoke", { ok: true });
    } catch (err) {
      setSendStatus(`Read grant revoke error: ${String(err)}`);
      logAskAgentBrowserEvent("read_grant.revoke", {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentReadGrantPending(false);
    }
  }

  /** Approve for Me toggle and saved-rule removal for granted-folder commands. */
  async function updateAskAgentCommandPolicy(
    action:
      | { kind: "approve-for-me"; enabled: boolean }
      | { kind: "remove-rule"; id: string },
  ): Promise<void> {
    setAskAgentReadGrantPending(true);
    try {
      const response = await fetch(
        action.kind === "approve-for-me"
          ? "/api/ask-agent/command-policy"
          : "/api/ask-agent/command-policy/rules/remove",
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify(
            action.kind === "approve-for-me"
              ? { approveForMe: action.enabled }
              : { id: action.id },
          ),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        setSendStatus(
          `Command settings change failed: ${body.message ?? body.error ?? response.status}`,
        );
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
      setSendStatus(
        action.kind === "remove-rule"
          ? "Command rule removed."
          : action.enabled
            ? "Approve for Me is on: sandboxed commands in granted folders run without asking."
            : "Approve for Me is off: commands in granted folders ask first.",
      );
      logAskAgentBrowserEvent(`command_policy.${action.kind}`, { ok: true });
    } catch (err) {
      setSendStatus(`Command settings change error: ${String(err)}`);
      logAskAgentBrowserEvent(`command_policy.${action.kind}`, {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentReadGrantPending(false);
    }
  }

  async function proposeAskAgentProjectHandoff(): Promise<void> {
    const targetId =
      askAgentHandoffTargetId || askAgentHandoffTargets[0]?.instanceId;
    const instruction = askAgentHandoffInstruction.trim();
    if (!targetId || !instruction) {
      setSendStatus(
        "Choose a VS Code project window and enter an instruction before creating a handoff preview.",
      );
      return;
    }
    setAskAgentHandoffPending(true);
    setSendStatus("Preparing project handoff preview…");
    try {
      const response = await fetch("/api/ask-agent/project-handoff/propose", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          targetInstanceId: targetId,
          mode: askAgentHandoffMode,
          instruction,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        setSendStatus(
          `Project handoff preview failed: ${body.error ?? response.status}`,
        );
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
      setShowAskAgentHandoff(false);
      setSendStatus("Review the project handoff before launching it.");
      logAskAgentBrowserEvent("project_handoff.propose", {
        ok: true,
        targetInstanceId: targetId,
        instructionChars: instruction.length,
      });
    } catch (err) {
      setSendStatus(`Project handoff preview error: ${String(err)}`);
      logAskAgentBrowserEvent("project_handoff.propose", {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentHandoffPending(false);
    }
  }

  async function cancelAskAgentProjectHandoff(id: string): Promise<void> {
    setAskAgentHandoffPending(true);
    try {
      const response = await fetch("/api/ask-agent/project-handoff/cancel", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ id }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        setSendStatus(
          `Project handoff cancel failed: ${body.error ?? response.status}`,
        );
        return;
      }
      commitAskAgentSnapshot(body.snapshot);
      setSendStatus("Project handoff cancelled.");
      logAskAgentBrowserEvent("project_handoff.cancel", { ok: true });
    } catch (err) {
      setSendStatus(`Project handoff cancel error: ${String(err)}`);
      logAskAgentBrowserEvent("project_handoff.cancel", {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentHandoffPending(false);
    }
  }

  async function approveAskAgentProjectHandoff(id: string): Promise<void> {
    setAskAgentHandoffPending(true);
    setSendStatus("Launching approved project handoff…");
    try {
      const response = await fetch("/api/ask-agent/project-handoff/approve", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ id }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        snapshot?: GatewaySnapshot;
      };
      if (body.snapshot) {
        commitAskAgentSnapshot(body.snapshot);
      }
      if (!response.ok || !body.ok) {
        setSendStatus(
          `Project handoff failed: ${body.message ?? body.error ?? response.status}`,
        );
        return;
      }
      setAskAgentHandoffInstruction("");
      setSendStatus("Project handoff launched in the selected VS Code window.");
      logAskAgentBrowserEvent("project_handoff.approve", { ok: true });
    } catch (err) {
      setSendStatus(`Project handoff launch error: ${String(err)}`);
      logAskAgentBrowserEvent("project_handoff.approve", {
        ok: false,
        error: String(err),
      });
    } finally {
      setAskAgentHandoffPending(false);
    }
  }

  async function fetchDebugInfo(
    instanceId = selectedInstanceId,
  ): Promise<void> {
    try {
      await fetch(buildApiPath("/api/debug/refresh", instanceId), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
    } catch {
      // best effort only
    }
  }

  const autoContinueSessionId = isAskAgentSelected
    ? null
    : (foreground?.sessionId ?? null);
  const autoContinueProjectId = foreground?.project?.projectId;
  const hostAutoContinue = autoContinueSessionId
    ? autoContinueBySession.get(autoContinueSessionId)
    : undefined;
  const autoContinueEnabled = hostAutoContinue?.enabled ?? false;
  const autoContinueStatus = hostAutoContinue?.status ?? "";

  const requestAutoContinue = useCallback(
    async (
      sessionId: string,
      projectId: string | undefined,
      enabled?: boolean,
      signal?: AbortSignal,
    ): Promise<BrowserAutoContinueState | null> => {
      const response = await fetch(buildApiPath("/api/auto-continue"), {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ sessionId, projectId, enabled }),
        signal,
      });
      const body = (await response.json()) as {
        ok?: boolean;
        error?: string;
        autoContinue?: BrowserAutoContinueState;
      };
      if (!response.ok || !body.ok || !body.autoContinue) {
        throw new Error(body.error ?? String(response.status));
      }
      return body.autoContinue;
    },
    [authToken, buildApiPath],
  );

  const handleToggleAutoContinue = useCallback(
    (enabled: boolean): void => {
      const sessionId = autoContinueSessionId;
      if (!sessionId) return;
      const previous = autoContinueBySession.get(sessionId);
      // Show the change now; the host's answer replaces it.
      rememberAutoContinue(sessionId, {
        enabled,
        status: enabled ? "Auto Continue enabled." : "Auto Continue disabled.",
      });
      void requestAutoContinue(sessionId, autoContinueProjectId, enabled)
        .then((state) => {
          if (state) rememberAutoContinue(sessionId, state);
        })
        .catch((error: unknown) => {
          rememberAutoContinue(
            sessionId,
            previous ?? { enabled: false, status: "" },
          );
          setSendStatus(`Auto Continue failed: ${String(error)}`);
        });
    },
    [
      autoContinueBySession,
      autoContinueProjectId,
      autoContinueSessionId,
      rememberAutoContinue,
      requestAutoContinue,
    ],
  );

  async function ensureAskAgentForeground(): Promise<
    GatewaySnapshot["session"]["foreground"] | null
  > {
    if (foreground) return foreground;
    if (!isAskAgentSelected || relayClientEnabled) return null;

    try {
      logAskAgentBrowserEvent("send.ensure_session.start", {
        snapshotPresent: snapshot !== null,
      });
      const response = await fetch("/api/ask-agent/session", {
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      });
      if (!response.ok) {
        logAskAgentBrowserEvent("send.ensure_session.response", {
          ok: false,
          status: response.status,
        });
        setSendStatus(`Ask Agent session unavailable (${response.status}).`);
        return null;
      }
      const nextSnapshot = await readGatewaySnapshotResponse(response);
      commitAskAgentSnapshot(nextSnapshot.snapshot);
      if (nextSnapshot.askAgentCapabilities) {
        setAskAgentCapabilities(nextSnapshot.askAgentCapabilities);
      }
      logAskAgentBrowserEvent("send.ensure_session.response", {
        ok: true,
        status: response.status,
        hasForeground: Boolean(nextSnapshot.snapshot.session.foreground),
      });
      return nextSnapshot.snapshot.session.foreground;
    } catch (err) {
      logAskAgentBrowserEvent("send.ensure_session.error", {
        error: String(err),
      });
      setSendStatus(`Ask Agent session error: ${String(err)}`);
      return null;
    }
  }

  async function handleSend(
    text: string,
    attachments: string[],
    displayText?: string,
    slashCommandLabel?: string,
    media?: Array<{
      name: string;
      mimeType: string;
      base64: string;
      kind: "image" | "document";
    }>,
    skillSelection?: ExplicitSkillSelection,
    origin: "user" | "autoContinue" = "user",
    targetForeground?: GatewaySnapshot["session"]["foreground"],
    interject = false,
  ): Promise<boolean> {
    if (isAskAgentSelected) {
      const pendingModelSelection = pendingModelSelectionRef.current;
      if (pendingModelSelection) {
        setSendStatus("Waiting for model switch…");
        if (!(await pendingModelSelection)) {
          setSendStatus("Message not sent because the model switch failed.");
          return false;
        }
      }
    }
    const activeForeground =
      targetForeground ?? (await ensureAskAgentForeground());
    const askAgentSessionTarget =
      isAskAgentSelected && askAgentSessionTargetRef.current
        ? askAgentSessionTargetRef.current
        : null;
    const sendForeground =
      activeForeground &&
      askAgentSessionTarget &&
      activeForeground.sessionId !== askAgentSessionTarget
        ? { ...activeForeground, sessionId: askAgentSessionTarget }
        : activeForeground;
    if (!sendForeground) {
      logAskAgentBrowserEvent("send.ignored", {
        reason: "missing_foreground",
        askAgentSelected: isAskAgentSelected,
        snapshotPresent: snapshot !== null,
      });
      setSendStatus(
        isAskAgentSelected
          ? "Ask Agent session is still loading. Try again in a moment."
          : "No active session is loaded.",
      );
      return false;
    }
    const selectedSendTarget = isAskAgentSelected
      ? null
      : selectedLogicalTabRef.current;
    const detachedSendTarget =
      selectedSendTarget?.sessionId === sendForeground.sessionId
        ? selectedSendTarget
        : null;

    const askAgentSendKey = JSON.stringify([
      sendForeground.sessionId,
      text,
      attachments,
      displayText,
      slashCommandLabel,
      media,
      skillSelection,
      interject,
      origin,
    ]);
    let userMessageId = randomId();
    const removeOptimisticUserMessage = () => {
      setOptimisticUserMessages((current) =>
        current.filter(({ message }) => message.id !== userMessageId),
      );
    };
    const removeOptimisticQueuedMessage = () => {
      setOptimisticQueuedMessages((current) =>
        current.filter(({ message }) => message.id !== userMessageId),
      );
    };
    let fullText = text;
    if (attachments.length > 0) {
      const fileRefs = attachments.map((p) => `[Attached: ${p}]`).join("\n");
      fullText = `${fileRefs}\n\n${text}`;
    }

    const images =
      media
        ?.filter((m) => m.kind === "image")
        .map((m) => ({
          name: m.name,
          mimeType: m.mimeType,
          base64: m.base64,
        })) ?? [];
    const documents =
      media
        ?.filter((m) => m.kind === "document")
        .map((m) => ({
          name: m.name,
          mimeType: m.mimeType,
          base64: m.base64,
        })) ?? [];

    const trimmed = fullText.trim();
    if (
      !trimmed &&
      !skillSelection &&
      attachments.length === 0 &&
      images.length === 0 &&
      documents.length === 0
    ) {
      logAskAgentBrowserEvent("send.ignored", {
        reason: "empty_message",
        askAgentSelected: isAskAgentSelected,
        attachmentCount: attachments.length,
        imageCount: images.length,
        documentCount: documents.length,
      });
      return false;
    }

    let displayWithMedia = displayText ?? fullText;
    if (images.length > 0 || documents.length > 0) {
      const indicators: string[] = [];
      if (images.length > 0) {
        indicators.push(
          `${images.length} image${images.length > 1 ? "s" : ""}`,
        );
      }
      if (documents.length > 0) {
        indicators.push(
          `${documents.length} file${documents.length > 1 ? "s" : ""}`,
        );
      }
      displayWithMedia = `[${indicators.join(", ")} attached]\n${displayWithMedia}`;
    }

    try {
      if (isAskAgentSelected && slashCommandLabel?.startsWith("/remember")) {
        const rememberContent = trimmed.replace(/^\/remember\b/i, "").trim();
        if (!rememberContent) {
          setSendStatus("Add what to remember after /remember.");
          return false;
        }
        setSendStatus("Remembering…");
        const response = await fetch(
          "/api/ask-agent/autonomous-memory/manage",
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              operation: "remember",
              source_evidence: "User invoked /remember in Browser Ask Agent.",
              kind: "preference",
              statement: rememberContent,
            }),
          },
        );
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          result?: { disposition?: AskAgentAutonomousMemoryDisposition };
          snapshot?: GatewaySnapshot;
        };
        if (
          response.ok &&
          body.ok &&
          body.snapshot &&
          body.result?.disposition
        ) {
          commitAskAgentSnapshot(body.snapshot);
          const changed = autonomousMemoryChanged(body.result.disposition);
          setSendStatus(
            changed
              ? "Remembered with audit history."
              : `Memory not changed (${body.result.disposition}).`,
          );
          return changed;
        }
        setSendStatus(`Memory failed: ${body.error ?? response.status}`);
        return false;
      }

      const actionOrigin = { ...snapshotOriginRef.current };
      if (isAskAgentSelected) {
        userMessageId =
          askAgentSendTransportRef.current.reserveMessageId(askAgentSendKey);
      }
      const optimisticUserMessage: ChatMessage = {
        id: userMessageId,
        role: "user",
        content: displayWithMedia,
        timestamp: Date.now(),
        blocks: [{ type: "text", text: displayWithMedia }],
        isSlashCommand: Boolean(slashCommandLabel),
        slashCommandLabel,
        ...(isAskAgentSelected ? {} : { origin: "browser" as const }),
        ...(images.length > 0 || documents.length > 0
          ? {
              displayMedia: {
                images: images.map((image) => ({
                  name: image.name,
                  mimeType: image.mimeType,
                  src: `data:${image.mimeType};base64,${image.base64}`,
                })),
                documents: documents.map((document) => ({
                  name: document.name,
                  mimeType: document.mimeType,
                })),
              },
            }
          : {}),
      };
      const addOptimisticUserMessage = () => {
        setOptimisticUserMessages((current) => [
          ...current.filter(({ message }) => message.id !== userMessageId),
          {
            sessionId: sendForeground.sessionId,
            message: optimisticUserMessage,
            baselineUserMessageCount: sendForeground.projectedMessages.filter(
              (message) => message.role === "user",
            ).length,
          },
        ]);
      };
      const addOptimisticQueuedMessage = (interjectionReady: boolean) => {
        const queuedMessage: AppState["messageQueue"][number] = {
          id: userMessageId,
          text: displayWithMedia,
          ...(displayWithMedia !== fullText ? { fullText } : {}),
          ...(slashCommandLabel
            ? { isSlashCommand: true, slashCommandLabel }
            : {}),
          ...(skillSelection ? { skillSelection } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(images.length > 0 ? { images } : {}),
          ...(documents.length > 0 ? { documents } : {}),
          ...(optimisticUserMessage.displayMedia
            ? { displayMedia: optimisticUserMessage.displayMedia }
            : {}),
          source: "browser",
          ...(interjectionReady ? { interjectionReady: true } : {}),
        };
        setOptimisticQueuedMessages((current) => [
          ...current.filter(({ message }) => message.id !== userMessageId),
          {
            sessionId: sendForeground.sessionId,
            message: queuedMessage,
            baselineUserMessageIds: new Set(
              sendForeground.projectedMessages
                .filter((message) => message.role === "user")
                .map((message) => message.id),
            ),
          },
        ]);
      };
      // Interjections belong in the queue until the agent accepts them. Their
      // eventual transcript turn receives a different id, so an optimistic
      // transcript row cannot reconcile and would remain duplicated at the end.
      // An Ask Agent send during a running turn is queued by the helper too,
      // so show it in the queue straight away like VS Code. Drawing it in the
      // transcript first put it below still-running tools, then it vanished
      // into the queue and reappeared when the turn took it in.
      const queueFirst =
        interject || (isAskAgentSelected && Boolean(sendForeground.streaming));
      if (queueFirst) addOptimisticQueuedMessage(interject);
      else addOptimisticUserMessage();
      setSendStatus("Sending…");
      setSendDeliveryError((current) =>
        current?.sessionId === sendForeground.sessionId ? null : current,
      );
      logAskAgentBrowserEvent("send.start", {
        askAgentSelected: isAskAgentSelected,
        sessionId: sendForeground.sessionId,
        textChars: trimmed.length,
        attachmentCount: attachments.length,
        imageCount: images.length,
        documentCount: documents.length,
        model: sendForeground.model,
        reasoningEffort: effectiveReasoningEffort,
        origin,
        interject,
      });
      const relayEligible =
        relayClientEnabled &&
        !isAskAgentSelected &&
        origin === "user" &&
        !interject &&
        attachments.length === 0 &&
        images.length === 0 &&
        documents.length === 0 &&
        displayText === undefined &&
        slashCommandLabel === undefined &&
        skillSelection === undefined;
      if (relayEligible) {
        // The owner commits this operation id as the transcript message id, so
        // it must match the optimistic row for reconciliation rather than append.
        const relayOperationId = userMessageId;
        if (detachedSendTarget) {
          pendingRelaySendSelectionsRef.current.set(
            relayOperationId,
            detachedSendTarget,
          );
        }
        let retainPendingRelaySend = false;
        try {
          const relay = await dispatchRelayCommand(
            {
              kind: "session.send",
              sessionId: sendForeground.sessionId,
              text: trimmed,
              detailHandles: [],
            },
            relayOperationId,
          );
          if (relay.handled) {
            retainPendingRelaySend = relay.operation.state === "accepted";
            setSendStatus(
              relay.operation.state === "accepted"
                ? "Sending…"
                : relay.operation.state === "completed"
                  ? "Sent"
                  : `Send ${relay.operation.state}: ${relay.operation.message ?? "unknown status"}`,
            );
            const sent =
              relay.operation.state === "accepted" ||
              relay.operation.state === "completed";
            if (!sent) removeOptimisticUserMessage();
            return sent;
          }
        } finally {
          if (detachedSendTarget && !retainPendingRelaySend) {
            pendingRelaySendSelectionsRef.current.delete(relayOperationId);
          }
        }
      }
      const sendPath = isAskAgentSelected
        ? "/api/ask-agent/send"
        : buildApiPath("/api/send");
      const sendPayload = {
        text: trimmed,
        id: userMessageId,
        sessionId: sendForeground.sessionId,
        projectId: isAskAgentSelected
          ? undefined
          : snapshot?.session.foreground?.project?.projectId,
        mode: sendForeground.mode,
        model: sendForeground.model,
        reasoningEffort: effectiveReasoningEffort,
        thinkingEnabled: effectiveReasoningEffort !== "none",
        attachments,
        images: images.length > 0 ? images : undefined,
        documents: documents.length > 0 ? documents : undefined,
        displayText: displayWithMedia,
        slashCommandLabel,
        isSlashCommand: Boolean(slashCommandLabel),
        skillSelection,
        interject,
        instanceId: isAskAgentSelected
          ? askAgentAssociatedInstanceId || undefined
          : undefined,
      };
      const response = isAskAgentSelected
        ? await askAgentSendTransportRef.current.send(
            askAgentSendKey,
            sendPayload,
            authToken,
          )
        : await (async () => {
            const result = await fetch(sendPath, {
              method: "POST",
              credentials: "same-origin",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify(sendPayload),
            });
            return {
              status: result.status,
              body: (await result.json()) as AskAgentSendResponse,
            };
          })();
      const { body } = response;
      if (body.ok && body.snapshot) {
        if (isAskAgentSelected) {
          const current = snapshotCacheRef.current.get(
            BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
          )?.snapshot.session.foreground;
          const alreadyObserved =
            current?.sessionId === sendForeground.sessionId &&
            (current.projectedMessages.some(
              (message) => message.id === userMessageId,
            ) ||
              current.messageQueue.some(
                (message) => message.id === userMessageId,
              ));
          // A delayed acknowledgement must not replace newer streamed progress
          // (or a completed turn) with the snapshot captured at acceptance.
          if (!alreadyObserved) commitAskAgentSnapshot(body.snapshot);
        } else if (!relayClientEnabled) {
          commitSnapshot(
            body.snapshot,
            actionOrigin.tabId,
            actionOrigin.generation,
          );
        }
      }
      if (!body.ok) {
        removeOptimisticUserMessage();
        removeOptimisticQueuedMessage();
      } else if (body.queued) {
        removeOptimisticUserMessage();
        addOptimisticQueuedMessage(Boolean(body.interjected));
      } else {
        removeOptimisticQueuedMessage();
        // The turn may have ended while a queued send was in flight. In that
        // case the server committed a normal turn using this id, so a late
        // optimistic transcript row is safe to reconcile with it.
        if (queueFirst) addOptimisticUserMessage();
      }
      if (body.ok && detachedSendTarget) {
        refreshDetachedSelection(detachedSendTarget);
      }
      logAskAgentBrowserEvent("send.response", {
        askAgentSelected: isAskAgentSelected,
        sessionId: sendForeground.sessionId,
        ok: Boolean(body.ok),
        queued: Boolean(body.queued),
        interjected: Boolean(body.interjected),
        status: response.status,
        error: body.error ?? null,
        messageCount:
          body.snapshot?.session.foreground?.projectedMessages.length ?? null,
      });
      setSendStatus(
        body.ok
          ? body.interjected
            ? "Ready to interject at the next break."
            : body.queued
              ? "Queued."
              : "Sent"
          : body.error === "queue_full"
            ? "A message is already queued. Wait for it to send or remove it first."
            : `Send failed: ${body.error ?? response.status}`,
      );
      return Boolean(body.ok);
    } catch (err) {
      logAskAgentBrowserEvent("send.error", {
        askAgentSelected: isAskAgentSelected,
        sessionId: sendForeground.sessionId,
        error: String(err),
      });
      removeOptimisticUserMessage();
      removeOptimisticQueuedMessage();
      if (err instanceof AskAgentSendUnconfirmedError) {
        const warning = {
          sessionId: sendForeground.sessionId,
          message: err.message,
        };
        setSendDeliveryError(warning);
        setSendStatus("Delivery not confirmed");
        const accepted = await askAgentSendTransportRef.current.waitForSnapshot(
          askAgentSendKey,
          userMessageId,
        );
        setSendDeliveryError((current) =>
          current === warning ? null : current,
        );
        if (accepted) setSendStatus("Sent");
        return accepted;
      }
      setSendStatus(`Send error: ${String(err)}`);
      return false;
    }
  }

  const resolveBrowserQueueSkillSelection = async (
    queueId: string,
    skillRevision?: string,
  ): Promise<void> => {
    if (!foreground || isAskAgentSelected) return;
    const origin = { ...snapshotOriginRef.current };
    try {
      const response = await fetch(
        buildApiPath("/api/queue/resolve-skill-selection"),
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            sessionId: foreground.sessionId,
            projectId: foreground.project?.projectId,
            queueId,
            ...(skillRevision ? { skillRevision } : {}),
          }),
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!body.ok || !body.snapshot) {
        setSendStatus(
          `Skill selection update failed: ${body.error ?? response.status}`,
        );
        return;
      }
      if (!relayClientEnabled) {
        commitSnapshot(body.snapshot, origin.tabId, origin.generation);
      }
      setSendStatus(
        skillRevision
          ? "Using the current skill revision."
          : "Skill selection removed.",
      );
    } catch (error) {
      setSendStatus(`Skill selection update failed: ${String(error)}`);
    }
  };

  const handleInterject = (
    text: string,
    attachments: string[],
    displayText?: string,
    slashCommandLabel?: string,
    media?: Array<{
      name: string;
      mimeType: string;
      base64: string;
      kind: "image" | "document";
    }>,
  ): Promise<boolean> => {
    return handleSend(
      text,
      attachments,
      displayText,
      slashCommandLabel,
      media,
      undefined,
      "user",
      foreground ?? undefined,
      true,
    );
  };

  const handleStop = (): void => {
    if (!foreground?.sessionId) return;
    const sessionId = foreground.sessionId;
    const actionOrigin = { ...snapshotOriginRef.current };
    setSendStatus("Stopping…");
    void (async () => {
      try {
        if (relayClientEnabled) {
          const relay = await dispatchRelayCommand({
            kind: "session.stop",
            sessionId,
          });
          if (relay.handled) {
            setSendStatus(
              relay.operation.state === "failed" ||
                relay.operation.state === "uncertain"
                ? `Stop ${relay.operation.state}: ${relay.operation.message ?? "unknown status"}`
                : "Stop requested",
            );
            return;
          }
        }
        const response = await fetch(
          isAskAgentSelected
            ? "/api/ask-agent/stop"
            : buildApiPath("/api/stop"),
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ sessionId }),
          },
        );
        const body = (await response.json()) as {
          ok?: boolean;
          stopped?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (!relayClientEnabled && body.ok && body.snapshot) {
          commitSnapshot(
            body.snapshot,
            actionOrigin.tabId,
            actionOrigin.generation,
          );
        }
        setSendStatus(
          body.ok
            ? body.stopped === false
              ? "Nothing to stop."
              : "Stopped"
            : `Stop failed: ${body.error ?? response.status}`,
        );
      } catch (err) {
        setSendStatus(`Stop error: ${String(err)}`);
      }
    })();
  };

  const runAskAgentQueueAction = (
    action: "steer" | "update" | "remove" | "interject" | "pause-interjection",
    queueId: string,
    text?: string,
  ): void => {
    if (!isAskAgentSelected || !foreground?.sessionId) return;
    const sessionId = foreground.sessionId;
    const actionOrigin = { ...snapshotOriginRef.current };
    const label =
      action === "steer"
        ? "Steer"
        : action === "update"
          ? "Edit"
          : action === "remove"
            ? "Remove"
            : "Interject";
    const interjectionKey = `${sessionId}:${queueId}`;
    const togglesInterjection =
      action === "interject" || action === "pause-interjection";
    const clearInterjectionOverride = () =>
      setQueueInterjectionOverrides((previous) => {
        if (!previous.has(interjectionKey)) return previous;
        const next = new Map(previous);
        next.delete(interjectionKey);
        return next;
      });
    if (togglesInterjection) {
      setQueueInterjectionOverrides((previous) =>
        new Map(previous).set(interjectionKey, action === "interject"),
      );
    }
    void (async () => {
      try {
        const response = await fetch("/api/ask-agent/queue", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            action,
            id: queueId,
            sessionId,
            ...(text !== undefined ? { text } : {}),
          }),
        });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (!relayClientEnabled && body.ok && body.snapshot) {
          commitSnapshot(
            body.snapshot,
            actionOrigin.tabId,
            actionOrigin.generation,
          );
        }
        if (body.ok || body.error === "queue_item_not_found") {
          // The kept copy of a confirmed message must follow the owner's
          // queue: gone when removed or sent, edited text when updated.
          setOptimisticQueuedMessages((current) =>
            action === "update" && text !== undefined
              ? current.map((entry) =>
                  entry.message.id === queueId
                    ? { ...entry, message: { ...entry.message, text } }
                    : entry,
                )
              : action === "remove" ||
                  action === "steer" ||
                  body.error === "queue_item_not_found"
                ? current.filter((entry) => entry.message.id !== queueId)
                : current,
          );
        }
        if (togglesInterjection) clearInterjectionOverride();
        setSendStatus(
          body.ok
            ? action === "steer"
              ? "Steering…"
              : action === "update"
                ? "Queued message updated."
                : action === "remove"
                  ? "Queued message removed."
                  : action === "interject"
                    ? "Ready to interject at the next break."
                    : "Interjection paused. It will send when the turn ends."
            : body.error === "queue_item_not_found"
              ? "That message has already been sent."
              : `${label} failed: ${body.error ?? response.status}`,
        );
      } catch (err) {
        if (togglesInterjection) clearInterjectionOverride();
        setSendStatus(`${label} error: ${String(err)}`);
      }
    })();
  };

  const handleInstancePointerDown = (
    e: PointerEvent,
    instanceId: string,
  ): void => {
    if (e.pointerType !== "touch") {
      return;
    }
    touchTabPointerRef.current = {
      instanceId,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
    };
  };

  const handleInstancePointerUp = (
    e: PointerEvent,
    instanceId: string,
  ): void => {
    const touchStart = touchTabPointerRef.current;
    touchTabPointerRef.current = null;
    if (
      e.pointerType !== "touch" ||
      !touchStart ||
      touchStart.pointerId !== e.pointerId ||
      touchStart.instanceId !== instanceId
    ) {
      return;
    }

    const moved = Math.hypot(
      e.clientX - touchStart.x,
      e.clientY - touchStart.y,
    );
    if (moved <= 8) {
      selectTab(instanceId);
    }
  };

  const handleInstancePointerCancel = (e: PointerEvent): void => {
    if (touchTabPointerRef.current?.pointerId === e.pointerId) {
      touchTabPointerRef.current = null;
    }
  };

  const handleLogicalTabSelect = (
    instanceId: string,
    workspace: BrowserGatewayChatWorkspaceSummary,
    tab: BrowserGatewayChatTabSummary,
  ): void => {
    const next = logicalTabSelection(instanceId, workspace, tab);
    if (!next) return;
    const previous = selectedLogicalTabRef.current;
    if (
      previous &&
      selectedTabIdRef.current === instanceId &&
      logicalTabSelectionKey(previous) === logicalTabSelectionKey(next)
    ) {
      return;
    }
    logicalSelectionByInstanceRef.current.set(instanceId, next);
    if (selectedTabIdRef.current !== instanceId) {
      selectTab(instanceId);
      return;
    }
    logicalSelectionGenerationRef.current += 1;
    selectedLogicalTabRef.current = next;
    setSelectedLogicalTab(next);
    persistStoredBrowserSelection(storedWorkspaceSelection(instanceId, next));
    setSnapshot(null);
    setLocalDismissedApprovalId(null);
    setLocalDismissedQuestionId(null);
    setQuestionContextMode(null);
    setTranscriptView(null);
    forwardedFollowUpRef.current = "";
  };

  async function handleNewTab(
    instanceId: string,
    workspace: BrowserGatewayChatWorkspaceSummary,
  ): Promise<void> {
    const sourceTab =
      workspace.tabs.find((tab) => tab.tabId === workspace.focusedTabId) ??
      workspace.tabs[0];
    if (!sourceTab) return;
    await openTabFromSource(instanceId, workspace, sourceTab, "new");
  }

  /**
   * Copy the browser-selected chat into a new VS Code tab and select it. With
   * `editInFork`, the copy stops before that user message and the message is
   * restored into the composer for editing.
   */
  function selectedChatTabSource():
    | {
        instanceId: string;
        workspace: BrowserGatewayChatWorkspaceSummary;
        sourceTab: { tabId: string; sessionId: string | null };
      }
    | undefined {
    const instanceId = selectedTabId;
    const workspace =
      snapshotCacheRef.current.get(instanceId)?.snapshot.session.chatWorkspace;
    const current = selectedLogicalTabRef.current;
    const sourceTab =
      workspace &&
      current?.instanceId === instanceId &&
      current.controllerEpoch === workspace.controllerEpoch
        ? workspace.tabs.find(
            (tab) =>
              tab.tabId === current.tabId &&
              tab.sessionId === current.sessionId,
          )
        : undefined;
    if (!workspace || !sourceTab?.sessionId) return undefined;
    return { instanceId, workspace, sourceTab };
  }

  function handleForkTab(editInFork?: EditInForkRequest): void {
    const source = selectedChatTabSource();
    if (!source) {
      setModeStatus("No active chat is loaded to fork.");
      return;
    }
    const { instanceId, workspace, sourceTab } = source;
    void openTabFromSource(
      instanceId,
      workspace,
      sourceTab,
      "fork",
      editInFork,
    );
  }

  /**
   * Cut the selected chat back to before one of its user messages and put
   * that message in the composer. Files are left alone; restoring them stays
   * on the checkpoint row.
   */
  async function handleRewindToUserMessage(
    request: RewindToUserMessageRequest,
  ): Promise<void> {
    const source = selectedChatTabSource();
    if (!source) {
      setModeStatus("No active chat is loaded to rewind.");
      return;
    }
    const { instanceId, workspace, sourceTab } = source;
    const later = request.userMessagesAfter;
    if (
      !window.confirm(
        `Rewind this chat to edit this message?\n\nThis message${later > 0 ? `, the ${later} later message${later === 1 ? "" : "s"},` : ""} and the replies will be removed from this chat. Your files are not changed. Use "Edit in new fork" to keep this conversation instead.`,
      )
    ) {
      return;
    }
    try {
      const response = await fetch(
        buildApiPathForInstance("/api/tabs/rewind", instanceId),
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            selection: {
              controllerEpoch: workspace.controllerEpoch,
              tabId: sourceTab.tabId,
              sessionId: sourceTab.sessionId,
            },
            rewind: {
              userMessagesAfter: request.userMessagesAfter,
              expectedText: request.expectedText,
              prompt: request.prompt,
              attachments: request.attachments,
            },
          }),
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (!response.ok || !body.ok || !body.snapshot) {
        throw new Error(
          body.reason ?? body.error ?? `Request failed (${response.status})`,
        );
      }
      snapshotCacheRef.current.set(instanceId, {
        generation: selectedTabGenerationRef.current,
        snapshot: body.snapshot,
        updatedAt: Date.now(),
      });
      setOwnerSnapshotRevision((revision) => revision + 1);
      setComposerInjection({
        type: "prompt",
        prompt: request.prompt,
        attachments: request.attachments,
      });
    } catch (error) {
      setModeStatus(`Unable to rewind this chat: ${String(error)}`);
    }
  }

  async function openTabFromSource(
    instanceId: string,
    workspace: BrowserGatewayChatWorkspaceSummary,
    sourceTab: { tabId: string; sessionId: string | null },
    action: "new" | "fork",
    editInFork?: EditInForkRequest,
  ): Promise<void> {
    if (newTabPendingRef.current) return;
    newTabPendingRef.current = true;
    setNewTabPendingInstance(instanceId);
    setNewTabError(null);
    try {
      const response = await fetch(
        buildApiPathForInstance(
          action === "fork" ? "/api/tabs/fork" : "/api/tabs/new",
          instanceId,
        ),
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            selection: {
              controllerEpoch: workspace.controllerEpoch,
              tabId: sourceTab.tabId,
              sessionId: sourceTab.sessionId,
            },
            ...(action === "fork" && editInFork ? { editInFork } : {}),
          }),
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        tabId?: string;
        sessionId?: string;
        controllerEpoch?: string;
        snapshot?: GatewaySnapshot;
      };
      const nextWorkspace = body.snapshot?.session.chatWorkspace;
      const nextTab = nextWorkspace?.tabs.find(
        (tab) => tab.tabId === body.tabId && tab.sessionId === body.sessionId,
      );
      if (
        !response.ok ||
        !body.ok ||
        !body.snapshot ||
        !nextWorkspace ||
        !nextTab
      ) {
        throw new Error(
          body.reason ?? body.error ?? `Request failed (${response.status})`,
        );
      }
      snapshotCacheRef.current.set(instanceId, {
        generation: selectedTabGenerationRef.current,
        snapshot: body.snapshot,
        updatedAt: Date.now(),
      });
      setOwnerSnapshotRevision((revision) => revision + 1);
      handleLogicalTabSelect(instanceId, nextWorkspace, nextTab);
      if (action === "fork" && editInFork) {
        setComposerInjection({
          type: "prompt",
          prompt: editInFork.prompt,
          attachments: editInFork.attachments,
        });
      }
    } catch (error) {
      const message =
        action === "fork"
          ? editInFork
            ? `Unable to edit this message in a fork: ${String(error)}`
            : `Unable to fork this chat: ${String(error)}`
          : `Unable to create a new tab: ${String(error)}`;
      setNewTabError(message);
      if (action === "fork") setModeStatus(message);
    } finally {
      newTabPendingRef.current = false;
      setNewTabPendingInstance(null);
    }
  }

  /**
   * Close a VS Code chat tab. A running tab asks first, then closes with
   * `stopRunning`. Closing the selected tab moves the browser to whichever
   * tab VS Code focuses next.
   */
  async function handleCloseTab(
    instanceId: string,
    workspace: BrowserGatewayChatWorkspaceSummary,
    tab: { tabId: string; sessionId: string | null },
  ): Promise<void> {
    if (newTabPendingRef.current) return;
    newTabPendingRef.current = true;
    setNewTabPendingInstance(instanceId);
    setNewTabError(null);
    const wasSelected =
      selectedLogicalTabRef.current?.instanceId === instanceId &&
      selectedLogicalTabRef.current.tabId === tab.tabId;
    const request = (stopRunning: boolean) =>
      fetch(buildApiPathForInstance("/api/tabs/close", instanceId), {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          selection: {
            controllerEpoch: workspace.controllerEpoch,
            tabId: tab.tabId,
            sessionId: tab.sessionId,
          },
          ...(stopRunning ? { stopRunning: true } : {}),
        }),
      });
    try {
      let response = await request(false);
      let body = (await response.json()) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        snapshot?: GatewaySnapshot;
      };
      if (body.reason === "confirmation_required") {
        if (!window.confirm("This chat is still running. Stop it and close?"))
          return;
        response = await request(true);
        body = (await response.json()) as typeof body;
      }
      const nextWorkspace = body.snapshot?.session.chatWorkspace;
      if (!response.ok || !body.ok || !body.snapshot || !nextWorkspace) {
        throw new Error(
          body.reason === "close_blocked"
            ? "the last docked tab can't be closed"
            : (body.reason ??
                body.error ??
                `Request failed (${response.status})`),
        );
      }
      snapshotCacheRef.current.set(instanceId, {
        generation: selectedTabGenerationRef.current,
        snapshot: body.snapshot,
        updatedAt: Date.now(),
      });
      setOwnerSnapshotRevision((revision) => revision + 1);
      if (wasSelected) {
        const nextTab =
          nextWorkspace.tabs.find(
            (candidate) => candidate.tabId === nextWorkspace.focusedTabId,
          ) ?? selectableLogicalTabs(nextWorkspace)[0];
        if (nextTab) handleLogicalTabSelect(instanceId, nextWorkspace, nextTab);
      }
    } catch (error) {
      setNewTabError(`Unable to close this tab: ${String(error)}`);
    } finally {
      newTabPendingRef.current = false;
      setNewTabPendingInstance(null);
    }
  }

  const handleSetReasoningEffort = (effort: ReasoningEffort): void => {
    if (!foreground || thinkingPending) {
      logAskAgentBrowserEvent("thinking.ignored", {
        askAgentSelected: isAskAgentSelected,
        reason: !foreground ? "missing_foreground" : "pending",
        effort,
      });
      return;
    }
    void (async () => {
      const actionOrigin = { ...snapshotOriginRef.current };
      setPendingReasoningEffort(effort);
      setThinkingPending(true);
      const pendingTimeout = window.setTimeout(() => {
        setThinkingPending(false);
        setPendingReasoningEffort(null);
      }, 6000);
      try {
        logAskAgentBrowserEvent("thinking.start", {
          askAgentSelected: isAskAgentSelected,
          sessionId: foreground.sessionId,
          effort,
        });
        const selectionRequest = toHttpSelectionRequest({
          type: "reasoningEffort",
          effort,
        });
        const response = await fetch(
          isAskAgentSelected
            ? "/api/ask-agent/thinking"
            : buildApiPath(selectionRequest.path),
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              ...selectionRequest.body,
              sessionId: isAskAgentSelected ? undefined : foreground.sessionId,
            }),
          },
        );
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (body.ok && body.snapshot) {
          if (isAskAgentSelected) {
            commitAskAgentSnapshot(body.snapshot);
          } else {
            commitSnapshot(
              body.snapshot,
              actionOrigin.tabId,
              actionOrigin.generation,
            );
          }
        }
        logAskAgentBrowserEvent("thinking.response", {
          askAgentSelected: isAskAgentSelected,
          sessionId: foreground.sessionId,
          effort,
          ok: Boolean(body.ok),
          status: response.status,
          error: body.error ?? null,
        });
        if (!body.ok) {
          setModeStatus(
            `Reasoning update failed: ${body.error ?? response.status}`,
          );
          window.clearTimeout(pendingTimeout);
          setThinkingPending(false);
          setPendingReasoningEffort(null);
        } else {
          window.clearTimeout(pendingTimeout);
        }
      } catch (err) {
        logAskAgentBrowserEvent("thinking.error", {
          askAgentSelected: isAskAgentSelected,
          sessionId: foreground.sessionId,
          effort,
          error: String(err),
        });
        setModeStatus(`Reasoning update error: ${String(err)}`);
        window.clearTimeout(pendingTimeout);
        setThinkingPending(false);
        setPendingReasoningEffort(null);
      }
    })();
  };

  const handleSetServiceTier = (tier: CoreServiceTierSelection): void => {
    if (!foreground || isAskAgentSelected || pendingServiceTier) return;
    const sessionId = foreground.sessionId;
    void (async () => {
      const actionOrigin = { ...snapshotOriginRef.current };
      const clearPending = (): void =>
        setPendingServiceTier((current) =>
          current?.sessionId === sessionId && current.tier === tier
            ? null
            : current,
        );
      setPendingServiceTier({ sessionId, tier });
      const pendingTimeout = window.setTimeout(clearPending, 6000);
      try {
        const selectionRequest = toHttpSelectionRequest({
          type: "serviceTier",
          tier,
        });
        const response = await fetch(buildApiPath(selectionRequest.path), {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ ...selectionRequest.body, sessionId }),
        });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (body.ok && body.snapshot) {
          commitSnapshot(
            body.snapshot,
            actionOrigin.tabId,
            actionOrigin.generation,
          );
        }
        if (!body.ok) {
          setModeStatus(
            `Speed update failed: ${body.error ?? response.status}`,
          );
          window.clearTimeout(pendingTimeout);
          clearPending();
        }
      } catch (err) {
        setModeStatus(`Speed update error: ${String(err)}`);
        window.clearTimeout(pendingTimeout);
        clearPending();
      }
    })();
  };

  const handleExportTranscript = (): void => {
    if (!isAskAgentSelected) {
      setModeStatus(
        "Transcript export is only available in VS Code for remote sessions.",
      );
      return;
    }
    if (!foreground || messages.length === 0) {
      setModeStatus("No Ask Agent transcript to export yet.");
      return;
    }

    const markdown = buildAskAgentTranscriptMarkdown({
      title: foreground.title || "Ask Agent",
      model: foreground.model,
      messages,
    });
    downloadTextFile(safeTranscriptFilename(foreground.title), markdown);
    setModeStatus("Exported Ask Agent transcript.");
    logAskAgentBrowserEvent("transcript.export", {
      sessionId: foreground.sessionId,
      messageCount: messages.length,
      chars: markdown.length,
    });
  };

  /**
   * Start a new Ask Agent session. The session id is minted client-side and
   * targeted synchronously, so the next send goes to the new session even if
   * the helper request below is still in flight, hangs, or the helper
   * restarts before the first message: the send materializes the session
   * server-side by id. This is what makes "New Chat → send" immune to helper
   * handoffs — the previous session can no longer swallow the message.
   */
  function startAskAgentSession(): {
    sessionId: string;
    ready: Promise<GatewaySnapshot | null>;
  } {
    const sessionId = `${BROWSER_GATEWAY_ASK_AGENT_SESSION_ID_PREFIX}${randomId()}`;
    askAgentSessionTargetRef.current = sessionId;
    logAskAgentBrowserEvent("session.new.start", { sessionId });
    // Optimistically clear the transcript. The commit guard now rejects any
    // snapshot for a different session, so a stale stream update cannot bring
    // the previous transcript back.
    const cached = snapshotCacheRef.current.get(
      BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
    )?.snapshot;
    // The selected snapshot can contain a newer model/thinking choice than the
    // cache while its selection request is settling. Preserve what the user is
    // currently seeing when optimistically starting the next chat.
    const base = (isAskAgentSelected ? snapshot : null) ?? cached;
    if (base?.session.foreground) {
      commitSnapshot(
        projectEmptyAskAgentSession(base, sessionId),
        BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
        selectedTabGenerationRef.current,
      );
    }
    setShowHistory(false);
    setShowMcpStatus(false);
    const ready = (async (): Promise<GatewaySnapshot | null> => {
      try {
        const response = await fetch("/api/ask-agent/session/new", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ mode: "ask", sessionId }),
          signal:
            typeof AbortSignal.timeout === "function"
              ? AbortSignal.timeout(15_000)
              : undefined,
        });
        const body = (await response.json()) as {
          ok?: boolean;
          snapshot?: GatewaySnapshot;
          reason?: string;
          error?: string;
        };
        logAskAgentBrowserEvent("session.new.response", {
          sessionId,
          ok: Boolean(body.ok),
          status: response.status,
          error: body.error ?? body.reason ?? null,
        });
        if (!body.ok || !body.snapshot) {
          // The first send will create the session by id; no user-facing
          // failure unless sending also fails.
          return null;
        }
        commitSnapshot(
          body.snapshot,
          BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
          selectedTabGenerationRef.current,
        );
        void fetchSessions();
        return body.snapshot;
      } catch (error) {
        logAskAgentBrowserEvent("session.new.error", {
          sessionId,
          error: String(error),
        });
        return null;
      }
    })();
    return { sessionId, ready };
  }

  async function createNewSession(
    projectId?: string,
    stopRunning = false,
  ): Promise<GatewaySnapshot | null> {
    try {
      const selection = selectedLogicalTabRef.current;
      const response = await fetch(buildApiPath("/api/session/new"), {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          mode: foreground?.mode ?? "code",
          projectId: projectId ?? snapshot?.session.defaultProjectId,
          selection: selection
            ? {
                controllerEpoch: selection.controllerEpoch,
                tabId: selection.tabId,
                sessionId: selection.sessionId,
              }
            : undefined,
          stopRunning,
        }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        snapshot?: GatewaySnapshot;
        reason?: string;
        controllerEpoch?: string;
        tabId?: string;
        sessionId?: string;
      };
      if (
        !body.ok &&
        body.reason === "confirmation_required" &&
        !stopRunning &&
        window.confirm(
          "This chat is still running or queued. Stop it and start a new chat?",
        )
      ) {
        return createNewSession(projectId, true);
      }
      if (!body.ok) {
        setSendStatus(
          `Unable to start a new chat: ${body.reason ?? response.status}`,
        );
        return null;
      }
      if (body.snapshot) {
        const nextSessionId = body.snapshot.session.foreground?.sessionId;
        const nextWorkspace = body.snapshot.session.chatWorkspace;
        const nextTab = nextWorkspace?.tabs.find(
          (tab) =>
            tab.tabId === selection?.tabId && tab.sessionId === nextSessionId,
        );
        const nextSelection =
          selection && nextWorkspace && nextTab
            ? logicalTabSelection(selection.instanceId, nextWorkspace, nextTab)
            : null;
        if (nextSelection) {
          logicalSelectionByInstanceRef.current.set(
            nextSelection.instanceId,
            nextSelection,
          );
          selectedLogicalTabRef.current = nextSelection;
          logicalSelectionGenerationRef.current += 1;
          setSelectedLogicalTab(nextSelection);
        }
        setSnapshot(body.snapshot);
      } else if (
        selection &&
        body.controllerEpoch &&
        body.tabId &&
        body.sessionId
      ) {
        const next = {
          instanceId: selection.instanceId,
          controllerEpoch: body.controllerEpoch,
          tabId: body.tabId,
          sessionId: body.sessionId,
        };
        logicalSelectionByInstanceRef.current.set(selection.instanceId, next);
        selectedLogicalTabRef.current = next;
        logicalSelectionGenerationRef.current += 1;
        const cached = snapshotCacheRef.current.get(selection.instanceId);
        if (cached) {
          snapshotCacheRef.current.set(selection.instanceId, {
            ...cached,
            snapshot: rebindLogicalTabSnapshot(cached.snapshot, next),
            updatedAt: Date.now(),
          });
          setOwnerSnapshotRevision((revision) => revision + 1);
        }
        setSelectedLogicalTab(next);
        setSnapshot(null);
      }
      setShowHistory(false);
      setShowMcpStatus(false);
      void fetchSessions();
      return body.snapshot ?? null;
    } catch (error) {
      setSendStatus(`Unable to start a new chat: ${String(error)}`);
      return null;
    }
  }

  const handleNewSession = (): void => {
    if (isAskAgentSelected) {
      // Never gated on an in-flight request: each click targets a freshly
      // minted session id immediately, so a hung earlier request can't turn
      // the click into a silent no-op.
      void startAskAgentSession().ready;
      return;
    }
    if (pendingNewSessionRef.current) return;
    const pending = createNewSession();
    pendingNewSessionRef.current = pending;
    void pending.finally(() => {
      if (pendingNewSessionRef.current === pending) {
        pendingNewSessionRef.current = null;
      }
    });
  };

  const handleShowHistory = (): void => {
    const next = !showHistory;
    setShowHistory(next);
    setShowAskAgentMemory(false);
    setSessionHistoryError(null);
    if (next && isAskAgentSelected) {
      void fetchSessions();
    }
  };

  const handleShowAskAgentMemory = (): void => {
    const next = !showAskAgentMemory;
    setShowAskAgentMemory(next);
    if (next) {
      setShowHistory(false);
      void fetchAskAgentMemory();
      void fetchAskAgentAutonomousMemory();
    } else {
      setAskAgentMemoryClearConfirmation("idle");
    }
  };

  const handleLoadSession = (sessionId: string, stopRunning = false): void => {
    const previousAskAgentSessionTarget = askAgentSessionTargetRef.current;
    if (isAskAgentSelected) {
      askAgentSessionTargetRef.current = sessionId;
    }
    void (async () => {
      try {
        const selection = isAskAgentSelected
          ? null
          : selectedLogicalTabRef.current;
        const response = await fetch(
          isAskAgentSelected
            ? "/api/ask-agent/session/load"
            : buildApiPath("/api/session/load"),
          {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              sessionId,
              projectId: isAskAgentSelected
                ? undefined
                : snapshot?.session.sessions.find(
                    (session) => session.id === sessionId,
                  )?.project?.projectId,
              selection: selection
                ? {
                    controllerEpoch: selection.controllerEpoch,
                    tabId: selection.tabId,
                    sessionId: selection.sessionId,
                  }
                : undefined,
              stopRunning,
            }),
          },
        );
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
          reason?: string;
          controllerEpoch?: string;
          tabId?: string;
          sessionId?: string;
        };
        if (
          !body.ok &&
          body.reason === "confirmation_required" &&
          !stopRunning &&
          window.confirm(
            "This chat is still running or queued. Stop it and load the selected session?",
          )
        ) {
          handleLoadSession(sessionId, true);
          return;
        }
        if (!response.ok || body.ok === false) {
          if (isAskAgentSelected) {
            askAgentSessionTargetRef.current = previousAskAgentSessionTarget;
          }
          setSessionHistoryError(
            `Failed to load session: ${body.error ?? body.reason ?? response.status}`,
          );
          return;
        }
        if (isAskAgentSelected && body.snapshot) {
          askAgentSessionTargetRef.current =
            body.snapshot.session.foreground?.sessionId ?? null;
          commitAskAgentSnapshot(body.snapshot);
        } else if (!relayClientEnabled && body.snapshot) {
          setSnapshot(body.snapshot);
        } else if (
          selection &&
          body.controllerEpoch &&
          body.tabId &&
          body.sessionId
        ) {
          const next = {
            instanceId: selection.instanceId,
            controllerEpoch: body.controllerEpoch,
            tabId: body.tabId,
            sessionId: body.sessionId,
          };
          logicalSelectionByInstanceRef.current.set(selection.instanceId, next);
          selectedLogicalTabRef.current = next;
          logicalSelectionGenerationRef.current += 1;
          const cached = snapshotCacheRef.current.get(selection.instanceId);
          if (cached) {
            snapshotCacheRef.current.set(selection.instanceId, {
              ...cached,
              snapshot: rebindLogicalTabSnapshot(cached.snapshot, next),
              updatedAt: Date.now(),
            });
            setOwnerSnapshotRevision((revision) => revision + 1);
          }
          setSelectedLogicalTab(next);
          setSnapshot(null);
        }
        setShowHistory(false);
        setShowMcpStatus(false);
      } catch (error) {
        if (isAskAgentSelected) {
          askAgentSessionTargetRef.current = previousAskAgentSessionTarget;
        }
        setSessionHistoryError(`Failed to load session: ${String(error)}`);
      }
    })();
  };

  const handleDeleteSession = (sessionId: string): void => {
    void (async () => {
      const response = await fetch(
        isAskAgentSelected
          ? "/api/ask-agent/session/delete"
          : buildApiPath("/api/session/delete"),
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ sessionId }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (!response.ok || body.ok === false) {
        setSessionHistoryError(
          body.message ??
            (body.error ? DELETE_SESSION_ERRORS[body.error] : undefined) ??
            `Failed to delete session (${response.status}).`,
        );
        return;
      }
      if (
        isAskAgentSelected &&
        askAgentSessionTargetRef.current === sessionId
      ) {
        // The deleted session can no longer be the target; let the next
        // snapshot from the helper re-establish which session is active.
        askAgentSessionTargetRef.current = null;
      }
      setSessionHistoryError(null);
      void fetchSessions();
    })();
  };

  async function markAllChatsRead(): Promise<void> {
    const response = await fetch("/api/ask-agent/sessions/mark-all-read", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: "{}",
    });
    if (!response.ok || !(await response.json()).ok) {
      throw new Error("Could not mark chats as read.");
    }
    await fetchSessions();
  }

  const handleRenameSession = (sessionId: string, title: string): void => {
    void (async () => {
      const response = await fetch(
        isAskAgentSelected
          ? "/api/ask-agent/session/rename"
          : buildApiPath("/api/session/rename"),
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ sessionId, title }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
      };
      if (!response.ok || body.ok === false) {
        setSessionHistoryError(
          body.message ?? `Failed to rename session (${response.status}).`,
        );
        return;
      }
      setSessionHistoryError(null);
      void fetchSessions();
    })();
  };

  const handleCopyFirstPrompt = (sessionId: string): void => {
    void (async () => {
      const response = await fetch(
        isAskAgentSelected
          ? "/api/ask-agent/session/copy-first-prompt"
          : buildApiPath("/api/session/copy-first-prompt"),
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ sessionId }),
        },
      );
      const body = (await response.json()) as { ok?: boolean; prompt?: string };
      if (!body.ok || !body.prompt) {
        setSendStatus("Unable to copy the first prompt for this session.");
        return;
      }

      let nextForeground: GatewaySnapshot["session"]["foreground"];
      if (isAskAgentSelected) {
        const started = startAskAgentSession();
        const readySnapshot = await started.ready;
        const baseForeground =
          readySnapshot?.session.foreground ??
          (foreground ? { ...foreground, sessionId: started.sessionId } : null);
        nextForeground = baseForeground;
      } else {
        nextForeground = (await createNewSession())?.session.foreground ?? null;
      }
      if (!nextForeground) {
        setSendStatus("Unable to start a new session for the copied prompt.");
        return;
      }

      void handleSend(
        body.prompt,
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        "user",
        nextForeground,
      );
    })();
  };

  const handleSwitchMode = (slug: string): void => {
    if (!slug || slug === foreground?.mode) return;
    void (async () => {
      try {
        setModeStatus("Switching…");
        const selectionRequest = toHttpSelectionRequest({
          type: "mode",
          mode: slug,
        });
        const projectId = foreground?.project?.projectId;
        const response = await fetch(buildApiPath(selectionRequest.path), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            ...selectionRequest.body,
            projectId,
            sessionId: foreground?.sessionId,
          }),
        });
        const body = (await response.json()) as {
          approved?: boolean;
          mode?: string;
        };
        setModeStatus(
          body.approved ? `Switched to ${body.mode ?? slug}` : "Switch failed",
        );
      } catch (err) {
        setModeStatus(`Mode switch error: ${String(err)}`);
      }
    })();
  };

  const handleSelectModel = (modelId: string): void => {
    if (!modelId) {
      logAskAgentBrowserEvent("model.ignored", {
        askAgentSelected: isAskAgentSelected,
        reason: "missing_model",
      });
      return;
    }
    const previousSelection = pendingModelSelectionRef.current;
    const selection = (previousSelection ?? Promise.resolve(true)).then(
      async (): Promise<boolean> => {
        try {
          const actionOrigin = { ...snapshotOriginRef.current };
          setModeStatus("Switching model…");
          logAskAgentBrowserEvent("model.start", {
            askAgentSelected: isAskAgentSelected,
            currentModel: foreground?.model ?? null,
            nextModel: modelId,
          });
          const selectionRequest = toHttpSelectionRequest({
            type: "model",
            model: modelId,
          });
          const response = await fetch(
            isAskAgentSelected
              ? "/api/ask-agent/model"
              : buildApiPath(selectionRequest.path),
            {
              method: "POST",
              credentials: "same-origin",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify({
                ...selectionRequest.body,
                instanceId: isAskAgentSelected
                  ? askAgentAssociatedInstanceId || undefined
                  : undefined,
                sessionId: isAskAgentSelected
                  ? undefined
                  : foreground?.sessionId,
              }),
            },
          );
          const body = (await response.json()) as {
            ok?: boolean;
            error?: string;
            snapshot?: GatewaySnapshot;
          };
          if (body.ok && body.snapshot) {
            if (isAskAgentSelected) {
              commitAskAgentSnapshot(body.snapshot);
            } else {
              commitSnapshot(
                body.snapshot,
                actionOrigin.tabId,
                actionOrigin.generation,
              );
            }
          }
          logAskAgentBrowserEvent("model.response", {
            askAgentSelected: isAskAgentSelected,
            currentModel: foreground?.model ?? null,
            nextModel: modelId,
            ok: Boolean(body.ok),
            status: response.status,
            error: body.error ?? null,
          });
          setModeStatus(
            body.ok
              ? "Model updated"
              : `Model switch failed: ${body.error ?? response.status}`,
          );
          return Boolean(body.ok);
        } catch (err) {
          logAskAgentBrowserEvent("model.error", {
            askAgentSelected: isAskAgentSelected,
            currentModel: foreground?.model ?? null,
            nextModel: modelId,
            error: String(err),
          });
          setModeStatus(`Model switch error: ${String(err)}`);
          return false;
        }
      },
    );
    pendingModelSelectionRef.current = selection;
    void selection.finally(() => {
      if (pendingModelSelectionRef.current === selection) {
        pendingModelSelectionRef.current = null;
      }
    });
  };

  const handleSetCommandApprovalPolicy = (
    policy: CommandApprovalPolicy,
  ): void => {
    void (async () => {
      try {
        const selectionRequest = toHttpSelectionRequest({
          type: "commandApprovalPolicy",
          policy,
        });
        const response = await fetch(buildApiPath(selectionRequest.path), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            ...selectionRequest.body,
            sessionId: foreground?.sessionId,
          }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        console.error("Failed to update command approval policy", error);
      }
    })();
  };

  const handleSetWriteApproval = (nextMode: WriteApprovalSelection): void => {
    if (!nextMode) return;
    void (async () => {
      try {
        const selectionRequest = toHttpSelectionRequest({
          type: "writeApproval",
          mode: nextMode,
        });
        const response = await fetch(buildApiPath(selectionRequest.path), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            ...selectionRequest.body,
            sessionId: foreground?.sessionId,
          }),
        });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
        };
        if (!body.ok) {
          setModeStatus(
            `Write approval update failed: ${body.error ?? response.status}`,
          );
        }
      } catch (err) {
        setModeStatus(`Write approval error: ${String(err)}`);
      }
    })();
  };

  const updateCondenseThreshold = (threshold: number | null): void => {
    void (async () => {
      try {
        const actionOrigin = { ...snapshotOriginRef.current };
        const response = await fetch(buildApiPath("/api/condense-threshold"), {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            threshold,
            sessionId: foreground?.sessionId,
          }),
        });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (body.ok && body.snapshot) {
          commitSnapshot(
            body.snapshot,
            actionOrigin.tabId,
            actionOrigin.generation,
          );
        }
        setModeStatus(
          body.ok
            ? threshold === null
              ? "Auto-condense reset to default"
              : "Auto-condense updated"
            : `Auto-condense update failed: ${body.error ?? response.status}`,
        );
      } catch (error) {
        setModeStatus(`Auto-condense update error: ${String(error)}`);
      }
    })();
  };

  const handleSetCondenseThreshold = (threshold: number): void => {
    updateCondenseThreshold(threshold);
  };

  const handleResetCondenseThreshold = (): void => {
    updateCondenseThreshold(null);
  };

  const refreshAgentPluginManager = async (
    projectId: string,
  ): Promise<void> => {
    const instanceId = selectedInstanceId;
    const tabId = selectedTabId;
    const tabGeneration = selectedTabGenerationRef.current;
    const requestGeneration = ++agentPluginManagerRequestGenerationRef.current;
    setAgentPluginManagerError(null);
    try {
      const response = await fetch(
        buildApiPathForInstance(
          `/api/plugins/snapshot?projectId=${encodeURIComponent(projectId)}`,
          instanceId,
        ),
        {
          credentials: "same-origin",
          headers: { Authorization: `Bearer ${authToken}` },
        },
      );
      const body = (await response.json().catch(() => ({}))) as
        | AgentPluginManagerSnapshot
        | { error?: string };
      if (
        requestGeneration !== agentPluginManagerRequestGenerationRef.current ||
        selectedTabIdRef.current !== tabId ||
        selectedTabGenerationRef.current !== tabGeneration
      ) {
        return;
      }
      if (!response.ok || !("schemaVersion" in body)) {
        setAgentPluginManagerSnapshot(null);
        setAgentPluginManagerError(
          `Agent Plugin Manager unavailable: ${"error" in body ? (body.error ?? response.status) : response.status}`,
        );
        return;
      }
      setAgentPluginManagerSnapshot(body);
    } catch (error) {
      if (
        requestGeneration !== agentPluginManagerRequestGenerationRef.current ||
        selectedTabIdRef.current !== tabId ||
        selectedTabGenerationRef.current !== tabGeneration
      ) {
        return;
      }
      setAgentPluginManagerSnapshot(null);
      setAgentPluginManagerError(
        `Agent Plugin Manager unavailable: ${String(error)}`,
      );
    }
  };

  const refreshAskAgentMcpStatus = async (options?: {
    reconnect?: boolean;
    view?: McpManagerView;
  }): Promise<void> => {
    try {
      const response = await fetch(
        options?.reconnect
          ? "/api/ask-agent/mcp-refresh"
          : "/api/ask-agent/mcp-config",
        {
          method: options?.reconnect ? "POST" : "GET",
          credentials: "same-origin",
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        infos?: GatewaySnapshot["ui"]["mcpStatusInfos"];
        configSnapshot?: McpConfigSnapshot;
        error?: string;
      };
      if (body.configSnapshot) {
        setMcpManagerSnapshot(body.configSnapshot);
      } else {
        setMcpManagerSnapshot(null);
      }
      setMcpManagerView(options?.view ?? "status");
      setAskAgentMcpStatusError(body.ok ? null : (body.error ?? null));
      setModeStatus(
        body.ok
          ? options?.reconnect
            ? "Ask Agent MCP servers refreshed."
            : "Ask Agent MCP manager loaded."
          : `Ask Agent MCP unavailable: ${body.error ?? response.status}`,
      );
    } catch (err) {
      setAskAgentMcpStatusError(String(err));
      setMcpManagerSnapshot(null);
      setModeStatus(`Ask Agent MCP status error: ${String(err)}`);
    }
  };

  const reauthenticateAskAgentMcpServer = async (
    serverName: string,
  ): Promise<void> => {
    try {
      const response = await fetch("/api/ask-agent/mcp-reauthenticate", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ serverName }),
      });
      const body = (await response.json()) as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) {
        setModeStatus(
          `MCP reauthentication failed: ${body.error ?? response.status}`,
        );
        return;
      }
      await refreshAskAgentMcpStatus();
      setModeStatus(`Reauthenticated ${serverName} for Desktop.`);
    } catch (error) {
      setModeStatus(`MCP reauthentication failed: ${String(error)}`);
    }
  };

  const refreshWorkspaceMcpStatus = async (
    projectId?: string,
    view: McpManagerView = "status",
  ): Promise<void> => {
    try {
      const query = new URLSearchParams({ profile: "main" });
      if (projectId) query.set("projectId", projectId);
      const response = await fetch(
        buildApiPath(`/api/mcp/config?${query.toString()}`),
        {
          headers: { Authorization: `Bearer ${authToken}` },
        },
      );
      const body = (await response.json()) as {
        ok?: boolean;
        configSnapshot?: McpConfigSnapshot;
        error?: string;
      };
      setMcpManagerSnapshot(body.configSnapshot ?? null);
      setMcpManagerView(view);
      setModeStatus(
        body.ok
          ? "Workspace MCP manager loaded."
          : `Workspace MCP unavailable: ${body.error ?? response.status}`,
      );
    } catch (err) {
      setMcpManagerSnapshot(null);
      setModeStatus(`Workspace MCP status error: ${String(err)}`);
    }
  };

  const mutateAskAgentMcpConfig = async (
    mutation: McpConfigBatchMutation,
  ): Promise<McpConfigMutationResult> => {
    const response = await fetch("/api/ask-agent/mcp-config/server", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(mutation),
    });
    const result = (await response.json()) as McpConfigMutationResult;
    if (result.configSnapshot) setMcpManagerSnapshot(result.configSnapshot);
    setModeStatus(
      result.ok
        ? result.connectionOutcomes?.some(
            (outcome) => outcome.status === "failed",
          )
          ? "MCP config saved, but one or more servers failed to connect."
          : "Ask Agent MCP config saved."
        : `MCP save failed: ${result.errors?.[0]?.message ?? response.status}`,
    );
    return result;
  };

  const saveAskAgentMcpServer = async (
    scope: McpManagerScope,
    server: McpManagerServerDraft,
  ): Promise<void> => {
    const response = await fetch("/api/ask-agent/mcp-config/server", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ profile: "ask-agent", scope, server }),
    });
    const body = (await response.json()) as {
      ok?: boolean;
      configSnapshot?: McpConfigSnapshot;
      error?: string;
    };
    if (body.configSnapshot) setMcpManagerSnapshot(body.configSnapshot);
    setModeStatus(
      body.ok
        ? "Ask Agent MCP server saved."
        : `MCP save failed: ${body.error ?? response.status}`,
    );
  };

  const removeAskAgentMcpServer = async (
    scope: McpManagerScope,
    serverName: string,
  ): Promise<void> => {
    const response = await fetch("/api/ask-agent/mcp-config/server", {
      method: "DELETE",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ profile: "ask-agent", scope, serverName }),
    });
    const body = (await response.json()) as {
      ok?: boolean;
      configSnapshot?: McpConfigSnapshot;
      error?: string;
    };
    if (body.configSnapshot) setMcpManagerSnapshot(body.configSnapshot);
    setModeStatus(
      body.ok
        ? "Ask Agent MCP server removed."
        : `MCP remove failed: ${body.error ?? response.status}`,
    );
  };

  const openAskAgentRawMcpConfig = async (
    scope: McpManagerScope,
  ): Promise<void> => {
    const response = await fetch("/api/ask-agent/mcp-config/open-raw", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ profile: "ask-agent", scope }),
    });
    const body = (await response.json()) as { ok?: boolean; error?: string };
    setModeStatus(
      body.ok
        ? "Requested VS Code to open the raw Ask Agent MCP config."
        : `Raw config open failed: ${body.error ?? response.status}`,
    );
  };

  const refreshWorkspaceMcpConnections = async (
    projectId?: string,
  ): Promise<void> => {
    try {
      const response = await fetch(buildApiPath("/api/mcp/refresh"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ projectId }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        configSnapshot?: McpConfigSnapshot;
      };
      if (body.configSnapshot) setMcpManagerSnapshot(body.configSnapshot);
      setModeStatus(
        body.ok
          ? "Workspace MCP connections refreshed."
          : `Workspace MCP refresh failed: ${response.status}`,
      );
    } catch (error) {
      setModeStatus(`Workspace MCP refresh failed: ${String(error)}`);
    }
  };

  const handleMcpAction = (
    serverName: string,
    action: "connect" | "disable" | "reconnect" | "reauthenticate",
    projectId?: string,
  ): void => {
    void (async () => {
      const response = await fetch(buildApiPath("/api/mcp/action"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({ serverName, action, projectId }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        configSnapshot?: McpConfigSnapshot;
        errors?: Array<{ message: string }>;
      };
      if (body.configSnapshot) setMcpManagerSnapshot(body.configSnapshot);
      setModeStatus(
        body.ok
          ? `MCP ${action} requested for ${serverName}.`
          : `MCP ${action} failed for ${serverName}: ${body.errors?.[0]?.message ?? response.status}`,
      );
    })().catch((error) => {
      setModeStatus(`MCP ${action} failed for ${serverName}: ${String(error)}`);
    });
  };

  const handleForwardedApprovalSubmit = (
    data: Omit<DecisionMessage, "type">,
  ): void => {
    const submittedApprovalId = data.id;
    const origin = { ...snapshotOriginRef.current };
    const approval = visibleApproval;
    const followUp =
      data.followUp?.trim() || forwardedFollowUpRef.current.trim();
    forwardedFollowUpRef.current = "";
    setLocalDismissedApprovalId(submittedApprovalId);
    setApprovalSubmitError(null);
    void (async () => {
      const approvalPath =
        origin.tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
          ? approval?.kind === "memory"
            ? "/api/ask-agent/memory/approval"
            : "/api/ask-agent/approval"
          : buildApiPathForTab("/api/approval", origin.tabId);
      let status: number | undefined;
      let body: ApprovalSubmitResponseBody = {};
      try {
        const response = await fetch(approvalPath, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            ...data,
            approvalKind: approval?.kind ?? data.approvalKind,
            ...(followUp ? { followUp } : { followUp: undefined }),
          }),
        });
        status = response.status;
        body = (await response
          .json()
          .catch(() => ({}))) as ApprovalSubmitResponseBody;
      } catch {
        body = { error: "network_error" };
      }
      if (!relayClientEnabled && body.ok && body.snapshot) {
        commitSnapshot(body.snapshot, origin.tabId, origin.generation);
      }
      if (selectedTabIdRef.current === origin.tabId) {
        if (!body.ok) {
          // The card comes back so the user can retry; say why next to it,
          // because the header status is hidden in embedded workspace views.
          setLocalDismissedApprovalId(null);
          setApprovalSubmitError({
            approvalId: submittedApprovalId,
            message: describeApprovalSubmitFailure(status, body),
          });
          setModeStatus(
            `Approval action failed: ${body.message ?? body.error ?? status}`,
          );
        } else if (body.message) {
          setModeStatus(body.message);
        }
      }
    })();
  };

  const handleSuggestRegex = async (args: {
    subCommand: string;
    fullCommand: string;
  }): Promise<string> => {
    const response = await fetch(buildApiPath("/api/suggest-regex"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify(args),
    });
    const body = (await response.json()) as {
      ok?: boolean;
      pattern?: string;
      error?: string;
    };
    if (!response.ok) {
      throw new Error(body.error ?? `HTTP ${response.status}`);
    }
    if (!body.ok || !body.pattern) {
      throw new Error(body.error ?? "Failed to suggest regex");
    }
    return body.pattern;
  };

  const handlePolishPrompt = async (draft: string): Promise<string> => {
    const response = await fetch(buildApiPath("/api/polish-prompt"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ draft }),
    });
    const body = (await response.json()) as {
      ok?: boolean;
      polished?: string;
      error?: string;
    };
    if (!response.ok) {
      throw new Error(body.error ?? `HTTP ${response.status}`);
    }
    if (!body.ok || !body.polished) {
      throw new Error(body.error ?? "Failed to polish prompt");
    }
    return body.polished;
  };

  const commitSidePanePercent = (percent: number): void => {
    const layout = browserLayoutRef.current;
    const totalWidth = layout?.getBoundingClientRect().width ?? 0;
    const nextPercent = clampSidePanePercentForWidth(percent, totalWidth);
    setSidePanePercent(nextPercent);
    writeCachedSidePanePercent(nextPercent);
  };

  const handleSidePaneResizeStart = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    const layout = browserLayoutRef.current;
    if (!layout) return;

    e.preventDefault();
    sidePaneResizeCleanupRef.current?.();

    const rect = layout.getBoundingClientRect();
    let latestPercent = sidePanePercent;
    setSidePaneResizing(true);

    const updateFromClientX = (clientX: number): void => {
      const nextWidth = clientX - rect.left;
      latestPercent = clampSidePanePercentForWidth(
        (nextWidth / rect.width) * 100,
        rect.width,
      );
      setSidePanePercent(latestPercent);
    };

    const onMove = (moveEvent: MouseEvent) => {
      updateFromClientX(moveEvent.clientX);
    };

    const onUp = () => {
      setSidePaneResizing(false);
      writeCachedSidePanePercent(latestPercent);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      sidePaneResizeCleanupRef.current = null;
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    sidePaneResizeCleanupRef.current = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setSidePaneResizing(false);
    };
  };

  const handleSidePaneResizeKeyDown = (e: KeyboardEvent): void => {
    const layout = browserLayoutRef.current;
    const totalWidth = layout?.getBoundingClientRect().width ?? 0;
    if (!layout || totalWidth <= 0) return;

    const currentWidth = totalWidth * (sidePanePercent / 100);
    const step = e.shiftKey
      ? SIDE_PANE_KEYBOARD_STEP * 2
      : SIDE_PANE_KEYBOARD_STEP;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      commitSidePanePercent(((currentWidth - step) / totalWidth) * 100);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      commitSidePanePercent(((currentWidth + step) / totalWidth) * 100);
    } else if (e.key === "Home") {
      e.preventDefault();
      commitSidePanePercent(MIN_SIDE_PANE_PERCENT);
    } else if (e.key === "End") {
      e.preventDefault();
      commitSidePanePercent(MAX_SIDE_PANE_PERCENT);
    }
  };

  const handleApprovalResizeStart = (e: MouseEvent): void => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = approvalPanelHeight;
    setApprovalResizing(true);

    const onMove = (moveEvent: MouseEvent) => {
      const delta = moveEvent.clientY - startY;
      const nextHeight = Math.max(
        MIN_APPROVAL_PANEL_HEIGHT,
        Math.min(720, startHeight - delta),
      );
      setApprovalPanelHeight(nextHeight);
    };

    const onUp = () => {
      setApprovalResizing(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      approvalResizeCleanupRef.current = null;
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    approvalResizeCleanupRef.current = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  };

  const handleSignIn = (
    _provider: string,
    action?: import("@agentlink/protocol/model-catalog").CoreModelCatalogAuthAction,
  ): void => {
    setModeStatus(
      action?.kind === "configure_provider"
        ? "Provider configuration is available in the VS Code extension."
        : action?.kind === "api_key"
          ? "Add the API key in the VS Code extension. Credentials stay on that host."
          : action?.kind === "oauth"
            ? "Sign in from the VS Code extension. Credentials stay on that host."
            : "This model is unavailable on the selected host.",
    );
  };

  const handleRetry = (): void => {
    if (!isAskAgentSelected) {
      if (!foreground) {
        setSendStatus("No session is loaded to retry.");
        return;
      }
      void (async () => {
        try {
          setSendStatus("Retrying…");
          const response = await fetch(buildApiPath("/api/retry"), {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              sessionId: foreground.sessionId,
              projectId: foreground.project?.projectId,
            }),
          });
          const body = (await response.json().catch(() => ({}))) as {
            ok?: boolean;
            error?: string;
          };
          if (body.ok) {
            setSendStatus("");
            return;
          }
          setSendStatus(`Retry failed: ${body.error ?? response.status}`);
        } catch (err) {
          setSendStatus(`Retry error: ${String(err)}`);
        }
      })();
      return;
    }
    void (async () => {
      if (!foreground) {
        setSendStatus("No Ask Agent session is loaded to retry.");
        return;
      }
      try {
        setSendStatus("Retrying…");
        const response = await fetch("/api/ask-agent/retry", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            sessionId: foreground.sessionId,
            instanceId: askAgentAssociatedInstanceId || undefined,
          }),
        });
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (body.ok && body.snapshot) {
          setSnapshot(body.snapshot);
          setSendStatus("Retried");
          return;
        }
        setSendStatus(`Retry failed: ${body.error ?? response.status}`);
      } catch (err) {
        setSendStatus(`Retry error: ${String(err)}`);
      }
    })();
  };

  const handleResumeInterruptedSession = (): void => {
    if (isAskAgentSelected || !foreground) return;
    const sessionId = foreground.sessionId;
    setSendStatus("Resuming interrupted session…");
    void fetch(buildApiPath("/api/resume"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ sessionId }),
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
        };
        if (!response.ok || !body.ok) {
          setSendStatus(
            `Resume failed: ${body.error ?? String(response.status)}`,
          );
          return;
        }
        setSnapshot((previous) => {
          const active = previous?.session.foreground;
          if (!previous || active?.sessionId !== sessionId) return previous;
          return {
            ...previous,
            session: {
              ...previous.session,
              foreground: {
                ...active,
                interrupted: false,
                streaming: true,
                status: "streaming",
              },
            },
          };
        });
        setSendStatus("Resuming…");
      })
      .catch((error) => {
        setSendStatus(`Resume error: ${String(error)}`);
      });
  };

  const handleCondense = (): void => {
    void handleSend("/condense", []);
  };

  const handleRevertCheckpoint = (
    _sessionId: string,
    checkpointId: string,
  ): void => {
    void handleSend(`/revert ${checkpointId}`, []);
  };

  const handleViewCheckpointDiff = (
    _sessionId: string,
    checkpointId: string,
    scope: "turn" | "all",
  ): void => {
    void handleSend(`/checkpoint diff ${checkpointId} ${scope}`, []);
  };

  const handleSetSessionApprovalMode = (mode: "autonomous" | "ask"): void => {
    void (async () => {
      try {
        const response = await fetch("/api/ask-agent/approval-mode", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          snapshot?: GatewaySnapshot;
        };
        if (!body.ok) {
          setModeStatus(
            `Approval mode change failed: ${body.error ?? response.status}`,
          );
          return;
        }
        if (!relayClientEnabled && body.snapshot) {
          commitSnapshot(
            body.snapshot,
            BROWSER_GATEWAY_ASK_AGENT_TAB_ID,
            selectedTabGenerationRef.current,
          );
        }
        setModeStatus(
          mode === "ask"
            ? "This chat now asks before every edit and command."
            : "This chat now works on its own.",
        );
      } catch (err) {
        setModeStatus(`Approval mode change failed: ${String(err)}`);
      }
    })();
  };

  const handleStopBackground = (sessionId: string): void => {
    void (async () => {
      try {
        const response = await postBackground("stop", { sessionId });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
        };
        setModeStatus(
          body.ok
            ? "Background session stopped"
            : `Stop failed: ${body.error ?? response.status}`,
        );
      } catch (err) {
        setModeStatus(`Stop error: ${String(err)}`);
      }
    })();
  };

  const handleOpenBgTranscript = (sessionId: string): void => {
    if (transcriptView?.sessionId === sessionId) {
      setTranscriptView((current) =>
        current ? { ...current, visible: true } : current,
      );
      const bgInfo = background.find((session) => session.id === sessionId);
      if (
        bgInfo?.status === "streaming" ||
        bgInfo?.status === "tool_executing" ||
        bgInfo?.status === "awaiting_approval"
      ) {
        return;
      }
    }
    void (async () => {
      try {
        const response = await postBackground("open-transcript", {
          sessionId,
        });
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
          transcript?: {
            sessionId: string;
            task: string;
            messages: unknown[];
          };
        };
        if (!body.ok || !body.transcript) {
          setModeStatus(
            `Open transcript failed: ${body.error ?? response.status}`,
          );
          return;
        }

        const converted = agentMessagesToChatMessages(body.transcript.messages);
        setTranscriptView({
          sessionId,
          task: body.transcript.task,
          messages: converted,
          streaming: true,
          visible: true,
        });
        const assistantBlocks = converted
          .filter((message) => message.role === "assistant")
          .reduce((count, message) => count + message.blocks.length, 0);
        setModeStatus(
          `Loaded ${converted.length} messages (${assistantBlocks} assistant blocks) for ${body.transcript.task}`,
        );
      } catch (err) {
        setModeStatus(`Open transcript error: ${String(err)}`);
      }
    })();
  };

  const handleBackgroundAction = (
    action:
      | "steer"
      | "detach"
      | "retry"
      | "archive"
      | "pause"
      | "resume"
      | "mark_read",
    sessionId: string,
    message?: string,
  ): void => {
    // The Assistant's agents support steering only.
    if (assistantFleet && action !== "steer") return;
    void postBackground("action", { action, sessionId, message }).then(
      async (response) => {
        const body = (await response.json()) as {
          ok?: boolean;
          error?: string;
        };
        setModeStatus(
          body.ok
            ? `Background ${action} accepted`
            : `${action} failed: ${body.error ?? response.status}`,
        );
      },
    );
  };

  const handleAskAgentExecuteBuiltinCommand = (
    name: string,
    _args: string,
  ): void => {
    switch (name) {
      case "fleet":
        // Only the Assistant serves its chat's agents to Ask Agent.
        if (assistantFleet) setShowFleetRequest((request) => request + 1);
        break;
      case "memory":
        setMemoryPanelOpen(true);
        setShowAskAgentMemory(false);
        void fetchMemoryPanel({ scope: "global", limit: 100 });
        break;
      case "usage":
        setModeStatus(
          "Provider usage is available in VS Code workspace tabs. Select a workspace tab and run /usage there.",
        );
        break;
      case "mcp":
      case "mcp-config":
      case "mcp-refresh": {
        if (desktopShell?.openMcpManager) {
          const request: DesktopMcpManagerOpenRequest = {
            view: name === "mcp-config" ? "config" : "status",
            action: name === "mcp-refresh" ? "refresh" : "open",
          };
          desktopShell.openMcpManager(request);
        } else if (name === "mcp") {
          setShowMcpStatus(true);
          void refreshAskAgentMcpStatus({ view: "status" });
        } else if (name === "mcp-config") {
          setShowMcpStatus(true);
          void refreshAskAgentMcpStatus({ view: "config" });
        } else {
          setShowMcpStatus(true);
          void refreshAskAgentMcpStatus({ reconnect: true });
        }
        break;
      }
      case "plugin":
      case "plugins":
        setModeStatus(
          "Agent Plugins are unavailable in projectless Ask Agent. Open a VS Code workspace session to inspect them.",
        );
        break;
      default:
        setModeStatus(`Unsupported Ask Agent slash command: /${name}`);
        break;
    }
  };

  const prepareSessionHandoff = (): void => {
    if (!foreground) {
      setModeStatus("No active session is loaded.");
      return;
    }
    setHandoffError(null);
    setModeStatus("Preparing fresh-session handoff…");
    void fetch(buildApiPath("/api/session/handoff/prepare"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ sessionId: foreground.sessionId }),
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          draft?: SessionHandoffDraft;
          error?: string;
        };
        if (response.ok && body.ok && body.draft) {
          setHandoffDraft(body.draft);
          setModeStatus("");
          return;
        }
        setHandoffError(
          body.error ?? "The fresh-session handoff could not be prepared.",
        );
      })
      .catch((error) => {
        setHandoffError(`Fresh-session handoff error: ${String(error)}`);
      });
  };

  const confirmSessionHandoff = (markdown: string): void => {
    if (!handoffDraft) return;
    setHandoffError(null);
    void fetch(buildApiPath("/api/session/handoff/confirm"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ draftId: handoffDraft.id, markdown }),
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          successorSessionId?: string;
          error?: string;
        };
        if (!response.ok || !body.ok || !body.successorSessionId) {
          setHandoffError(
            body.error ?? "The fresh session could not be started.",
          );
          return;
        }
        setHandoffDraft(null);
        setHandoffError(null);
        setModeStatus("Fresh session started.");
      })
      .catch((error) => {
        setHandoffError(`Fresh-session handoff error: ${String(error)}`);
      });
  };

  const cancelSessionHandoff = (): void => {
    if (!handoffDraft) return;
    const draftId = handoffDraft.id;
    setHandoffDraft(null);
    setHandoffError(null);
    setModeStatus("");
    void fetch(buildApiPath("/api/session/handoff/cancel"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ draftId }),
    });
  };

  const closeProviderUsage = (): void => {
    providerUsageRequestRef.current += 1;
    setProviderUsage(null);
    setProviderUsageLoading(false);
  };

  const fetchProviderUsage = async (): Promise<void> => {
    const requestId = ++providerUsageRequestRef.current;
    const tabId = selectedTabId;
    const instanceId = selectedInstanceId;
    const sessionId = selectedLogicalTabRef.current?.sessionId;
    const isCurrent = () =>
      providerUsageRequestRef.current === requestId &&
      selectedTabIdRef.current === tabId &&
      selectedLogicalTabRef.current?.sessionId === sessionId;
    setProviderUsageLoading(true);
    setProviderUsage(
      (current) => current ?? { providers: [], queriedAt: Date.now() },
    );
    try {
      const response = await fetch(
        buildApiPathForInstance(
          `/api/provider-usage${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`,
          instanceId,
        ),
        {
          credentials: "same-origin",
          headers: { Authorization: `Bearer ${authToken}` },
        },
      );
      if (!isCurrent()) return;
      if (!response.ok) {
        closeProviderUsage();
        setModeStatus("Provider usage could not be loaded from VS Code.");
        return;
      }
      const body = (await response.json()) as ProviderUsageSnapshot;
      if (!isCurrent()) return;
      if (Array.isArray(body.providers)) setProviderUsage(body);
    } catch {
      if (!isCurrent()) return;
      closeProviderUsage();
      setModeStatus("Provider usage could not be loaded from VS Code.");
    } finally {
      if (providerUsageRequestRef.current === requestId) {
        setProviderUsageLoading(false);
      }
    }
  };

  const handleExecuteBuiltinCommand = (name: string, args: string): void => {
    switch (name) {
      case "usage":
        setEnvironmentPanelOpen(false);
        setShowMcpStatus(false);
        void fetchProviderUsage();
        return;
      case "new": {
        handleNewSession();
        break;
      }
      case "mode": {
        const slug = args.trim();
        if (slug) handleSwitchMode(slug);
        break;
      }
      case "model": {
        const modelId = args.trim();
        if (modelId) handleSelectModel(modelId);
        break;
      }
      case "fleet":
        setShowFleetRequest((request) => request + 1);
        return;
      case "mcp-watches":
        setMcpWatchPanels((panels) => ({
          ...panels,
          [foreground?.sessionId ?? "no-session"]: true,
        }));
        return;
      case "handoff":
        if (!isAskAgentSelected) prepareSessionHandoff();
        return;
      case "fork":
        if (isAskAgentSelected) {
          setModeStatus("Fork is available for VS Code workspace chats.");
        } else {
          handleForkTab();
        }
        return;
      case "environment":
        if (environmentPanelOpen && !isAskAgentSelected) {
          void fetchDebugInfo();
        }
        setEnvironmentPanelOpen(true);
        setMemoryPanelOpen(false);
        setShowMcpStatus(false);
        return;
      case "memory":
        setEnvironmentPanelOpen(false);
        if (isAskAgentSelected) {
          setMemoryPanelOpen(true);
          setShowAskAgentMemory(false);
          void fetchMemoryPanel({ scope: "global", limit: 100 });
        } else {
          setModeStatus(
            "Open /memory in VS Code for project-scoped autonomous memory.",
          );
        }
        return;
      case "mcp":
        setEnvironmentPanelOpen(false);
        setShowMcpStatus(true);
        void refreshWorkspaceMcpStatus(
          foreground?.project?.projectId ??
            snapshot?.session.defaultProjectId ??
            undefined,
        );
        return;
      case "pair":
        setModeStatus(
          "Run /pair in VS Code to add a new browser device — pairing codes can only be generated there.",
        );
        return;
      case "worktree":
      case "review":
        setModeStatus(
          `Run /${name} in VS Code to configure and open a local worktree window.`,
        );
        return;
      case "plugin":
      case "plugins":
        setEnvironmentPanelOpen(false);
        setShowMcpStatus(false);
        if (isAskAgentSelected || !selectedProjectId) {
          setModeStatus(
            "Agent Plugins are unavailable in projectless Ask Agent. Open a VS Code workspace session to inspect them.",
          );
          return;
        }
        setAgentPluginManagerOpen(true);
        setAgentPluginManagerProjectId(selectedProjectId);
        void refreshAgentPluginManager(selectedProjectId);
        return;
    }

    if (isForwardedBuiltinCommand("browser", name)) {
      void handleSend(`/${name}${args ? ` ${args}` : ""}`, []);
    }
  };

  const reviewPaneContent = visibleApprovalDiff ? (
    <>
      <div class="diff-list" role="tablist" aria-label="Pending file diffs">
        <button
          class="diff-list-item active"
          role="tab"
          aria-selected="true"
          aria-label={visibleApprovalDiff.filePath}
          title={`${visibleApprovalDiff.operation} ${visibleApprovalDiff.filePath}${visibleApprovalDiff.outsideWorkspace ? " (outside workspace)" : ""} · ${formatTimestamp(visibleApprovalDiff.createdAt)}`}
        >
          <i class="codicon codicon-file" />
          <span class="diff-list-title">
            {basenameOf(visibleApprovalDiff.filePath)}
          </span>
          {dirnameOf(visibleApprovalDiff.filePath) ? (
            <span class="diff-list-subtitle">
              {dirnameOf(visibleApprovalDiff.filePath)}
            </span>
          ) : null}
        </button>
      </div>
      <div class="diff-detail-card">
        <BrowserDiffViewer
          requestId={visibleApprovalDiff.requestId}
          authToken={authToken}
          buildApiPath={buildApiPath}
          theme={snapshot?.theme ?? initialTheme}
        />
      </div>
    </>
  ) : null;

  const streaming = foreground?.streaming === true;
  const statusOverride = foreground?.statusOverride ?? null;

  useEffect(() => {
    if (consumerShell && !streaming) void fetchSessions();
  }, [consumerShell, streaming, foreground?.sessionId]);

  // Keep sidebar session status and titles current while visible (always polled
  // for Assistant background chats, and polled while streaming or on refocus
  // for Ask Agent).
  const fetchSessionsRef = useRef(fetchSessions);
  fetchSessionsRef.current = fetchSessions;
  useEffect(() => {
    if (!consumerShell) return;
    const refresh = () => {
      if (document.visibilityState === "visible") {
        void fetchSessionsRef.current();
      }
    };
    const shouldPoll = product === "assistant" || streaming;
    if (product === "assistant") refresh();
    const timer = shouldPoll
      ? window.setInterval(refresh, ASSISTANT_STATUS_REFRESH_MS)
      : null;
    document.addEventListener("visibilitychange", refresh);
    return () => {
      if (timer !== null) window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [consumerShell, product, streaming]);

  // Snapshots from the direct gateway and tab detail carry the host's Auto
  // Continue state; they are authoritative whenever they change.
  const snapshotAutoContinueEnabled = foreground?.autoContinue?.enabled;
  const snapshotAutoContinueStatus = foreground?.autoContinue?.status;
  useEffect(() => {
    if (!autoContinueSessionId || snapshotAutoContinueEnabled === undefined) {
      return;
    }
    rememberAutoContinue(autoContinueSessionId, {
      enabled: snapshotAutoContinueEnabled,
      status: snapshotAutoContinueStatus ?? "",
    });
  }, [
    autoContinueSessionId,
    rememberAutoContinue,
    snapshotAutoContinueEnabled,
    snapshotAutoContinueStatus,
  ]);

  // The relay foreground checkpoint does not carry Auto Continue, so read it
  // from the owner when the session or its turn state changes.
  const autoContinueTurnKey = `${foreground?.streaming ? "1" : "0"}:${foreground?.status ?? ""}`;
  useEffect(() => {
    if (!autoContinueSessionId || snapshotAutoContinueEnabled !== undefined) {
      return;
    }
    const controller = new AbortController();
    void requestAutoContinue(
      autoContinueSessionId,
      autoContinueProjectId,
      undefined,
      controller.signal,
    )
      .then((state) => {
        if (state && !controller.signal.aborted) {
          rememberAutoContinue(autoContinueSessionId, state);
        }
      })
      .catch(() => {
        // Best effort: the toggle keeps its last known state.
      });
    return () => controller.abort();
  }, [
    autoContinueProjectId,
    autoContinueSessionId,
    autoContinueTurnKey,
    rememberAutoContinue,
    requestAutoContinue,
    snapshotAutoContinueEnabled,
  ]);

  const composerModes = modes.length > 0 ? modes : DEFAULT_BROWSER_MODES;
  const composerModels =
    models.length > 0
      ? models
      : foreground?.model
        ? [
            {
              id: foreground.model,
              displayName: foreground.model,
              provider: isAskAgentSelected ? "browser-gateway" : "local",
              contextWindow: 0,
              authenticated: true,
            } satisfies WebviewModelInfo,
          ]
        : [];

  const modelSetupState = useMemo(
    () => deriveModelSetupState(foreground?.model, models),
    [foreground?.model, models],
  );
  const browserSendBlockedReason =
    !isAskAgentSelected && modelSetupState.kind === "checking"
      ? "Checking model setup before AgentLink can send a message."
      : !isAskAgentSelected &&
          (modelSetupState.kind === "credentials_required" ||
            modelSetupState.kind === "configuration_required")
        ? `Finish setup in the AgentLink VS Code window before sending with ${modelSetupState.model.providerDisplayName ?? modelSetupState.model.provider}.`
        : !isAskAgentSelected && modelSetupState.kind === "model_unavailable"
          ? "Choose an available model in the AgentLink VS Code window before sending a message."
          : undefined;

  // Markdown images resolve through the session owner: the helper for Ask
  // Agent, the VS Code window for workspace sessions.
  const resolveBrowserMarkdownImage = async (
    request: MarkdownImageResolveRequest,
  ): Promise<MarkdownImageResolution> => {
    const response = await fetch(
      isAskAgentSelected
        ? "/api/ask-agent/markdown-image"
        : buildApiPath("/api/markdown-image"),
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify(request),
      },
    );
    if (!response.ok) {
      return {
        status: "unavailable",
        message: `Image unavailable (HTTP ${response.status}).`,
      };
    }
    return (await response.json()) as MarkdownImageResolution;
  };

  const browserVscodeApi = {
    postMessage: (msg: unknown) => {
      const data =
        msg && typeof msg === "object" ? (msg as Record<string, unknown>) : {};
      const command = typeof data.command === "string" ? data.command : "";

      if (command === "agentRefreshSlashCommands") {
        void fetchSlashCommands();
        return;
      }

      if (command === "agentCancelMcpPrompt") {
        void fetch(buildApiPath("/api/mcp-prompts/cancel"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            sessionId: data.sessionId,
            requestId: data.requestId,
            projectId: selectedProjectId,
          }),
        }).catch(() => undefined);
        return;
      }
      if (
        command === "agentPrepareMcpPrompt" ||
        command === "agentCompleteMcpPrompt"
      ) {
        const requestId = String(data.requestId ?? "");
        if (!requestId) return;
        const prepare = command === "agentPrepareMcpPrompt";
        const replyType = prepare
          ? "agentMcpPromptPrepared"
          : "agentMcpPromptCompletions";
        const failure = prepare
          ? {
              ok: false,
              code: "failed",
              error: "VS Code could not run the MCP prompt.",
            }
          : { values: [], hasMore: false };
        void fetch(
          buildApiPath(
            prepare ? "/api/mcp-prompts/prepare" : "/api/mcp-prompts/complete",
          ),
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({
              requestId,
              sessionId: data.sessionId,
              projectId:
                foreground?.project?.projectId ??
                snapshot?.session.defaultProjectId,
              ...(prepare
                ? { invocation: data.invocation }
                : { request: data.request }),
            }),
          },
        )
          .then(async (response) => {
            const body = response.ok
              ? ((await response.json()) as Record<string, unknown>)
              : failure;
            window.postMessage({ type: replyType, requestId, ...body });
          })
          .catch(() => {
            window.postMessage({ type: replyType, requestId, ...failure });
          });
        return;
      }

      if (command === "agentSearchFiles") {
        const query = String(data.query ?? "").trim();
        const requestId = String(data.requestId ?? "");
        if (!query || !requestId) {
          window.postMessage({
            type: "agentFileSearchResults",
            requestId,
            files: [],
          });
          return;
        }
        const projectId =
          foreground?.project?.projectId ?? snapshot?.session.defaultProjectId;
        const url = buildApiPath(
          `/api/search-files?query=${encodeURIComponent(query)}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ""}`,
        );
        void fetch(url, {
          headers: {
            Authorization: `Bearer ${authToken}`,
          },
        })
          .then(async (response) => {
            if (!response.ok) {
              window.postMessage({
                type: "agentFileSearchResults",
                requestId,
                files: [],
              });
              return;
            }
            const body = (await response.json()) as {
              files?: Array<{ path: string; kind: "file" | "folder" }>;
            };
            window.postMessage({
              type: "agentFileSearchResults",
              requestId,
              files: Array.isArray(body.files) ? body.files : [],
            });
          })
          .catch(() => {
            window.postMessage({
              type: "agentFileSearchResults",
              requestId,
              files: [],
            });
          });
        return;
      }

      if (command === "agentOpenImageInEditor") {
        const src = String(data.src ?? "");
        const name = typeof data.name === "string" ? data.name : undefined;
        const mimeType =
          typeof data.mimeType === "string" ? data.mimeType : undefined;
        if (!src.startsWith("data:image/")) {
          setModeStatus("Image cannot be opened in the editor.");
          return;
        }
        void fetch(buildApiPath("/api/open-image-in-editor"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({ src, name, mimeType }),
        })
          .then(async (response) => {
            if (response.ok) return;
            const body = (await response.json().catch(() => ({}))) as {
              error?: string;
            };
            setModeStatus(
              `Could not open image in the editor: ${body.error ?? response.status}`,
            );
          })
          .catch(() => {
            setModeStatus("Could not open image in the editor.");
          });
        return;
      }

      if (command === "agentOpenFile") {
        const filePath = String(data.path ?? "").trim();
        const line =
          typeof data.line === "number" && Number.isInteger(data.line)
            ? data.line
            : undefined;
        if (!filePath || !selectedProjectId) {
          setModeStatus("File cannot be opened without an available project.");
          return;
        }
        void fetch(buildApiPath("/api/open-file"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            path: filePath,
            line,
            projectId: selectedProjectId,
          }),
        })
          .then(async (response) => {
            if (response.ok) return;
            const body = (await response.json().catch(() => ({}))) as {
              error?: string;
            };
            const kind =
              body.error === "path_unavailable" ? "not_found" : "open_failed";
            if (!showFileOpenFailure(filePath, kind)) {
              setModeStatus(
                `Could not open ${filePath}: ${body.error ?? response.status}`,
              );
            }
          })
          .catch(() => {
            if (!showFileOpenFailure(filePath, "open_failed")) {
              setModeStatus(`Could not open ${filePath}.`);
            }
          });
        return;
      }

      if (command === "agentToast") {
        void postBrowserToast(
          String(data.message ?? ""),
          (data.level as "info" | "warning" | "error" | undefined) ?? "info",
        );
        return;
      }

      if (command === "agentAttachFile") {
        void fetch(buildApiPath("/api/attach-file"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            projectId:
              foreground?.project?.projectId ??
              snapshot?.session.defaultProjectId,
          }),
        })
          .then(async (response) => {
            if (!response.ok) {
              window.postMessage({
                type: "agentDroppedFilesResolved",
                files: [],
              });
              return;
            }
            const body = (await response.json()) as {
              files?: string[];
            };
            window.postMessage({
              type: "agentDroppedFilesResolved",
              files: Array.isArray(body.files) ? body.files : [],
            });
          })
          .catch(() => {
            window.postMessage({
              type: "agentDroppedFilesResolved",
              files: [],
            });
          });
        return;
      }

      if (command === "agentSetModel") {
        const modelId = String(data.model ?? "").trim();
        if (modelId) {
          handleSelectModel(modelId);
        }
        return;
      }

      if (command === "agentSwitchMode") {
        const mode = String(data.mode ?? "").trim();
        if (mode) {
          handleSwitchMode(mode);
        }
        return;
      }

      if (command === "agentNewSession") {
        handleNewSession();
        return;
      }

      if (command === "agentListSessions") {
        void fetchSessions();
        return;
      }

      if (command === "agentLoadSession") {
        const sessionId = String(data.sessionId ?? "").trim();
        if (sessionId) {
          handleLoadSession(sessionId);
        }
        return;
      }

      if (command === "agentDeleteSession") {
        const sessionId = String(data.sessionId ?? "").trim();
        if (sessionId) {
          handleDeleteSession(sessionId);
        }
        return;
      }

      if (command === "agentRenameSession") {
        const sessionId = String(data.sessionId ?? "").trim();
        const title = String(data.title ?? "").trim();
        if (sessionId && title) {
          handleRenameSession(sessionId, title);
        }
        return;
      }

      if (command === "agentCopyFirstPrompt") {
        const sessionId = String(data.sessionId ?? "").trim();
        if (sessionId) {
          handleCopyFirstPrompt(sessionId);
        }
        return;
      }

      if (command === "agentQuestionResponse") {
        const id = String(data.id ?? "").trim();
        const originTabId = String(
          data.originTabId ?? snapshotOriginRef.current.tabId,
        );
        const answers =
          data.answers && typeof data.answers === "object"
            ? (data.answers as Record<
                string,
                string | string[] | number | boolean
              >)
            : {};
        const notes =
          data.notes && typeof data.notes === "object"
            ? (data.notes as Record<string, string>)
            : {};
        const attachments =
          data.attachments && typeof data.attachments === "object"
            ? data.attachments
            : {};
        if (id) {
          void fetch(
            buildApiPathForTab(
              originTabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
                ? "/api/ask-agent/question"
                : "/api/question",
              originTabId,
            ),
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify({ id, answers, notes, attachments }),
            },
          );
        }
        return;
      }

      if (command === "agentUrlElicitationResponse") {
        const id = String(data.id ?? "").trim();
        const action = String(data.action ?? "");
        const originTabId = String(
          data.originTabId ?? snapshotOriginRef.current.tabId,
        );
        if (
          id &&
          (action === "accept" || action === "cancel" || action === "decline")
        ) {
          void fetch(buildApiPathForTab("/api/url-elicitation", originTabId), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            body: JSON.stringify({ id, action }),
          });
        }
        return;
      }

      if (command === "agentQuestionProgress") {
        const id = String(data.id ?? "").trim();
        const step = Number(data.step ?? 0);
        const originTabId = String(
          data.originTabId ?? snapshotOriginRef.current.tabId,
        );
        const answers =
          data.answers && typeof data.answers === "object"
            ? (data.answers as Record<
                string,
                string | string[] | number | boolean | undefined
              >)
            : {};
        const notes =
          data.notes && typeof data.notes === "object"
            ? (data.notes as Record<string, string>)
            : {};
        const origin = String(data.origin ?? questionProgressOriginRef.current);
        if (id) {
          void fetch(
            buildApiPathForTab(
              originTabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
                ? "/api/ask-agent/question-progress"
                : "/api/question-progress",
              originTabId,
            ),
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${authToken}`,
              },
              body: JSON.stringify({ id, step, answers, notes, origin }),
            },
          );
        }
        return;
      }

      if (command === "approvalDecision") {
        const payload = data as unknown as DecisionMessage;
        if (payload.id && payload.decision) {
          handleForwardedApprovalSubmit(payload);
        }
        return;
      }

      if (command === "agentMcpAction") {
        const serverName = String(data.serverName ?? "").trim();
        const action = String(data.action ?? "") as
          | "disable"
          | "reconnect"
          | "reauthenticate";
        if (serverName && action) {
          setShowMcpStatus(true);
          handleMcpAction(serverName, action);
        }
        return;
      }

      if (command === "agentSetWriteApproval") {
        const writeApprovalMode = String(data.mode ?? "").trim();
        if (isWriteApprovalSelection(writeApprovalMode)) {
          handleSetWriteApproval(writeApprovalMode);
        }
        return;
      }

      if (command === "agentSetCommandApprovalPolicy") {
        if (isCommandApprovalPolicy(data.policy)) {
          handleSetCommandApprovalPolicy(data.policy);
        }
        return;
      }

      if (
        command === "agentSteerQueuedMessage" ||
        command === "agentInterjectQueuedMessage" ||
        command === "agentPauseQueuedMessageInterjection"
      ) {
        const sessionId = String(data.sessionId ?? "").trim();
        const queueId = String(data.queueId ?? "").trim();
        if (!sessionId || !queueId) return;
        const isSteer = command === "agentSteerQueuedMessage";
        const isPause = command === "agentPauseQueuedMessageInterjection";
        const optimisticKey = `${sessionId}:${queueId}`;
        const requestGeneration = isSteer
          ? 0
          : (queueInterjectionRequestGenerationRef.current.get(optimisticKey) ??
              0) + 1;
        if (!isSteer) {
          queueInterjectionRequestGenerationRef.current.set(
            optimisticKey,
            requestGeneration,
          );
          setQueueInterjectionOverrides((previous) => {
            const next = new Map(previous);
            next.set(optimisticKey, !isPause);
            return next;
          });
        }
        const origin = { ...snapshotOriginRef.current };
        setSendStatus(
          isSteer ? "Steering…" : isPause ? "Pausing…" : "Interjecting…",
        );
        const runRequest = async () => {
          try {
            const response = await fetch(
              buildApiPath(
                isSteer
                  ? "/api/queue/steer"
                  : isPause
                    ? "/api/queue/pause-interjection"
                    : "/api/queue/interject",
              ),
              {
                method: "POST",
                credentials: "same-origin",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${authToken}`,
                },
                body: JSON.stringify({
                  sessionId,
                  projectId: foreground?.project?.projectId,
                  queueId,
                  text: typeof data.text === "string" ? data.text : "",
                  displayText:
                    typeof data.displayText === "string"
                      ? data.displayText
                      : undefined,
                  isSlashCommand: data.isSlashCommand === true,
                  skillSelection: data.skillSelection,
                  slashCommandLabel:
                    typeof data.slashCommandLabel === "string"
                      ? data.slashCommandLabel
                      : undefined,
                  attachments: Array.isArray(data.attachments)
                    ? data.attachments
                    : undefined,
                  images: Array.isArray(data.images) ? data.images : undefined,
                  documents: Array.isArray(data.documents)
                    ? data.documents
                    : undefined,
                }),
              },
            );
            const body = (await response.json()) as {
              ok?: boolean;
              error?: string;
              snapshot?: GatewaySnapshot;
            };
            if (
              !isSteer &&
              queueInterjectionRequestGenerationRef.current.get(
                optimisticKey,
              ) !== requestGeneration
            ) {
              return;
            }
            if (body.ok && body.snapshot) {
              commitSnapshot(body.snapshot, origin.tabId, origin.generation);
            }
            if (!isSteer) {
              setQueueInterjectionOverrides((previous) => {
                if (!previous.has(optimisticKey)) return previous;
                const next = new Map(previous);
                next.delete(optimisticKey);
                return next;
              });
            }
            setSendStatus(
              body.ok
                ? isSteer
                  ? "Steered."
                  : isPause
                    ? "Interjection paused."
                    : "Interjection queued."
                : `${isSteer ? "Steer" : isPause ? "Pause" : "Interject"} failed: ${body.error ?? response.status}`,
            );
          } catch (err) {
            if (
              !isSteer &&
              queueInterjectionRequestGenerationRef.current.get(
                optimisticKey,
              ) !== requestGeneration
            ) {
              return;
            }
            if (!isSteer) {
              setQueueInterjectionOverrides((previous) => {
                if (!previous.has(optimisticKey)) return previous;
                const next = new Map(previous);
                next.delete(optimisticKey);
                return next;
              });
            }
            setSendStatus(
              `${isSteer ? "Steer" : isPause ? "Pause" : "Interject"} failed: ${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        };
        const previousRequest = isSteer
          ? undefined
          : queueInterjectionRequestChainRef.current.get(optimisticKey);
        const request = previousRequest
          ? previousRequest.then(runRequest, runRequest)
          : runRequest();
        if (!isSteer) {
          queueInterjectionRequestChainRef.current.set(optimisticKey, request);
          void request.finally(() => {
            if (
              queueInterjectionRequestChainRef.current.get(optimisticKey) ===
              request
            ) {
              queueInterjectionRequestChainRef.current.delete(optimisticKey);
            }
          });
        }
        return;
      }

      if (command === "agentResolveDroppedFiles") {
        window.postMessage({
          type: "agentDroppedFilesResolved",
          files: [],
        });
        return;
      }

      if (command === "agentResolveAttachmentPreviews") {
        const paths = Array.isArray(data.paths) ? data.paths : [];
        void fetch(buildApiPath("/api/attachment-previews"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${authToken}`,
          },
          body: JSON.stringify({
            paths,
            projectId:
              foreground?.project?.projectId ??
              snapshot?.session.defaultProjectId,
          }),
        })
          .then(async (response) => {
            const body = response.ok
              ? ((await response.json()) as { images?: unknown })
              : {};
            window.postMessage({
              type: "agentAttachmentPreviewsResolved",
              images: Array.isArray(body.images) ? body.images : [],
            });
          })
          .catch(() => {
            window.postMessage({
              type: "agentAttachmentPreviewsResolved",
              images: [],
            });
          });
      }
    },
  };

  const openFileHandler:
    | ((filePath: string, line?: number) => void)
    | undefined = !isAskAgentSelected
    ? (filePath, line) =>
        browserVscodeApi.postMessage({
          command: "agentOpenFile",
          path: filePath,
          line,
        })
    : product === "assistant"
      ? (filePath, line) => setViewedFile({ path: filePath, line })
      : undefined;

  // ── VS Code tabs in the shell sidebar (see workspaceTabsBridge.ts) ──
  // Workspace page role: post the tab list to the shell and act on its
  // requests. The strip stays until the shell confirms it lists the tabs,
  // so older Desktop builds and the classic per-window page keep it.
  const desktopWorkspace = workspaceOnly
    ? window.agentlinkDesktopWorkspace
    : undefined;
  const embeddedInShell =
    workspaceOnly && !externalBrowserUnavailable && window.parent !== window;
  const browserWorkspaceFrame = browserWorkspace && embeddedInShell;
  const checkForProductUpdates =
    productUpdate &&
    !productUpdate.state.candidate &&
    !productUpdateDetailsOpen ? (
      <button
        class="icon-button"
        type="button"
        disabled={
          productUpdateBusy || productUpdate.state.status === "checking"
        }
        onClick={() => void checkSelectedProductUpdate()}
      >
        Check for updates
      </button>
    ) : null;
  useEffect(() => {
    if (!browserWorkspace || !embeddedInShell) return;
    const shell = window.frameElement?.closest(".browser-shell-web");
    const host = shell?.ownerDocument.defaultView;
    if (!shell || !host) return;

    // Safe-area env values describe the top-level viewport, not the iframe.
    const sides = ["left", "right", "bottom"];
    const style = document.documentElement.style;
    const syncInsets = () => {
      const hostStyle = host.getComputedStyle(shell);
      for (const side of sides) {
        const property = `--browser-safe-area-${side}`;
        style.setProperty(property, hostStyle.getPropertyValue(property));
      }
    };
    syncInsets();
    host.addEventListener("resize", syncInsets);
    host.visualViewport?.addEventListener("resize", syncInsets);
    return () => {
      host.removeEventListener("resize", syncInsets);
      host.visualViewport?.removeEventListener("resize", syncInsets);
      for (const side of sides)
        style.removeProperty(`--browser-safe-area-${side}`);
    };
  }, [browserWorkspace, embeddedInShell]);
  const [tabsHostedByShell, setTabsHostedByShell] = useState(false);
  const workspaceTabActionRef = useRef<(action: WorkspaceTabAction) => void>(
    () => undefined,
  );
  workspaceTabActionRef.current = (action) => {
    if (action.action === "resync") {
      resyncVsCodeView();
      return;
    }
    const polledInstance = instanceOptionsRef.current.find(
      (instance) => instance.instanceId === action.instanceId,
    );
    const workspace =
      resolveInstanceChatWorkspace(
        polledInstance?.chatWorkspace,
        polledInstance?.lastSeenAt,
        snapshotCacheRef.current.get(action.instanceId),
        selectedTabIdRef.current === action.instanceId,
      ) ?? null;
    if (action.action === "select") {
      const tab =
        action.tabId && workspace
          ? workspace.tabs.find((candidate) => candidate.tabId === action.tabId)
          : undefined;
      if (workspace && tab) {
        handleLogicalTabSelect(action.instanceId, workspace, tab);
      } else {
        selectTab(action.instanceId);
      }
      return;
    }
    if (!workspace) return;
    if (action.action === "new") {
      void handleNewTab(action.instanceId, workspace);
      return;
    }
    const tab = workspace.tabs.find(
      (candidate) => candidate.tabId === action.tabId,
    );
    if (tab) void handleCloseTab(action.instanceId, workspace, tab);
  };
  useEffect(() => {
    if (!embeddedInShell) return;
    const onMessage = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        event.origin !== window.location.origin
      ) {
        return;
      }
      const data = event.data as { type?: unknown; action?: unknown } | null;
      if (data?.type === WORKSPACE_TABS_HOST_MESSAGE) {
        setTabsHostedByShell(true);
      } else if (
        data?.type === WORKSPACE_TAB_ACTION_MESSAGE &&
        isWorkspaceTabAction(data.action)
      ) {
        workspaceTabActionRef.current(data.action);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embeddedInShell]);
  useEffect(() => {
    if (!desktopWorkspace) return;
    const stopHosted = desktopWorkspace.onHosted(() =>
      setTabsHostedByShell(true),
    );
    const stopAction = desktopWorkspace.onAction((action) =>
      workspaceTabActionRef.current(action),
    );
    return () => {
      stopHosted();
      stopAction();
    };
  }, [desktopWorkspace]);
  const workspaceTabGroupsJson =
    embeddedInShell || desktopWorkspace
      ? JSON.stringify(
          instanceOptions.map((instance): WorkspaceTabGroup => {
            const instanceStatus = getInstanceStatus(instance);
            const workspace = resolveInstanceChatWorkspace(
              instance.chatWorkspace,
              instance.lastSeenAt,
              snapshotCacheRef.current.get(instance.instanceId),
              instance.instanceId === selectedInstanceId,
            );
            const tabs = workspace ? selectableLogicalTabs(workspace) : [];
            const activeInstance = instance.instanceId === selectedInstanceId;
            const disconnected = instance.disconnectedAt !== undefined;
            return {
              instanceId: instance.instanceId,
              workspaceName: instance.workspaceName,
              color: instanceGroupColor(instance.instanceId),
              statusKind: instanceStatus.kind,
              statusLabel: instanceStatus.label,
              active: activeInstance,
              disconnected,
              manageable: Boolean(workspace) && tabs.length > 0,
              pending: newTabPendingInstance === instance.instanceId,
              tabs: workspace
                ? tabs.map((tab) => {
                    const selection = logicalTabSelection(
                      instance.instanceId,
                      workspace,
                      tab,
                    );
                    const status = disconnected
                      ? instanceStatus
                      : getLogicalTabStatus(tab.status);
                    return {
                      tabId: tab.tabId,
                      label: tab.label,
                      title: tab.title ?? "Empty chat",
                      statusKind: status.kind,
                      statusLabel: status.label,
                      active: Boolean(
                        activeInstance &&
                        selection &&
                        selectedLogicalTab &&
                        logicalTabSelectionKey(selection) ===
                          logicalTabSelectionKey(selectedLogicalTab),
                      ),
                      selectable: Boolean(selection),
                      popped: tab.placement === "popped",
                    };
                  })
                : [],
            };
          }),
        )
      : "";
  useEffect(() => {
    if (!workspaceTabGroupsJson) return;
    if (desktopWorkspace) {
      desktopWorkspace.publishTabs(
        JSON.parse(workspaceTabGroupsJson) as WorkspaceTabGroup[],
      );
      return;
    }
    window.parent.postMessage(
      {
        type: WORKSPACE_TABS_MESSAGE,
        groups: JSON.parse(workspaceTabGroupsJson) as WorkspaceTabGroup[],
      },
      window.location.origin,
    );
  }, [workspaceTabGroupsJson, desktopWorkspace]);

  // Shell role: list the workspace page's tabs in the sidebar.
  const workspaceFrameRef = useRef<HTMLIFrameElement>(null);
  const [hostedWorkspaceTabs, setHostedWorkspaceTabs] = useState<
    WorkspaceTabGroup[] | null
  >(null);
  useEffect(
    () => desktopShell?.onRemoteTabs?.(setHostedWorkspaceTabs),
    [desktopShell],
  );
  useEffect(() => {
    if (!browserShell) return;
    const onMessage = (event: MessageEvent) => {
      const frame = workspaceFrameRef.current?.contentWindow;
      if (
        !frame ||
        event.source !== frame ||
        event.origin !== window.location.origin
      ) {
        return;
      }
      const data = event.data as { type?: unknown; groups?: unknown } | null;
      if (data?.type === WORKSPACE_MAIN_INTERACTION_MESSAGE) {
        if (window.innerWidth <= 720) {
          setDesktopSidebarOpen(false);
        }
        return;
      }
      if (
        data?.type !== WORKSPACE_TABS_MESSAGE ||
        !isWorkspaceTabGroups(data.groups)
      )
        return;
      setHostedWorkspaceTabs(data.groups as WorkspaceTabGroup[]);
      frame.postMessage(
        { type: WORKSPACE_TABS_HOST_MESSAGE },
        window.location.origin,
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [browserShell]);
  const sendWorkspaceTabAction = (action: WorkspaceTabAction): void => {
    if (desktopShell?.sendRemoteTabAction) {
      desktopShell.sendRemoteTabAction(action);
    } else {
      workspaceFrameRef.current?.contentWindow?.postMessage(
        { type: WORKSPACE_TAB_ACTION_MESSAGE, action },
        window.location.origin,
      );
    }
    // The sidebar overlays the chat on small screens; get out of the way.
    if (action.action === "select" && window.innerWidth <= 720) {
      setDesktopSidebarOpen(false);
    }
  };

  quickAskSubmissionHandlerRef.current = (submission) => {
    selectSurfaceMode("ask");
    const started = startAskAgentSession();
    void started.ready.then(() => setPendingQuickAskSend(submission));
  };

  if (quickAsk) {
    const submitQuickAsk = (
      text: string,
      _attachments: string[],
      displayText?: string,
      slashCommandLabel?: string,
      media?: ComposerMedia[],
    ): void => {
      void (async () => {
        // Model changes made in the panel must land before the main window
        // creates the new chat, since new chats inherit the Ask Agent model.
        const pendingModelSelection = pendingModelSelectionRef.current;
        if (pendingModelSelection && !(await pendingModelSelection)) return;
        desktopShell?.submitQuickAsk?.({
          text,
          ...(displayText !== undefined ? { displayText } : {}),
          ...(slashCommandLabel ? { slashCommandLabel } : {}),
          ...(media && media.length > 0 ? { media } : {}),
        });
      })();
    };
    return (
      <div
        class="browser-shell browser-shell-consumer browser-shell-desktop quick-ask-panel"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            desktopShell?.dismissQuickAsk?.();
          }
        }}
      >
        <div class="browser-chat-composer">
          <InputArea
            onSend={submitQuickAsk}
            placeholder={productCopy.placeholder}
            onStop={() => undefined}
            streaming={false}
            submitOnEnter={true}
            reasoningEffort={effectiveReasoningEffort}
            onSetReasoningEffort={handleSetReasoningEffort}
            onExportTranscript={() => undefined}
            hasMessages={false}
            vscodeApi={browserVscodeApi}
            injection={null}
            onInjectionConsumed={() => undefined}
            modes={[]}
            currentMode="ask"
            currentModel={foreground?.model ?? "ask-agent-unavailable"}
            availableModels={composerModels}
            onSelectModel={handleSelectModel}
            allowAttachments={false}
            allowMediaPaste={true}
            allowUriAttachments={false}
            allowThinkingToggle={true}
            allowExportTranscript={false}
            allowFileMentions={false}
            voiceInput={voiceInput}
            onComposerEvent={(event, fields) =>
              logAskAgentBrowserEvent(`quick-ask.composer.${event}`, fields)
            }
          />
        </div>
      </div>
    );
  }

  // Linux Desktop windows keep the window manager's title bar, so the header
  // needs no room for macOS traffic lights.
  const desktopPlatform = window.agentlinkDesktopShell?.platform;
  const desktopFramed =
    consumerShell && !!desktopPlatform && desktopPlatform !== "darwin";

  return (
    <div
      class={`browser-shell${isAskAgentSelected ? " browser-shell-consumer" : ""}${consumerShell ? " browser-shell-desktop" : ""}${browserShell ? " browser-shell-web" : ""}${browserWorkspace && embeddedInShell ? " browser-shell-workspace-frame" : ""}${consumerShell && desktopSidebarOpen ? " desktop-sidebar-open" : ""}${product === "assistant" || desktopAssistantSelected ? " assistant-product" : ""}${assistantDrawsSidebar ? " desktop-assistant-embedded" : ""}${desktopEmbed ? " desktop-embedded" : ""}${desktopFramed ? " desktop-framed" : ""}`}
      style={
        desktopEmbed &&
        (embedSidebarWidth !== undefined || embedOffsetTop !== undefined)
          ? ({
              ...(embedSidebarWidth !== undefined
                ? { "--desktop-sidebar-user-width": `${embedSidebarWidth}px` }
                : {}),
              ...(embedOffsetTop !== undefined
                ? { "--desktop-embed-offset-top": `${embedOffsetTop}px` }
                : {}),
            } as unknown as CSSProperties)
          : undefined
      }
    >
      {viewedFile && (
        <BrowserFileViewer
          key={`${viewedFile.path}:${viewedFile.line ?? ""}`}
          path={viewedFile.path}
          line={viewedFile.line}
          theme={snapshot?.theme ?? initialTheme}
          onClose={closeViewedFile}
        />
      )}
      {!workspaceOnly && (
        <header class="browser-header">
          {consumerShell && (
            <button
              class="icon-button desktop-sidebar-toggle"
              type="button"
              aria-label={desktopSidebarOpen ? "Hide sidebar" : "Show sidebar"}
              aria-expanded={desktopSidebarOpen}
              aria-controls="desktop-sidebar"
              title={desktopSidebarOpen ? "Hide sidebar" : "Show sidebar"}
              onClick={() => setDesktopSidebarOpen((open) => !open)}
            >
              <i
                class="codicon codicon-layout-sidebar-left"
                aria-hidden="true"
              />
            </button>
          )}
          <div class="browser-title">
            {consumerShell && (
              <LiveLinkIndicator
                motion="static"
                className="desktop-brand-logo"
              />
            )}
            {isAskAgentSelected && !consumerShell && (
              <span class="consumer-brand-mark" aria-hidden="true" />
            )}
            <span>
              {isAskAgentSelected
                ? desktopAssistantSelected
                  ? PRODUCT_COPY.assistant.name
                  : productCopy.name
                : "AgentLink Remote"}
            </span>
            {isAskAgentSelected && !consumerShell && (
              <span class="consumer-brand-mode">Ask</span>
            )}
          </div>
          <div class="browser-status-group">
            <span class="browser-status">{status}</span>
            {sendStatus && (
              <span class="browser-status-detail">{sendStatus}</span>
            )}
            {modeStatus && (
              <span class="browser-status-detail">{modeStatus}</span>
            )}
            {notificationStatus && (
              <span class="browser-status-detail">{notificationStatus}</span>
            )}
          </div>
          {consumerShell && desktopShell && (
            <div class="desktop-header-actions" aria-label="Desktop updates">
              <ReleaseUpdateIndicator
                state={desktopProductUpdate}
                label="Desktop update"
                installState={desktopInstallState}
                onInstall={
                  !desktopProductUpdate?.identity.development &&
                  desktopShell.installReleaseUpdate
                    ? () => {
                        void desktopShell
                          .installReleaseUpdate?.()
                          .then(setDesktopInstallState)
                          .catch(() => undefined);
                      }
                    : undefined
                }
                onRestart={
                  desktopShell.restartForReleaseUpdate
                    ? () => {
                        void desktopShell
                          .restartForReleaseUpdate?.()
                          .then(setDesktopInstallState)
                          .catch(() => undefined);
                      }
                    : undefined
                }
                showDetails={desktopProductUpdateDetailsOpen}
                onClose={() => setDesktopProductUpdateDetailsOpen(false)}
                onCheck={() => {
                  setDesktopProductUpdateDetailsOpen(true);
                  void desktopShell
                    .checkForReleaseUpdate?.()
                    .then(setDesktopProductUpdate)
                    .catch(() => undefined);
                }}
                onDismiss={() => {
                  void desktopShell
                    .dismissReleaseUpdate?.()
                    .then(setDesktopProductUpdate)
                    .catch(() => undefined);
                }}
                onOpenLink={(url) => {
                  try {
                    const parsed = new URL(url);
                    if (
                      parsed.protocol === "https:" &&
                      parsed.hostname === "github.com" &&
                      parsed.pathname.startsWith("/reefbarman/agentlink/")
                    ) {
                      window.open(parsed.href, "_blank", "noopener,noreferrer");
                    }
                  } catch {
                    // Only validated release links are actionable.
                  }
                }}
              />
            </div>
          )}
          {desktopRemoteSelected && browserShell && (
            <div class="desktop-header-actions">
              <span>VS Code</span>
              <button
                class="icon-button"
                type="button"
                title="Resync with VS Code"
                aria-label="Resync with VS Code"
                onClick={() =>
                  sendWorkspaceTabAction({
                    action: "resync",
                    instanceId:
                      hostedWorkspaceTabs?.find((group) => group.active)
                        ?.instanceId ?? "",
                  })
                }
              >
                <i class="codicon codicon-sync" aria-hidden="true" />
              </button>
            </div>
          )}
          {!consumerShell && !isAskAgentSelected && !askAgentOnly && (
            <button
              class="icon-button"
              type="button"
              title="Resync with VS Code"
              aria-label="Resync with VS Code"
              onClick={resyncVsCodeView}
            >
              <i class="codicon codicon-sync" aria-hidden="true" />
            </button>
          )}
          {desktopRemoteSelected && !browserShell && (
            <div class="desktop-header-actions">
              <button
                class="icon-button"
                type="button"
                title={
                  desktopMode === "assistant"
                    ? "Reload Assistant"
                    : "Reconnect to VS Code"
                }
                aria-label={
                  desktopMode === "assistant"
                    ? "Reload Assistant"
                    : "Reconnect to VS Code"
                }
                onClick={() =>
                  desktopMode === "assistant"
                    ? window.agentlinkDesktopShell?.retryAssistant?.()
                    : window.agentlinkDesktopShell?.retryRemote()
                }
              >
                <i class="codicon codicon-refresh" aria-hidden="true" />
              </button>
            </div>
          )}
          {consumerShell && !desktopRemoteSelected && (
            <div class="desktop-header-actions" aria-label="Chat actions">
              {foreground?.restoringSession && (
                <span class="session-restore-status" role="status">
                  Loading last session…
                </span>
              )}
              {!desktopSidebarOpen && (
                <button
                  class="icon-button"
                  type="button"
                  title="New chat"
                  aria-label="New chat"
                  onClick={handleNewSession}
                >
                  <i class="codicon codicon-new-file" aria-hidden="true" />
                </button>
              )}
              <DesktopMoreActions>
                {!quickAsk && desktopShell?.openMcpManager && (
                  <button
                    class="desktop-more-item"
                    type="button"
                    title="MCP"
                    onClick={() =>
                      desktopShell.openMcpManager?.({
                        view: "status",
                        action: "open",
                      })
                    }
                  >
                    <i class="codicon codicon-plug" aria-hidden="true" />
                    MCP
                  </button>
                )}
                <button
                  class={`desktop-more-item${showAskAgentMemory ? " active" : ""}`}
                  type="button"
                  title="Memory"
                  aria-label="Memory"
                  aria-pressed={showAskAgentMemory}
                  onClick={handleShowAskAgentMemory}
                >
                  <i class="codicon codicon-archive" aria-hidden="true" />
                  Memory
                </button>
                <button
                  class={`desktop-more-item${showAskAgentReadGrants ? " active" : ""}`}
                  type="button"
                  title="Manage access"
                  aria-pressed={showAskAgentReadGrants}
                  onClick={() => setShowAskAgentReadGrants((value) => !value)}
                >
                  <i class="codicon codicon-folder-opened" aria-hidden="true" />
                  Manage access…
                </button>
                <button
                  class={`desktop-more-item${showAskAgentHandoff ? " active" : ""}`}
                  type="button"
                  title="Continue in VS Code"
                  aria-label="Continue in VS Code"
                  aria-pressed={showAskAgentHandoff}
                  onClick={() => {
                    setShowAskAgentHandoff((value) => !value);
                    if (!askAgentHandoffTargetId)
                      setAskAgentHandoffTargetId(
                        askAgentHandoffTargets[0]?.instanceId ?? "",
                      );
                  }}
                >
                  <i
                    class="codicon codicon-git-pull-request-go-to-changes"
                    aria-hidden="true"
                  />
                  Continue in VS Code
                </button>
                {!desktopSidebarOpen && (
                  <button
                    class={`desktop-more-item${showHistory ? " active" : ""}`}
                    type="button"
                    title="Manage chats"
                    aria-label="Manage chats"
                    aria-pressed={showHistory}
                    onClick={handleShowHistory}
                  >
                    <i class="codicon codicon-history" aria-hidden="true" />
                    Manage chats
                  </button>
                )}
                {desktopShell?.openSettings && (
                  <button
                    class="desktop-more-item"
                    type="button"
                    title="Settings"
                    onClick={() => desktopShell.openSettings?.()}
                  >
                    <i
                      class="codicon codicon-settings-gear"
                      aria-hidden="true"
                    />
                    Settings…
                  </button>
                )}
                {desktopShell?.checkForReleaseUpdate &&
                  desktopProductUpdate && (
                    <button
                      class="desktop-more-item"
                      type="button"
                      title="Check for updates"
                      disabled={desktopProductUpdate.status === "checking"}
                      onClick={() => {
                        setDesktopProductUpdateDetailsOpen(true);
                        void desktopShell
                          .checkForReleaseUpdate?.()
                          .then(setDesktopProductUpdate)
                          .catch(() => undefined);
                      }}
                    >
                      <i class="codicon codicon-refresh" aria-hidden="true" />
                      Check for updates…
                    </button>
                  )}
              </DesktopMoreActions>
            </div>
          )}
          {!askAgentOnly && (
            <button
              aria-label="Open browser settings"
              class="icon-button browser-header-settings"
              onClick={() => setNotificationSettingsOpen(true)}
              title="Browser settings"
              type="button"
            >
              <i aria-hidden="true" class="codicon codicon-settings-gear" />
            </button>
          )}
        </header>
      )}

      {!askAgentOnly && !workspaceOnly && notificationPromptOpen && (
        <div class="browser-notification-prompt" role="status">
          <div>
            <strong>Stay informed while AgentLink works</strong>
            <span>
              {notificationsAvailable()
                ? "Enable browser notifications for questions, approvals, and optional task updates."
                : "Browser notifications need HTTPS or a localhost gateway URL. You can still review the setting now."}
            </span>
          </div>
          <div class="browser-notification-prompt-actions">
            <button
              class="secondary"
              onClick={dismissBrowserNotificationPrompt}
              type="button"
            >
              Not now
            </button>
            {notificationsAvailable() ? (
              <button
                onClick={() => void enableBrowserNotifications()}
                type="button"
              >
                Enable notifications
              </button>
            ) : (
              <button
                onClick={() => setNotificationSettingsOpen(true)}
                type="button"
              >
                Review settings
              </button>
            )}
          </div>
        </div>
      )}

      {!askAgentOnly && notificationSettingsOpen && (
        <div
          class="browser-notification-settings-backdrop"
          onClick={() => setNotificationSettingsOpen(false)}
          role="presentation"
        >
          <section
            aria-describedby="browser-notification-settings-description"
            aria-labelledby="browser-notification-settings-title"
            aria-modal="true"
            class="browser-notification-settings"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
          >
            <div class="browser-notification-settings-header">
              <div>
                <h2 id="browser-notification-settings-title">
                  Browser settings
                </h2>
                <p id="browser-notification-settings-description">
                  Configure how this browser gateway gets your attention.
                </p>
              </div>
              <button
                aria-label="Close browser settings"
                class="browser-notification-settings-close secondary"
                onClick={() => setNotificationSettingsOpen(false)}
                type="button"
              >
                <i aria-hidden="true" class="codicon codicon-close" />
              </button>
            </div>
            <label class="browser-notification-settings-field">
              <span>Notifications</span>
              <select
                aria-label="Browser notification preference"
                onChange={(event) =>
                  setBrowserNotificationPreference(
                    (event.target as HTMLSelectElement)
                      .value as BrowserGatewayNotificationPreference,
                  )
                }
                value={notificationPreference}
              >
                <option value="off">Off</option>
                <option value="attention">Needs attention</option>
                <option value="all">All updates</option>
              </select>
              <small>
                Needs attention alerts for questions and approvals. All updates
                also includes task status and background updates.
              </small>
            </label>
            {notificationPermission !== "granted" && (
              <div class="browser-notification-settings-permission">
                <span>
                  {!notificationsAvailable()
                    ? "Notifications require HTTPS or a localhost gateway URL."
                    : notificationPermission === "denied"
                      ? "Notifications are blocked in this browser. Update browser permissions to enable them."
                      : "Allow this browser to show AgentLink notifications."}
                </span>
                {notificationsAvailable() &&
                  notificationPermission !== "denied" && (
                    <button
                      onClick={() => void enableBrowserNotifications()}
                      type="button"
                    >
                      Enable notifications
                    </button>
                  )}
              </div>
            )}
            {notificationPermission === "granted" && (
              <p class="browser-notification-settings-enabled">
                <i aria-hidden="true" class="codicon codicon-check" /> Browser
                notifications are enabled.
              </p>
            )}
          </section>
        </div>
      )}

      {!consumerShell && !tabsHostedByShell && (
        <div
          class="browser-instance-tabs"
          role="tablist"
          aria-label="Instances"
        >
          {!workspaceOnly && (
            <button
              key={BROWSER_GATEWAY_ASK_AGENT_TAB_ID}
              aria-controls="browser-instance-panel"
              aria-selected={isAskAgentSelected}
              class={`instance-tab instance-tab-idle instance-tab-pinned${isAskAgentSelected ? " active" : ""}`}
              id={`instance-tab-${BROWSER_GATEWAY_ASK_AGENT_TAB_ID}`}
              onClick={() => selectTab(BROWSER_GATEWAY_ASK_AGENT_TAB_ID)}
              role="tab"
              title="Projectless browser Ask Agent"
              type="button"
            >
              <span class="instance-tab-main">
                <i class="codicon codicon-comment-discussion" />
                <span class="instance-tab-name">
                  {BROWSER_GATEWAY_ASK_AGENT_TAB_TITLE}
                </span>
              </span>
              <span class="instance-tab-status">
                <i class="codicon codicon-circle-filled" />
                <span>Ask</span>
              </span>
            </button>
          )}
          {workspaceOnly && instanceOptions.length === 0 && (
            <span class="desktop-workspace-empty">
              Open a VS Code window with AgentLink to connect.
            </span>
          )}
          {instanceOptions.map((instance) => {
            const instanceStatus = getInstanceStatus(instance);
            const workspace = resolveInstanceChatWorkspace(
              instance.chatWorkspace,
              instance.lastSeenAt,
              snapshotCacheRef.current.get(instance.instanceId),
              instance.instanceId === selectedInstanceId,
            );
            const tabs = workspace ? selectableLogicalTabs(workspace) : [];
            const activeInstance = instance.instanceId === selectedInstanceId;
            if (!workspace || tabs.length === 0) {
              return (
                <button
                  key={instance.instanceId}
                  aria-controls="browser-instance-panel"
                  aria-selected={activeInstance}
                  class={`instance-tab instance-tab-${instanceStatus.kind}${activeInstance ? " active" : ""}`}
                  id={`instance-tab-${instance.instanceId}`}
                  onClick={() => selectTab(instance.instanceId)}
                  onPointerCancel={(e) =>
                    handleInstancePointerCancel(e as unknown as PointerEvent)
                  }
                  onPointerDown={(e) =>
                    handleInstancePointerDown(
                      e as unknown as PointerEvent,
                      instance.instanceId,
                    )
                  }
                  onPointerUp={(e) =>
                    handleInstancePointerUp(
                      e as unknown as PointerEvent,
                      instance.instanceId,
                    )
                  }
                  role="tab"
                  title={`${instance.workspaceName} · ${instanceStatus.label}${instanceStatus.detail ? ` · ${instanceStatus.detail}` : ""}`}
                  type="button"
                >
                  <span class="instance-tab-main">
                    <i class="codicon codicon-window" />
                    <span class="instance-tab-name">
                      {instance.workspaceName}
                    </span>
                  </span>
                  <span class="instance-tab-status">
                    <i
                      class={`codicon codicon-${getInstanceStatusIcon(instanceStatus.kind)}${instanceStatus.kind === "working" ? " codicon-modifier-spin" : ""}`}
                    />
                    <span>{instanceStatus.label}</span>
                  </span>
                </button>
              );
            }
            const groupColor = instanceGroupColor(instance.instanceId);
            return (
              <Fragment key={instance.instanceId}>
                {tabs.map((tab, tabIndex) => {
                  const selection = logicalTabSelection(
                    instance.instanceId,
                    workspace,
                    tab,
                  );
                  const active = Boolean(
                    activeInstance &&
                    selection &&
                    selectedLogicalTab &&
                    logicalTabSelectionKey(selection) ===
                      logicalTabSelectionKey(selectedLogicalTab),
                  );
                  const tabStatus =
                    instance.disconnectedAt === undefined
                      ? getLogicalTabStatus(tab.status)
                      : instanceStatus;
                  const groupPosition = tabIndex === 0 ? "start" : "middle";
                  return (
                    <Fragment key={`${instance.instanceId}:${tab.tabId}`}>
                      <button
                        aria-controls="browser-instance-panel"
                        aria-label={`${tab.label} · ${tab.title ?? "Empty chat"} · ${instance.workspaceName} · ${tab.placement === "popped" ? "Popped out" : "Docked"} · ${tabStatus.label}`}
                        aria-selected={active}
                        class={`instance-tab logical-tab logical-tab-group-${groupPosition} instance-tab-${tabStatus.kind}${active ? " active" : ""}`}
                        disabled={!selection}
                        id={logicalTabDomId(instance.instanceId, tab.tabId)}
                        onClick={() =>
                          handleLogicalTabSelect(
                            instance.instanceId,
                            workspace,
                            tab,
                          )
                        }
                        role="tab"
                        style={
                          {
                            "--instance-group-color": groupColor,
                          } as unknown as CSSProperties
                        }
                        title={`${instance.workspaceName} · ${tab.label} · ${tab.title ?? "Empty chat"} · ${tab.placement} · ${tabStatus.label}`}
                        type="button"
                      >
                        <span class="instance-tab-main">
                          <span class="logical-tab-label">{tab.label}</span>
                          <span class="instance-tab-name">
                            {tab.title ?? "Empty chat"}
                          </span>
                          {tab.placement === "popped" && (
                            <i
                              aria-label="Popped out"
                              class="codicon codicon-opened-editors"
                            />
                          )}
                        </span>
                        <span class="instance-tab-status">
                          <i
                            class={`codicon codicon-${instance.disconnectedAt !== undefined ? "debug-disconnect" : tabStatus.kind === "idle" ? "check" : getInstanceStatusIcon(tabStatus.kind)}${tabStatus.kind === "working" ? " codicon-modifier-spin" : ""}`}
                          />
                          <span>{tabStatus.label}</span>
                        </span>
                      </button>
                      {active && (
                        <button
                          class="instance-tab logical-tab logical-tab-group-middle logical-tab-close"
                          type="button"
                          aria-label={`Close ${tab.label} · ${tab.title ?? "Empty chat"}`}
                          title="Close tab"
                          disabled={
                            instance.disconnectedAt !== undefined ||
                            newTabPendingInstance !== null
                          }
                          onClick={() =>
                            void handleCloseTab(
                              instance.instanceId,
                              workspace,
                              tab,
                            )
                          }
                          style={
                            {
                              "--instance-group-color": groupColor,
                            } as unknown as CSSProperties
                          }
                        >
                          <i aria-hidden="true" class="codicon codicon-close" />
                        </button>
                      )}
                    </Fragment>
                  );
                })}
                <button
                  class="instance-tab logical-tab logical-tab-group-end logical-tab-new"
                  type="button"
                  aria-label={`New tab in ${instance.workspaceName}`}
                  title={`New tab in ${instance.workspaceName} (keeps VS Code focus unchanged)`}
                  disabled={
                    instance.disconnectedAt !== undefined ||
                    newTabPendingInstance !== null
                  }
                  onClick={() =>
                    void handleNewTab(instance.instanceId, workspace)
                  }
                  style={
                    {
                      "--instance-group-color": groupColor,
                    } as unknown as CSSProperties
                  }
                >
                  <i
                    aria-hidden="true"
                    class={`codicon codicon-${newTabPendingInstance === instance.instanceId ? "loading codicon-modifier-spin" : "add"}`}
                  />
                </button>
              </Fragment>
            );
          })}
        </div>
      )}
      {!consumerShell && newTabError && <div role="alert">{newTabError}</div>}

      {/** Shared sendability rule: text or other attached content. */}

      <main
        ref={browserLayoutRef}
        onClickCapture={() => {
          if (browserWorkspaceFrame) {
            window.parent.postMessage(
              { type: WORKSPACE_MAIN_INTERACTION_MESSAGE },
              window.location.origin,
            );
          }
        }}
        aria-label={
          consumerShell
            ? desktopRemoteSelected
              ? desktopMode === "assistant"
                ? "AgentLink Assistant"
                : "VS Code"
              : "Ask Agent"
            : undefined
        }
        aria-labelledby={
          consumerShell
            ? undefined
            : selectedLogicalTab
              ? logicalTabDomId(
                  selectedLogicalTab.instanceId,
                  selectedLogicalTab.tabId,
                )
              : `instance-tab-${selectedTabId}`
        }
        class={`browser-layout${sidePaneResizing ? " browser-layout-resizing" : ""}${!reviewPaneVisible ? " browser-layout-chat-only" : ""}`}
        id="browser-instance-panel"
        // Preact 11 limits <main> to role="main"; this element intentionally
        // overrides it as a region or tab panel.
        role={(consumerShell ? "region" : "tabpanel") as unknown as "main"}
        style={
          {
            "--browser-side-width": `${sidePanePercent}%`,
          } as unknown as CSSProperties
        }
      >
        {reviewPaneVisible && (
          <>
            <section class="browser-side browser-side-top">
              <PaneCard fill className="review-pane-card">
                <div class="pane-body review-pane-body">
                  {mobileLayout ? null : reviewPaneContent}
                </div>
              </PaneCard>
            </section>

            <div
              aria-label="Resize chat and review panes"
              aria-orientation="vertical"
              aria-valuemax={MAX_SIDE_PANE_PERCENT}
              aria-valuemin={MIN_SIDE_PANE_PERCENT}
              aria-valuenow={Math.round(sidePanePercent)}
              class="browser-column-resize-handle"
              onKeyDown={(e) =>
                handleSidePaneResizeKeyDown(e as unknown as KeyboardEvent)
              }
              onMouseDown={(e) =>
                handleSidePaneResizeStart(e as unknown as MouseEvent)
              }
              role="separator"
              tabIndex={0}
              title="Drag to resize chat and review panes"
            />
          </>
        )}

        {consumerShell && desktopSidebarOpen && !assistantDrawsSidebar && (
          <DesktopSidebar
            sessions={sessionHistory}
            onMarkAllRead={
              product === "assistant" ? markAllChatsRead : undefined
            }
            currentSessionId={foreground?.sessionId ?? null}
            onSelect={handleLoadSession}
            onNew={handleNewSession}
            onManage={handleShowHistory}
            mode={desktopMode}
            onModeChange={
              desktopEmbed
                ? (mode) => {
                    if (mode !== "assistant") desktopEmbed.showView(mode);
                  }
                : desktopModesAvailable
                  ? selectSurfaceMode
                  : undefined
            }
            activeView={desktopEmbed ? "assistant" : desktopMode}
            resizable={!desktopEmbed}
            assistantMode={desktopAssistantAvailable || Boolean(desktopEmbed)}
            assistantUnread={
              // Inside the Assistant, its own inbox; in the desktop shell,
              // the count the hidden Assistant page reported.
              desktopEmbed ? assistantInboxUnread : desktopAssistant?.unread
            }
            assistantLoading={
              !desktopEmbed && desktopAssistant?.status === "connecting"
            }
            assistantLink={
              browserShell && product !== "assistant" ? (
                <AssistantLauncher />
              ) : undefined
            }
            vscodeContent={
              hostedWorkspaceTabs ? (
                <WorkspaceTabList
                  groups={hostedWorkspaceTabs}
                  onAction={sendWorkspaceTabAction}
                />
              ) : undefined
            }
            header={
              product === "assistant" ? (
                <>
                  <AssistantProjectSwitcher reloadPage={reloadPage} />
                  <AssistantHub
                    inboxUnread={snapshot?.assistant?.inboxUnread}
                    revision={snapshot?.assistant?.revision}
                    maintenance={snapshot?.assistant?.maintenance}
                    version={snapshot?.assistant?.version}
                    loadSession={(sessionId) => handleLoadSession(sessionId)}
                    reloadPage={reloadPage}
                  />
                </>
              ) : undefined
            }
          />
        )}
        {desktopModesAvailable && !browserShell && (
          <DesktopRemotePane mode={desktopMode} assistant={desktopAssistant} />
        )}
        {browserShell && browserWorkspaceMounted && (
          <iframe
            ref={workspaceFrameRef}
            class="browser-workspace-frame"
            title="VS Code workspaces"
            src="/?browserWorkspace=1"
            hidden={desktopMode !== "vscode"}
          />
        )}
        <section
          class="browser-main"
          style={desktopRemoteSelected ? { display: "none" } : undefined}
          onClickCapture={() => {
            if (
              browserShell &&
              desktopSidebarOpen &&
              window.innerWidth <= 720
            ) {
              setDesktopSidebarOpen(false);
            }
          }}
        >
          <PaneCard fill className="chat-pane-card">
            <div
              class={`pane-body browser-chat-pane chat-container${composerCollapsed ? " browser-chat-composer-collapsed-pane" : ""}`}
            >
              {transcriptView?.visible && (
                <BrowserBackgroundTranscript
                  task={transcriptView.task}
                  sessionId={transcriptView.sessionId}
                  messages={transcriptView.messages}
                  streaming={background.some(
                    (session) =>
                      session.id === transcriptView.sessionId &&
                      (session.status === "streaming" ||
                        session.status === "tool_executing" ||
                        session.status === "awaiting_approval"),
                  )}
                  runtimeStatus={background.find(
                    (session) => session.id === transcriptView.sessionId,
                  )}
                  sessions={background}
                  workspaceActionsEnabled={!isAskAgentSelected}
                  fleetActionsEnabled={!isAskAgentSelected || assistantFleet}
                  onOpenFile={(filePath, line) =>
                    openFileHandler?.(filePath, line)
                  }
                  onOpenImageInEditor={(image) =>
                    browserVscodeApi.postMessage({
                      command: "agentOpenImageInEditor",
                      ...image,
                    })
                  }
                  onRetry={() =>
                    handleBackgroundAction("retry", transcriptView.sessionId)
                  }
                  onSignIn={() => handleSignIn("codex")}
                  onSignInAnotherAccount={() =>
                    setModeStatus(
                      "Use VS Code account controls to sign in with another account.",
                    )
                  }
                  onStopBackground={handleStopBackground}
                  onOpenTranscript={handleOpenBgTranscript}
                  onClose={() =>
                    setTranscriptView((current) =>
                      current ? { ...current, visible: false } : current,
                    )
                  }
                />
              )}
              {!consumerShell && (
                <ChatHeader
                  restoringSession={foreground?.restoringSession}
                  showHistory={showHistory}
                  onNewSession={handleNewSession}
                  onShowHistory={handleShowHistory}
                  extraActions={
                    browserWorkspaceFrame
                      ? checkForProductUpdates
                      : isAskAgentSelected && (
                          <>
                            <button
                              class={`icon-button${showAskAgentMemory ? " active" : ""}`}
                              onClick={handleShowAskAgentMemory}
                              title="Ask Agent Memory"
                              type="button"
                            >
                              <i class="codicon codicon-archive" />
                              {askAgentMemory &&
                                askAgentMemory.totalSummaryCount > 0 && (
                                  <span class="memory-count-badge">
                                    {askAgentMemory.totalSummaryCount}
                                  </span>
                                )}
                            </button>
                            <button
                              class={`icon-button${showAskAgentReadGrants ? " active" : ""}`}
                              onClick={() =>
                                setShowAskAgentReadGrants((value) => !value)
                              }
                              title="Manage access"
                              type="button"
                            >
                              <i class="codicon codicon-folder-opened" />
                              {askAgentReadGrants.length > 0 && (
                                <span class="memory-count-badge">
                                  {askAgentReadGrants.length}
                                </span>
                              )}
                            </button>
                            <button
                              class={`icon-button${showAskAgentHandoff ? " active" : ""}`}
                              onClick={() => {
                                setShowAskAgentHandoff((value) => !value);
                                if (!askAgentHandoffTargetId) {
                                  setAskAgentHandoffTargetId(
                                    askAgentHandoffTargets[0]?.instanceId ?? "",
                                  );
                                }
                              }}
                              title="Handoff to VS Code project session"
                              type="button"
                            >
                              <i class="codicon codicon-git-pull-request-go-to-changes" />
                            </button>
                          </>
                        )
                  }
                />
              )}
              {productUpdate &&
                !consumerShell &&
                (!productUpdate.state.candidate && !productUpdateDetailsOpen ? (
                  !browserWorkspaceFrame && checkForProductUpdates
                ) : (
                  <ReleaseUpdateIndicator
                    state={productUpdate.state}
                    label={`${productUpdate.state.identity.product === "vscode" ? "VS Code" : productUpdate.state.identity.product === "desktop" ? "Desktop" : "CLI"} update`}
                    showDetails={productUpdateDetailsOpen}
                    onClose={() => setProductUpdateDetailsOpen(false)}
                    onCheck={() => void checkSelectedProductUpdate()}
                    onDismiss={() => {
                      const candidate = productUpdate.state.candidate;
                      if (!candidate) return;
                      const key = `agentlink.browserGateway.productUpdateDismissed:${productUpdate.hostId}:${productUpdate.state.identity.product}:${candidate.channel}:${candidate.version}`;
                      try {
                        window.localStorage.setItem(key, "1");
                      } catch {
                        // Browser-local dismissal is optional without storage.
                      }
                      const hostId = productUpdate.hostId;
                      const generationId = productUpdate.generationId;
                      setProductUpdate((current) =>
                        current?.hostId === hostId &&
                        current.generationId === generationId
                          ? {
                              ...current,
                              state: {
                                ...current.state,
                                dismissedVersion: candidate.version,
                              },
                            }
                          : current,
                      );
                    }}
                    onOpenLink={(url) => {
                      try {
                        const parsed = new URL(url);
                        if (
                          parsed.protocol === "https:" &&
                          parsed.hostname === "github.com" &&
                          parsed.pathname.startsWith("/reefbarman/agentlink/")
                        ) {
                          window.open(
                            parsed.href,
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }
                      } catch {
                        // Only validated release links are actionable.
                      }
                    }}
                  />
                ))}
              {showAskAgentMemory && (
                <section
                  aria-label="Ask Agent memory"
                  class="ask-agent-memory-panel"
                >
                  <div class="ask-agent-memory-panel-header">
                    <div>
                      <strong>Ask Agent memory</strong>
                      <span>
                        Derived conversation summaries and durable low-authority
                        memory are stored and managed separately.
                      </span>
                    </div>
                    <button
                      class="icon-button"
                      onClick={() => {
                        setShowAskAgentMemory(false);
                        setAskAgentMemoryClearConfirmation("idle");
                      }}
                      title="Close Ask Agent memory"
                      type="button"
                    >
                      <i class="codicon codicon-close" />
                    </button>
                  </div>
                  <div class="ask-agent-memory-panel-header">
                    <div>
                      <strong>Derived Ask Agent memory</strong>
                      <span>
                        Local summaries used for recall. Raw transcripts and
                        durable memory are separate.
                      </span>
                    </div>
                  </div>
                  {askAgentMemoryError && (
                    <div class="session-history-error" role="alert">
                      <i class="codicon codicon-warning" />
                      <span>{askAgentMemoryError}</span>
                    </div>
                  )}
                  <div class="ask-agent-memory-stats" role="status">
                    <div>
                      <span>Session summaries</span>
                      <strong>
                        {askAgentMemory?.sessionSummaryCount ?? "—"}
                      </strong>
                    </div>
                    <div>
                      <span>Turn summaries</span>
                      <strong>
                        {askAgentMemory?.chunkSummaryCount ?? "—"}
                      </strong>
                    </div>
                    <div>
                      <span>Last updated</span>
                      <strong>
                        {askAgentMemory?.lastUpdatedAt
                          ? formatTimestamp(askAgentMemory.lastUpdatedAt)
                          : "Never"}
                      </strong>
                    </div>
                  </div>
                  {askAgentMemory?.recentSessions.length ? (
                    <div class="ask-agent-memory-recent">
                      <span class="review-section-label">Recent summaries</span>
                      <ul>
                        {askAgentMemory.recentSessions.map((session) => (
                          <li key={session.sessionId}>
                            <span>{session.title}</span>
                            <small>
                              {session.messageCount} messages ·{" "}
                              {formatTimestamp(session.updatedAt)}
                            </small>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p class="ask-agent-memory-empty">
                      No derived memory summaries yet.
                    </p>
                  )}
                  <div class="ask-agent-memory-actions">
                    <button
                      class="secondary"
                      disabled={askAgentMemoryPending}
                      onClick={() => void fetchAskAgentMemory()}
                      type="button"
                    >
                      Refresh summaries
                    </button>
                    {askAgentMemoryClearConfirmation === "confirming" ? (
                      <>
                        <span role="status">
                          Clear derived summaries only? Raw transcripts and
                          durable memory will remain.
                        </span>
                        <button
                          disabled={askAgentMemoryPending}
                          onClick={() => void clearAskAgentMemory()}
                          type="button"
                        >
                          Confirm clear
                        </button>
                        <button
                          class="secondary"
                          disabled={askAgentMemoryPending}
                          onClick={() =>
                            setAskAgentMemoryClearConfirmation("idle")
                          }
                          type="button"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        class="secondary"
                        disabled={
                          askAgentMemoryPending ||
                          (askAgentMemory?.totalSummaryCount ?? 0) === 0
                        }
                        onClick={() =>
                          setAskAgentMemoryClearConfirmation("confirming")
                        }
                        type="button"
                      >
                        Clear summaries…
                      </button>
                    )}
                  </div>
                  <div class="ask-agent-memory-panel-header">
                    <div>
                      <strong>Autonomous memory</strong>
                      <span>
                        Global low-authority memory with audit and undo history.
                        It cannot authorize tools or override instructions.
                      </span>
                    </div>
                  </div>
                  {askAgentAutonomousMemoryError && (
                    <div class="session-history-error" role="alert">
                      <i class="codicon codicon-warning" />
                      <span>{askAgentAutonomousMemoryError}</span>
                    </div>
                  )}
                  <div class="ask-agent-memory-stats" role="status">
                    <div>
                      <span>Status</span>
                      <strong>
                        {askAgentAutonomousMemoryHealth?.status ?? "—"}
                      </strong>
                    </div>
                    <div>
                      <span>Active records</span>
                      <strong>
                        {askAgentAutonomousMemoryHealth?.activeRecordCount ??
                          "—"}
                      </strong>
                    </div>
                    <div>
                      <span>Audit events</span>
                      <strong>
                        {askAgentAutonomousMemoryHealth?.auditEventCount ?? "—"}
                      </strong>
                    </div>
                  </div>
                  {askAgentAutonomousMemoryEvents.length ? (
                    <div class="ask-agent-memory-recent">
                      <span class="review-section-label">
                        Recent global activity
                      </span>
                      <ul>
                        {askAgentAutonomousMemoryEvents.map((event) => {
                          const undone = askAgentAutonomousMemoryEvents.some(
                            (candidate) =>
                              candidate.undoneAuditEventId === event.id,
                          );
                          const reversible =
                            event.operation !== "undo" &&
                            event.changes.length > 0 &&
                            !event.disposition.startsWith("rejected-") &&
                            event.disposition !== "not-found" &&
                            event.disposition !== "stale-revision" &&
                            !undone;
                          const statement =
                            event.changes[0]?.after?.statement ??
                            event.changes[0]?.before?.statement;
                          return (
                            <li key={event.id}>
                              <span>
                                {event.operation} · {event.disposition}
                              </span>
                              {statement && <small>{statement}</small>}
                              <small>
                                {formatTimestamp(
                                  new Date(event.occurredAt).getTime(),
                                )}
                              </small>
                              {reversible && (
                                <div class="ask-agent-memory-actions">
                                  <button
                                    class="secondary"
                                    disabled={
                                      askAgentAutonomousMemoryUndoId !== null
                                    }
                                    onClick={() =>
                                      void undoAskAgentAutonomousMemory(event)
                                    }
                                    type="button"
                                  >
                                    {askAgentAutonomousMemoryUndoId === event.id
                                      ? "Undoing…"
                                      : "Undo"}
                                  </button>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ) : (
                    <p class="ask-agent-memory-empty">
                      {askAgentAutonomousMemoryHealth?.status === "unavailable"
                        ? `Autonomous memory unavailable (${askAgentAutonomousMemoryHealth.reason ?? "disabled"}).`
                        : "No autonomous memory activity yet."}
                    </p>
                  )}
                  <div class="ask-agent-memory-actions">
                    <button
                      class="secondary"
                      disabled={askAgentAutonomousMemoryPending}
                      onClick={() => void fetchAskAgentAutonomousMemory()}
                      type="button"
                    >
                      Refresh autonomous memory
                    </button>
                  </div>
                </section>
              )}
              {showAskAgentReadGrants && isAskAgentSelected && (
                <section
                  aria-label="Ask Agent local access grants"
                  class="ask-agent-memory-panel ask-agent-read-grants-panel ask-agent-access-panel"
                >
                  <div class="ask-agent-memory-panel-header">
                    <div>
                      <strong>Manage access</strong>
                      <span>
                        Ask Agent asks on a card when a task needs a folder, and
                        suggests a new one under ~/AgentLink when nothing exists
                        yet. Throwaway work stays in this chat's scratch folder.
                        Access ends when AgentLink restarts.
                      </span>
                    </div>
                    <button
                      class="icon-button"
                      onClick={() => setShowAskAgentReadGrants(false)}
                      title="Close access panel"
                      type="button"
                    >
                      <i class="codicon codicon-close" />
                    </button>
                  </div>
                  <h4 class="ask-agent-access-heading">Folders</h4>
                  {askAgentReadGrants.length > 0 ? (
                    <ul class="ask-agent-read-grants-list">
                      {askAgentReadGrants.map((grant) => (
                        <li key={grant.id}>
                          <i
                            class={`codicon codicon-${grant.kind === "directory" ? "folder" : "file"}`}
                          />
                          <div>
                            <strong>{grant.label}</strong>
                            <span title={grant.rootPath}>{grant.rootPath}</span>
                            {grant.access === "commands" && (
                              <label class="ask-agent-grant-edits">
                                <input
                                  type="checkbox"
                                  checked={grant.editsWithoutAsking === true}
                                  disabled={askAgentReadGrantPending}
                                  onChange={(event) =>
                                    void setAskAgentGrantEditsWithoutAsking(
                                      grant.id,
                                      (event.target as HTMLInputElement)
                                        .checked,
                                    )
                                  }
                                />
                                Edit files without asking
                              </label>
                            )}
                          </div>
                          <span
                            class={`ask-agent-access-badge${grant.access === "commands" || grant.access === "read_commands" ? " commands" : ""}`}
                          >
                            {grant.access === "commands"
                              ? "read + commands"
                              : grant.access === "read_commands"
                                ? "read + read-only commands"
                                : "read only"}
                          </span>
                          <button
                            class="ask-agent-access-button subtle"
                            disabled={askAgentReadGrantPending}
                            onClick={() =>
                              void revokeAskAgentReadGrant(grant.id)
                            }
                            type="button"
                          >
                            Revoke
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p class="ask-agent-memory-empty">
                      No folders yet. Ask for something that needs one and Ask
                      Agent will suggest a location.
                    </p>
                  )}
                  <div class="ask-agent-memory-actions">
                    {desktopShell && (
                      <button
                        class="ask-agent-access-button"
                        onClick={() => void openAskAgentScratchFolder()}
                        type="button"
                      >
                        <i class="codicon codicon-folder-opened" />
                        Show scratch folder in Finder
                      </button>
                    )}
                    <button
                      aria-expanded={showAskAgentManualGrant}
                      class="ask-agent-access-button subtle"
                      onClick={() =>
                        setShowAskAgentManualGrant((value) => !value)
                      }
                      type="button"
                    >
                      <i
                        class={`codicon codicon-${showAskAgentManualGrant ? "chevron-down" : "add"}`}
                      />
                      Add a folder yourself
                    </button>
                  </div>
                  {showAskAgentManualGrant && (
                    <div class="ask-agent-access-manual">
                      <label class="ask-agent-handoff-field">
                        <span>Local path to grant</span>
                        <input
                          type="text"
                          value={askAgentReadGrantPath}
                          onInput={(event) =>
                            setAskAgentReadGrantPath(
                              (event.target as HTMLInputElement).value,
                            )
                          }
                          placeholder="~/projects/app or ~/notes/file.md"
                          onKeyDown={(event) => {
                            if (
                              event.key === "Enter" &&
                              !askAgentReadGrantPending
                            ) {
                              event.preventDefault();
                              void addAskAgentReadGrant();
                            }
                          }}
                        />
                      </label>
                      <label class="ask-agent-handoff-field ask-agent-grant-commands">
                        <input
                          type="checkbox"
                          checked={askAgentGrantCommands}
                          onChange={(event) =>
                            setAskAgentGrantCommands(
                              (event.target as HTMLInputElement).checked,
                            )
                          }
                        />
                        <span>
                          Also allow commands and edits in this folder (asks
                          first)
                        </span>
                      </label>
                      <div class="ask-agent-memory-actions">
                        <button
                          class="ask-agent-access-button primary"
                          disabled={askAgentReadGrantPending}
                          onClick={() => void addAskAgentReadGrant()}
                          type="button"
                        >
                          {askAgentGrantCommands
                            ? "Add folder with commands"
                            : "Add read-only"}
                        </button>
                      </div>
                    </div>
                  )}
                  {askAgentReadGrantResult && (
                    <p
                      class={`ask-agent-grant-result ${askAgentReadGrantResult.ok ? "ok" : "error"}`}
                      role={askAgentReadGrantResult.ok ? "status" : "alert"}
                    >
                      {askAgentReadGrantResult.text}
                    </p>
                  )}
                  {(askAgentHasCommandGrant ||
                    askAgentCommandPolicy.approveForMe ||
                    askAgentCommandPolicy.rules.length > 0 ||
                    askAgentCommandDestinations.length > 0) && (
                    <div class="ask-agent-command-policy">
                      <h4 class="ask-agent-access-heading">Commands</h4>
                      <label class="ask-agent-handoff-field ask-agent-grant-commands">
                        <input
                          type="checkbox"
                          checked={askAgentCommandPolicy.approveForMe}
                          disabled={askAgentReadGrantPending}
                          onChange={(event) =>
                            void updateAskAgentCommandPolicy({
                              kind: "approve-for-me",
                              enabled: (event.target as HTMLInputElement)
                                .checked,
                            })
                          }
                        />
                        <span>
                          Approve for Me: run sandboxed commands in granted
                          folders without asking (Prompt and Forbidden rules
                          still apply)
                        </span>
                      </label>
                      {askAgentCommandPolicy.rules.length > 0 && (
                        <ul class="ask-agent-read-grants-list">
                          {askAgentCommandPolicy.rules.map((rule) => (
                            <li key={rule.id}>
                              <div>
                                <strong>{rule.pattern}</strong>
                                <span>
                                  {rule.decision} · {rule.mode} ·{" "}
                                  {rule.scope === "global"
                                    ? "all granted folders"
                                    : rule.scope === "project"
                                      ? (rule.root ?? "one folder")
                                      : "this chat"}
                                </span>
                              </div>
                              <button
                                class="ask-agent-access-button subtle"
                                disabled={askAgentReadGrantPending}
                                onClick={() =>
                                  void updateAskAgentCommandPolicy({
                                    kind: "remove-rule",
                                    id: rule.id,
                                  })
                                }
                                type="button"
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {askAgentCommandDestinations.length > 0 && (
                        <ul
                          aria-label="Allowed network destinations"
                          class="ask-agent-read-grants-list"
                        >
                          {askAgentCommandDestinations.map((rule) => (
                            <li key={rule.id}>
                              <div>
                                <strong>{`${rule.protocol}://${rule.host}:${rule.port}`}</strong>
                                <span>
                                  network ·{" "}
                                  {rule.scope === "global"
                                    ? "all granted folders"
                                    : rule.scope === "project"
                                      ? (rule.root ?? "one folder")
                                      : "this chat"}
                                </span>
                              </div>
                              <button
                                class="ask-agent-access-button subtle"
                                disabled={askAgentReadGrantPending}
                                onClick={() =>
                                  void updateAskAgentCommandPolicy({
                                    kind: "remove-rule",
                                    id: rule.id,
                                  })
                                }
                                type="button"
                              >
                                Remove
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </section>
              )}
              {showAskAgentHandoff && isAskAgentSelected && (
                <section
                  aria-label="Project session handoff"
                  class="ask-agent-memory-panel ask-agent-handoff-panel"
                >
                  <div class="ask-agent-memory-panel-header">
                    <div>
                      <strong>Handoff to a VS Code project session</strong>
                      <span>
                        Preview an instruction, then explicitly approve
                        launching it in a selected VS Code window.
                      </span>
                    </div>
                    <button
                      class="icon-button"
                      onClick={() => setShowAskAgentHandoff(false)}
                      title="Close project handoff"
                      type="button"
                    >
                      <i class="codicon codicon-close" />
                    </button>
                  </div>
                  {askAgentHandoffTargets.length === 0 ? (
                    <p class="ask-agent-memory-empty">
                      Open an AgentLink VS Code window to hand off into a
                      project session.
                    </p>
                  ) : (
                    <>
                      <label class="ask-agent-handoff-field">
                        <span>Target window</span>
                        <select
                          value={
                            askAgentHandoffTargetId ||
                            askAgentHandoffTargets[0]?.instanceId ||
                            ""
                          }
                          onChange={(event) =>
                            setAskAgentHandoffTargetId(
                              (event.target as HTMLSelectElement).value,
                            )
                          }
                        >
                          {askAgentHandoffTargets.map((instance) => (
                            <option
                              key={instance.instanceId}
                              value={instance.instanceId}
                            >
                              {instance.workspaceName || "No Workspace"} —{" "}
                              {instance.workspacePath}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label class="ask-agent-handoff-field">
                        <span>Mode</span>
                        <select
                          value={askAgentHandoffMode}
                          onChange={(event) =>
                            setAskAgentHandoffMode(
                              (event.target as HTMLSelectElement).value,
                            )
                          }
                        >
                          <option value="code">Code</option>
                          <option value="architect">Architect</option>
                          <option value="ask">Ask</option>
                          <option value="debug">Debug</option>
                        </select>
                      </label>
                      <label class="ask-agent-handoff-field">
                        <span>Initial instruction</span>
                        <textarea
                          rows={4}
                          value={askAgentHandoffInstruction}
                          onInput={(event) =>
                            setAskAgentHandoffInstruction(
                              (event.target as HTMLTextAreaElement).value,
                            )
                          }
                          placeholder="Describe what the project session should do…"
                        />
                      </label>
                      <div class="ask-agent-memory-actions">
                        <button
                          disabled={askAgentHandoffPending}
                          onClick={() => void proposeAskAgentProjectHandoff()}
                          type="button"
                        >
                          Create handoff preview
                        </button>
                        <button
                          class="secondary"
                          disabled={askAgentHandoffPending}
                          onClick={() => setShowAskAgentHandoff(false)}
                          type="button"
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}
                </section>
              )}
              {showHistory && (
                <>
                  {sessionHistoryError && (
                    <div class="session-history-error" role="alert">
                      <i class="codicon codicon-warning" />
                      <span>{sessionHistoryError}</span>
                    </div>
                  )}
                  <SessionHistory
                    sessions={sessionHistory}
                    currentSessionId={foreground?.sessionId ?? null}
                    onLoad={handleLoadSession}
                    onDelete={handleDeleteSession}
                    onRename={handleRenameSession}
                    onCopyFirstPrompt={handleCopyFirstPrompt}
                    onClose={() => setShowHistory(false)}
                  />
                </>
              )}
              {foreground?.revertRecoveryNotice && (
                <div class="revert-recovery-notice" role="alert">
                  <i class="codicon codicon-warning" />
                  <div>
                    <strong>{foreground.revertRecoveryNotice.title}</strong>
                    <span>{foreground.revertRecoveryNotice.message}</span>
                  </div>
                </div>
              )}
              {askAgentMemoryCandidateNudge && (
                <div
                  class="ask-agent-memory-candidate-nudge"
                  role="status"
                  aria-label="Durable memory suggestion"
                >
                  <i class="codicon codicon-lightbulb" />
                  <div>
                    <strong>Possible durable memory</strong>
                    <span>
                      Ask Agent noticed a possible{" "}
                      {askAgentMemoryCandidateNudge.kind}. Save it as
                      low-authority memory with audit and undo history.
                    </span>
                    <code>{askAgentMemoryCandidateNudge.matchedPhrase}</code>
                    <div class="ask-agent-memory-candidate-actions">
                      <button
                        type="button"
                        onClick={() =>
                          void rememberAskAgentMemoryCandidate(
                            askAgentMemoryCandidateNudge,
                          )
                        }
                      >
                        Remember
                      </button>
                      <button
                        class="secondary"
                        type="button"
                        onClick={() =>
                          void dismissAskAgentMemoryCandidate(
                            askAgentMemoryCandidateNudge,
                          )
                        }
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {askAgentProjectHandoff &&
                askAgentProjectHandoff.status !== "cancelled" && (
                  <div
                    class={`ask-agent-memory-candidate-nudge ask-agent-handoff-card ask-agent-handoff-card-${askAgentProjectHandoff.status}`}
                    role="status"
                    aria-label="Project session handoff preview"
                  >
                    <i class="codicon codicon-git-pull-request-go-to-changes" />
                    <div>
                      <strong>Project session handoff</strong>
                      <span>
                        {askAgentProjectHandoff.status === "completed"
                          ? "Launched in the selected VS Code project window."
                          : askAgentProjectHandoff.status === "failed"
                            ? "Launch failed. Review the error before retrying."
                            : "Review this handoff before launching it in VS Code."}
                      </span>
                      <dl class="ask-agent-handoff-details">
                        <dt>Target</dt>
                        <dd>
                          {askAgentProjectHandoff.targetWorkspaceName ||
                            "No Workspace"}
                        </dd>
                        <dt>Path</dt>
                        <dd>{askAgentProjectHandoff.targetWorkspacePath}</dd>
                        <dt>Mode</dt>
                        <dd>{askAgentProjectHandoff.mode}</dd>
                      </dl>
                      <pre>{askAgentProjectHandoff.instruction}</pre>
                      {askAgentProjectHandoff.error && (
                        <div class="session-history-error" role="alert">
                          <i class="codicon codicon-warning" />
                          <span>{askAgentProjectHandoff.error}</span>
                        </div>
                      )}
                      {askAgentProjectHandoff.status === "pending" && (
                        <div class="ask-agent-memory-candidate-actions">
                          <button
                            disabled={askAgentHandoffPending}
                            type="button"
                            onClick={() =>
                              void approveAskAgentProjectHandoff(
                                askAgentProjectHandoff.id,
                              )
                            }
                          >
                            Approve and launch
                          </button>
                          <button
                            class="secondary"
                            disabled={askAgentHandoffPending}
                            type="button"
                            onClick={() =>
                              void cancelAskAgentProjectHandoff(
                                askAgentProjectHandoff.id,
                              )
                            }
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                      {askAgentProjectHandoff.status === "launching" && (
                        <span role="status">Launching…</span>
                      )}
                    </div>
                  </div>
                )}
              {askAgentStatusNotice && (
                <div
                  class={`ask-agent-status-notice ask-agent-status-notice-${askAgentStatusNotice.kind}`}
                  role={
                    askAgentStatusNotice.kind === "warning" ? "alert" : "status"
                  }
                >
                  <i
                    class={`codicon codicon-${askAgentStatusNotice.kind === "warning" ? "warning" : "info"}`}
                  />
                  <div>
                    <strong>{askAgentStatusNotice.title}</strong>
                    <span>{askAgentStatusNotice.message}</span>
                  </div>
                </div>
              )}
              {mobileReviewOpen && (
                <div class="mobile-secondary-pane">
                  <PaneCard fill className="mobile-secondary-card">
                    <PaneHeader
                      title="Review"
                      right={
                        <button
                          class="icon-button"
                          onClick={() => setMobilePane(null)}
                          title="Close review"
                          type="button"
                        >
                          <i class="codicon codicon-close" />
                        </button>
                      }
                    />
                    <div class="pane-body review-pane-body">
                      {reviewPaneContent}
                    </div>
                  </PaneCard>
                </div>
              )}
              <div
                class={`browser-transcript${mobileReviewOpen ? " mobile-hidden-while-review" : ""}`}
              >
                {snapshot === null ? (
                  <EmptyState>
                    {isAskAgentSelected
                      ? "Loading Ask Agent session…"
                      : "Loading session…"}
                  </EmptyState>
                ) : (
                  <RemoteToolDetailProvider
                    scopeKey={`${blockDetailScopeKey ?? "direct"}:${selectedTabId}:${selectedTabGenerationRef.current}:${foreground?.sessionId ?? "empty"}`}
                    loadDetail={(block) =>
                      loadRemoteTranscriptBlockDetail(
                        block,
                        foreground?.sessionId ?? "",
                        requestTranscriptDetail,
                      )
                    }
                    loadDisplayImage={(reference) =>
                      loadRemoteDisplayImage(
                        reference,
                        foreground?.sessionId ?? "",
                        requestTranscriptDetail,
                      )
                    }
                    loadFinalResult={(reference) =>
                      loadRemoteFinalResult(
                        reference,
                        foreground?.sessionId ?? "",
                        requestTranscriptDetail,
                      )
                    }
                    loadWorkSummary={(reference) =>
                      loadRemoteWorkSummary(
                        reference,
                        foreground?.sessionId ?? "",
                        requestTranscriptDetail,
                      )
                    }
                  >
                    <MarkdownImageProvider
                      scopeKey={`${selectedTabId}:${foreground?.sessionId ?? "empty"}`}
                      sessionId={foreground?.sessionId ?? undefined}
                      resolve={resolveBrowserMarkdownImage}
                      onOpenInEditor={
                        isAskAgentSelected
                          ? undefined
                          : (image) =>
                              browserVscodeApi.postMessage({
                                command: "agentOpenImageInEditor",
                                ...image,
                              })
                      }
                    >
                      <ChatView
                        key={`${snapshotOriginRef.current.tabId}:${foreground?.sessionId ?? "empty"}`}
                        messages={messages}
                        streaming={Boolean(streaming)}
                        initialMessageLimit={
                          mobileLayout || touchInput ? 20 : undefined
                        }
                        sessionId={foreground?.sessionId ?? null}
                        originalPrompt={
                          isAskAgentSelected
                            ? undefined
                            : foreground?.originalPrompt
                        }
                        emptyState={
                          !isAskAgentSelected ? (
                            <ModelSetupCard
                              setupState={modelSetupState}
                              hasWorkspace={
                                (snapshot?.session.projects?.length ?? 0) > 0
                              }
                              surface="browser"
                            />
                          ) : (
                            <AskAgentWelcome
                              desktop={consumerShell}
                              copy={productCopy}
                              onStart={(prompt) => {
                                void handleSend(prompt, []);
                              }}
                            />
                          )
                        }
                        detectedQuestion={foreground?.detectedQuestion ?? null}
                        onDetectedQuestionAnswer={(payload) => {
                          void handleSend(payload, []);
                        }}
                        onDismissDetectedQuestion={() => undefined}
                        onOpenFile={openFileHandler}
                        onOpenImageInEditor={
                          isAskAgentSelected
                            ? undefined
                            : (image) =>
                                browserVscodeApi.postMessage({
                                  command: "agentOpenImageInEditor",
                                  ...image,
                                })
                        }
                        onRetry={handleRetry}
                        onSignIn={() => handleSignIn("codex")}
                        onSignInAnotherAccount={() =>
                          setModeStatus(
                            "Use VS Code account controls to sign in with another account.",
                          )
                        }
                        onCondense={handleCondense}
                        bgSessions={background}
                        onStopBackground={handleStopBackground}
                        onOpenTranscript={handleOpenBgTranscript}
                        onFinalMarkerContinue={(prompt) => {
                          setComposerInjection({
                            type: "context",
                            context: prompt,
                          });
                        }}
                        onRevertCheckpoint={handleRevertCheckpoint}
                        onViewCheckpointDiff={handleViewCheckpointDiff}
                        onRewindToUserMessage={
                          isAskAgentSelected || !foreground?.sessionId
                            ? undefined
                            : (request) =>
                                void handleRewindToUserMessage(request)
                        }
                        onEditUserMessageInFork={
                          isAskAgentSelected || !foreground?.sessionId
                            ? undefined
                            : handleForkTab
                        }
                        streamingMetrics={streamingBaselineMetrics}
                        streamingMetricsSurface="browser-webview"
                        streamingMetricsScope={`${snapshotOriginRef.current.tabId}:${foreground?.sessionId ?? "foreground"}`}
                      />
                    </MarkdownImageProvider>
                  </RemoteToolDetailProvider>
                )}
              </div>
              <ChatActivityShelf
                contextKey={`${snapshotOriginRef.current.tabId}:${mcpWatchSessionId}`}
                notification={
                  !isAskAgentSelected &&
                  !mobileReviewOpen &&
                  foreground?.mcpResourceWatches?.some(
                    (watch) => watch.pending,
                  ) ? (
                    <McpResourcePendingIndicator
                      watches={foreground.mcpResourceWatches}
                      disabled={Boolean(
                        visibleApproval ||
                        pendingFormElicitation ||
                        pendingUrlElicitation,
                      )}
                      onOpen={() => {
                        setMcpWatchPanels((panels) => ({
                          ...panels,
                          [mcpWatchSessionId]: true,
                        }));
                        setMcpWatchRevealVersion((version) => version + 1);
                      }}
                    />
                  ) : null
                }
                revealKey={
                  visibleApproval?.id ??
                  (isAskAgentSelected &&
                  sendDeliveryError &&
                  sendDeliveryError.sessionId === foreground?.sessionId
                    ? `send-delivery:${foreground?.sessionId}`
                    : null) ??
                  pendingFormElicitation?.id ??
                  (!isAskAgentSelected ? pendingUrlElicitation?.id : null) ??
                  (environmentPanelOpen
                    ? `environment:${mcpWatchRevealVersion}`
                    : null) ??
                  (mcpWatchPanelOpen
                    ? `mcp-watches:${mcpWatchSessionId}:${mcpWatchIdentities}:${mcpWatchRevealVersion}`
                    : null)
                }
                revealMinHeight={Math.max(
                  approvalPanelHeight + 10,
                  environmentPanelOpen ? 320 : 0,
                  mcpWatchPanelOpen ? 220 : 0,
                  pendingFormElicitation ||
                    (!isAskAgentSelected && pendingUrlElicitation)
                    ? 480
                    : 0,
                )}
              >
                {isAskAgentSelected &&
                  sendDeliveryError &&
                  sendDeliveryError.sessionId === foreground?.sessionId && (
                    <div class="session-history-error" role="alert">
                      <i class="codicon codicon-warning" aria-hidden="true" />
                      <span>{sendDeliveryError.message}</span>
                    </div>
                  )}
                {/* Keep this order in step with the VS Code shelf in
                    src/agent/webview/App.tsx. */}
                {foreground && messageQueue.length > 0 && !mobileReviewOpen && (
                  <>
                    {messageQueue.flatMap((item) =>
                      item.skillSelectionError
                        ? [
                            <div
                              key={`${item.id}:skill-selection-error`}
                              class="queue-skill-selection-error"
                              role="alert"
                            >
                              <div>{item.skillSelectionError.message}</div>
                              <div class="queue-item-actions">
                                {item.skillSelectionError.currentRevision && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void resolveBrowserQueueSkillSelection(
                                        item.id,
                                        item.skillSelectionError!
                                          .currentRevision,
                                      )
                                    }
                                  >
                                    Use current skill revision
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    void resolveBrowserQueueSkillSelection(
                                      item.id,
                                    )
                                  }
                                >
                                  Remove skill selection
                                </button>
                              </div>
                            </div>,
                          ]
                        : [],
                    )}
                    <MessageQueuePanel
                      allowInterjection={
                        !isAskAgentSelected || askAgentInterjectionAvailable
                      }
                      pendingIds={pendingMessageQueueIds}
                      onEdit={
                        isAskAgentSelected
                          ? (item, text) =>
                              runAskAgentQueueAction("update", item.id, text)
                          : undefined
                      }
                      onRemove={
                        isAskAgentSelected
                          ? (item) => runAskAgentQueueAction("remove", item.id)
                          : undefined
                      }
                      queue={messageQueue.map((item) => {
                        const override = queueInterjectionOverrides.get(
                          `${foreground.sessionId}:${item.id}`,
                        );
                        return override === undefined
                          ? item
                          : { ...item, interjectionReady: override };
                      })}
                      onSteer={(item) => {
                        if (isAskAgentSelected) {
                          runAskAgentQueueAction("steer", item.id);
                          return;
                        }
                        browserVscodeApi.postMessage({
                          command: "agentSteerQueuedMessage",
                          sessionId: foreground.sessionId,
                          queueId: item.id,
                          text: item.fullText ?? item.text,
                          displayText: item.text,
                          isSlashCommand: item.isSlashCommand === true,
                          slashCommandLabel: item.slashCommandLabel,
                          skillSelection: item.skillSelection,
                          attachments: item.attachments,
                          images: item.images,
                          documents: item.documents,
                        });
                      }}
                      onInterject={(item) => {
                        if (isAskAgentSelected) {
                          runAskAgentQueueAction(
                            item.interjectionReady
                              ? "pause-interjection"
                              : "interject",
                            item.id,
                          );
                          return;
                        }
                        if (item.interjectionReady) {
                          browserVscodeApi.postMessage({
                            command: "agentPauseQueuedMessageInterjection",
                            sessionId: foreground.sessionId,
                            queueId: item.id,
                          });
                          return;
                        }
                        browserVscodeApi.postMessage({
                          command: "agentInterjectQueuedMessage",
                          sessionId: foreground.sessionId,
                          queueId: item.id,
                          text: item.fullText ?? item.text,
                          displayText: item.text,
                          isSlashCommand: item.isSlashCommand === true,
                          slashCommandLabel: item.slashCommandLabel,
                          attachments: item.attachments,
                          images: item.images,
                          documents: item.documents,
                          skillSelection: item.skillSelection,
                        });
                      }}
                    />
                  </>
                )}
                {!isAskAgentSelected && handoffDraft && !mobileReviewOpen && (
                  <SessionHandoffPanel
                    draft={handoffDraft}
                    error={handoffError}
                    onCancel={cancelSessionHandoff}
                    onConfirm={confirmSessionHandoff}
                  />
                )}
                {!isAskAgentSelected && !mobileReviewOpen && foreground && (
                  <ContextUsageRow
                    inputTokens={foreground.lastInputTokens}
                    outputTokens={foreground.lastOutputTokens}
                    cacheReadTokens={foreground.lastCacheReadTokens}
                    estimatedTotalUsed={foreground.estimatedTotalUsed}
                    models={composerModels}
                    modelId={foreground.model}
                    contextBudget={foreground.contextBudget}
                    condenseThreshold={foreground.condenseThreshold}
                    defaultMaxTokens={DEFAULT_MAX_TOKENS}
                    className="browser-context-row"
                  />
                )}

                {!mobileReviewOpen &&
                  !isAskAgentSelected &&
                  environmentPanelOpen &&
                  foreground && (
                    <EnvironmentPanel
                      info={foreground.debugInfo}
                      systemPrompt={foreground.systemPrompt}
                      loadedInstructions={
                        foreground.loadedInstructions ?? undefined
                      }
                      onClose={() => setEnvironmentPanelOpen(false)}
                    />
                  )}
                {!mobileReviewOpen && !isAskAgentSelected && providerUsage && (
                  <ProviderUsagePanel
                    data={providerUsage}
                    loading={providerUsageLoading}
                    onClose={closeProviderUsage}
                    onRefresh={() => void fetchProviderUsage()}
                  />
                )}
                {!mobileReviewOpen && isAskAgentSelected && memoryPanelOpen && (
                  <MemoryPanel
                    snapshot={memoryPanelSnapshot}
                    scope="global"
                    availableScopes={["global"]}
                    loading={memoryPanelPending}
                    error={memoryPanelError}
                    onClose={() => setMemoryPanelOpen(false)}
                    onQuery={(request) => fetchMemoryPanel(request)}
                    onDetail={selectMemoryPanelRecord}
                    onManage={(input: ManageMemoryToolInput) =>
                      mutateMemoryPanel("manage", input, input.target_id)
                    }
                    onClear={() =>
                      mutateMemoryPanel("clear", { confirm: true })
                    }
                    onExport={exportMemoryPanel}
                    onImport={(archive: MemoryArchiveV1) =>
                      mutateMemoryPanel("import", { archive })
                    }
                  />
                )}
                {!mobileReviewOpen &&
                  agentPluginManagerOpen &&
                  (agentPluginManagerSnapshot ? (
                    <LazyAgentPluginManagerPanel
                      snapshot={agentPluginManagerSnapshot}
                      onClose={() => {
                        agentPluginManagerRequestGenerationRef.current += 1;
                        setAgentPluginManagerOpen(false);
                        setAgentPluginManagerSnapshot(null);
                        setAgentPluginManagerProjectId(null);
                        setAgentPluginManagerError(null);
                      }}
                      onRefresh={() => {
                        const projectId =
                          agentPluginManagerSnapshot.project?.projectId ??
                          selectedProjectId;
                        if (projectId)
                          void refreshAgentPluginManager(projectId);
                      }}
                      onSelectProject={(projectId) => {
                        setAgentPluginManagerProjectId(projectId);
                        void refreshAgentPluginManager(projectId);
                      }}
                    />
                  ) : (
                    <div
                      class="pane-card browser-lazy-panel-state"
                      role={agentPluginManagerError ? "alert" : "status"}
                    >
                      <p>
                        {agentPluginManagerError ??
                          "Loading Agent Plugin management…"}
                      </p>
                      <div class="pane-actions">
                        {agentPluginManagerError &&
                          agentPluginManagerProjectId && (
                            <button
                              type="button"
                              onClick={() =>
                                void refreshAgentPluginManager(
                                  agentPluginManagerProjectId,
                                )
                              }
                            >
                              Retry
                            </button>
                          )}
                        <button
                          type="button"
                          class="secondary"
                          onClick={() => {
                            agentPluginManagerRequestGenerationRef.current += 1;
                            setAgentPluginManagerOpen(false);
                            setAgentPluginManagerProjectId(null);
                            setAgentPluginManagerError(null);
                          }}
                        >
                          Close
                        </button>
                      </div>
                    </div>
                  ))}
                {!mobileReviewOpen &&
                  showMcpStatus &&
                  (mcpManagerSnapshot ||
                    (!isAskAgentSelected && snapshot?.ui.mcpStatusInfos)) &&
                  (() => {
                    const renderedMcpSnapshot =
                      mcpManagerSnapshot ??
                      ({
                        profile: "main",
                        version: 0,
                        sources: [],
                        entries: [],
                        statusInfos: snapshot?.ui.mcpStatusInfos ?? [],
                        capabilities: {
                          canEditConfig: false,
                          canOpenRawConfig: false,
                          canReconnect: true,
                          canReauthenticate: true,
                          canDisable: false,
                          canUseProjectConfig: true,
                        },
                      } satisfies McpConfigSnapshot);
                    const panelSnapshot = isAskAgentSelected
                      ? ({
                          ...renderedMcpSnapshot,
                          capabilities: {
                            ...renderedMcpSnapshot.capabilities,
                            canOpenRawConfig: false,
                          },
                        } satisfies McpConfigSnapshot)
                      : renderedMcpSnapshot;
                    return (
                      <LazyMcpManagerPanel
                        snapshot={panelSnapshot}
                        initialView={mcpManagerView}
                        error={
                          askAgentMcpStatusError === "mcp_host_unavailable"
                            ? "No VS Code MCP host is available for Ask Agent."
                            : askAgentMcpStatusError
                        }
                        onClose={() => setShowMcpStatus(false)}
                        onRefresh={() => {
                          if (isAskAgentSelected) {
                            void refreshAskAgentMcpStatus({ reconnect: true });
                          } else {
                            void refreshWorkspaceMcpConnections(
                              panelSnapshot.project?.projectId,
                            );
                          }
                        }}
                        onSelectProject={(projectId) => {
                          if (!isAskAgentSelected) {
                            void refreshWorkspaceMcpStatus(
                              projectId,
                              mcpManagerView,
                            );
                          }
                        }}
                        onServerAction={(serverName, action) => {
                          if (isAskAgentSelected) {
                            if (action === "reauthenticate") {
                              void reauthenticateAskAgentMcpServer(serverName);
                            } else if (
                              action === "connect" ||
                              action === "reconnect"
                            ) {
                              void refreshAskAgentMcpStatus({
                                reconnect: true,
                              });
                            }
                          } else {
                            handleMcpAction(
                              serverName,
                              action,
                              panelSnapshot.project?.projectId,
                            );
                          }
                        }}
                        onOpenRawConfig={(scope) => {
                          if (isAskAgentSelected) {
                            void openAskAgentRawMcpConfig(scope);
                          }
                        }}
                        onMutateConfig={
                          isAskAgentSelected
                            ? (mutation) => mutateAskAgentMcpConfig(mutation)
                            : undefined
                        }
                        onSaveServer={(scope, server) => {
                          if (isAskAgentSelected) {
                            void saveAskAgentMcpServer(scope, server);
                          }
                        }}
                        onRemoveServer={(scope, serverName) => {
                          if (isAskAgentSelected) {
                            void removeAskAgentMcpServer(scope, serverName);
                          }
                        }}
                      />
                    );
                  })()}
                {!isAskAgentSelected && !mobileReviewOpen && (
                  <McpResourceWatchPanel
                    key={foreground?.sessionId ?? "no-session"}
                    watches={foreground?.mcpResourceWatches ?? []}
                    revealVersion={mcpWatchRevealVersion}
                    open={mcpWatchPanelOpen && !visibleApproval}
                    onClose={() =>
                      setMcpWatchPanels((panels) => ({
                        ...panels,
                        [foreground?.sessionId ?? "no-session"]: false,
                      }))
                    }
                    onAction={async (request) => {
                      if (!foreground) return;
                      const origin = { ...snapshotOriginRef.current };
                      const response = await fetch(
                        buildApiPath("/api/mcp/resource-watch"),
                        {
                          method: "POST",
                          credentials: "same-origin",
                          headers: {
                            "Content-Type": "application/json",
                            Authorization: `Bearer ${authToken}`,
                          },
                          body: JSON.stringify({
                            sessionId: foreground.sessionId,
                            projectId: foreground.project?.projectId,
                            ...request,
                          }),
                        },
                      );
                      const body = (await response.json()) as {
                        ok?: boolean;
                        error?: string;
                        snapshot?: GatewaySnapshot;
                      };
                      if (!response.ok || !body.ok)
                        throw new Error(
                          body.error ?? "Could not update resource watch.",
                        );
                      if (body.snapshot)
                        commitSnapshot(
                          body.snapshot,
                          origin.tabId,
                          origin.generation,
                        );
                    }}
                  />
                )}
                {/* A pending MCP request takes over the Shelf; tasks return after. */}
                {!mobileReviewOpen &&
                  !pendingFormElicitation &&
                  !(!isAskAgentSelected && pendingUrlElicitation) &&
                  (foreground?.todos?.length ?? 0) > 0 && (
                    <TodoPanel todos={foreground?.todos ?? []} />
                  )}
                {pendingFormElicitation &&
                  !mobileReviewOpen &&
                  (() => {
                    const originTabId = snapshotOriginRef.current.tabId;
                    return (
                      <McpFormElicitationCard
                        key={`${originTabId}:${pendingFormElicitation.id}`}
                        idPrefix="browser-mcp-elicitation"
                        request={pendingFormElicitation}
                        onRespond={async (response) => {
                          const result = await fetch(
                            buildApiPathForTab(
                              originTabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID
                                ? "/api/ask-agent/form-elicitation"
                                : "/api/form-elicitation",
                              originTabId,
                            ),
                            {
                              method: "POST",
                              headers: {
                                "Content-Type": "application/json",
                                Authorization: `Bearer ${authToken}`,
                              },
                              body: JSON.stringify(response),
                            },
                          );
                          const body = (await result
                            .json()
                            .catch(() => ({}))) as {
                            ok?: boolean;
                            errors?: McpElicitationFieldErrors;
                          };
                          if (result.ok && body.ok === true)
                            return { ok: true };
                          return {
                            ok: false,
                            errors: body.errors,
                            error:
                              result.status === 404
                                ? "This request is no longer active."
                                : "The response could not be submitted.",
                          };
                        }}
                      />
                    );
                  })()}
                {!isAskAgentSelected &&
                  pendingUrlElicitation &&
                  !mobileReviewOpen && (
                    <McpUrlElicitationCard
                      key={pendingUrlElicitation.id}
                      request={pendingUrlElicitation}
                      externalBrowserUnavailable={externalBrowserUnavailable}
                      onRespond={(id, action) => {
                        if (action === "accept") {
                          if (externalBrowserUnavailable) return;
                          window.open(
                            pendingUrlElicitation.url,
                            "_blank",
                            "noopener,noreferrer",
                          );
                        }
                        browserVscodeApi.postMessage({
                          command: "agentUrlElicitationResponse",
                          id,
                          action,
                          originTabId: snapshotOriginRef.current.tabId,
                        });
                      }}
                    />
                  )}

                {visibleApproval &&
                  approvalSubmitError?.approvalId === visibleApproval.id && (
                    <div class="approval-submit-error" role="alert">
                      <i class="codicon codicon-error" aria-hidden="true" />
                      <span>{approvalSubmitError.message}</span>
                    </div>
                  )}
                {visibleApproval && (
                  <ApprovalPanelEmbed
                    key={`${snapshotOriginRef.current.tabId}:${visibleApproval.id}`}
                    request={visibleApproval}
                    height={approvalPanelHeight}
                    resizing={approvalResizing}
                    followUpRef={forwardedFollowUpRef}
                    submit={handleForwardedApprovalSubmit}
                    onResizeStart={handleApprovalResizeStart}
                    onSuggestRegex={handleSuggestRegex}
                    actions={
                      canOpenMobileReview && (
                        <div class="approval-mobile-review-actions">
                          <button
                            class={`secondary mobile-review-button${mobileReviewOpen ? " active" : ""}`}
                            aria-expanded={mobileReviewOpen}
                            onClick={() =>
                              setMobilePane((current) =>
                                current === "review" ? null : "review",
                              )
                            }
                            type="button"
                          >
                            <i
                              class={`codicon ${mobileReviewOpen ? "codicon-comment-discussion" : "codicon-diff"}`}
                            />
                            <span>
                              {mobileReviewOpen ? "Back to chat" : "View diff"}
                            </span>
                          </button>
                        </div>
                      )
                    }
                  />
                )}
                {!isAskAgentSelected &&
                  foreground?.interrupted &&
                  !streaming &&
                  !mobileReviewOpen && (
                    <div class="interrupted-session-banner">
                      <i class="codicon codicon-debug-restart" />
                      <div>
                        <strong>Session interrupted</strong>
                        <span>
                          The previous agent turn stopped before it finished.
                          Resume to let the agent inspect current state and
                          continue safely.
                        </span>
                      </div>
                      <button
                        type="button"
                        class="interrupted-session-resume"
                        onClick={handleResumeInterruptedSession}
                        title="Resume interrupted session"
                      >
                        Resume
                      </button>
                    </div>
                  )}
                {/* Pinned like VS Code: the inline transcript indicator can
                    scroll out of view during long tool-heavy turns. Ask Agent
                    keeps only the inline transcript indicator; two live
                    indicators read as duplicated UI. */}
                {streaming &&
                !isAskAgentSelected &&
                !visibleQuestion &&
                !mobileReviewOpen ? (
                  <StreamingStatusBar
                    messages={messages}
                    statusOverride={statusOverride}
                    className="browser-streaming-row"
                  />
                ) : null}
                {assistantFleet && !mobileReviewOpen && (
                  <ChatTaskStrip tasks={snapshot?.tasks} />
                )}
                {assistantFleet && !mobileReviewOpen && (
                  <RememberedStrip memories={snapshot?.memories} />
                )}
                {assistantFleet && !mobileReviewOpen && (
                  <BackgroundSessionStrip
                    key={foreground?.sessionId ?? selectedTabId}
                    sessions={background}
                    showFleetRequest={showFleetRequest}
                    onStop={handleStopBackground}
                    onOpenTranscript={handleOpenBgTranscript}
                    onSteer={(sessionId, message) =>
                      handleBackgroundAction("steer", sessionId, message)
                    }
                  />
                )}
                {!isAskAgentSelected && !mobileReviewOpen && (
                  <BackgroundSessionStrip
                    key={foreground?.sessionId ?? selectedTabId}
                    sessions={background}
                    showFleetRequest={showFleetRequest}
                    onStop={handleStopBackground}
                    onOpenTranscript={handleOpenBgTranscript}
                    onSteer={(sessionId, message) =>
                      handleBackgroundAction("steer", sessionId, message)
                    }
                    onDetach={(sessionId) =>
                      handleBackgroundAction("detach", sessionId)
                    }
                    onRetry={(sessionId) =>
                      handleBackgroundAction("retry", sessionId)
                    }
                    onArchive={(sessionId) =>
                      handleBackgroundAction("archive", sessionId)
                    }
                    onPause={(sessionId) =>
                      handleBackgroundAction("pause", sessionId)
                    }
                    onResume={(sessionId) =>
                      handleBackgroundAction("resume", sessionId)
                    }
                  />
                )}
              </ChatActivityShelf>
              {!mobileReviewOpen && (
                <div
                  ref={composerRef}
                  class={`browser-chat-composer${composerCollapsed ? " browser-chat-composer-collapsed" : ""}`}
                >
                  <div class="browser-chat-composer-toggle-row">
                    <button
                      class="browser-chat-composer-toggle"
                      type="button"
                      aria-expanded={!composerCollapsed}
                      aria-controls="browser-chat-composer-body"
                      aria-label={
                        composerCollapsed ? "Show composer" : "Hide composer"
                      }
                      title={
                        composerCollapsed ? "Show composer" : "Hide composer"
                      }
                      onClick={() => {
                        setComposerCollapsed((collapsed) => {
                          const next = !collapsed;
                          if (!next) {
                            requestAnimationFrame(() => {
                              composerRef.current
                                ?.querySelector<HTMLTextAreaElement>("textarea")
                                ?.focus();
                            });
                          }
                          return next;
                        });
                      }}
                    >
                      <i
                        class={`codicon ${composerCollapsed ? "codicon-chevron-up" : "codicon-chevron-down"}`}
                        aria-hidden="true"
                      />
                      {composerCollapsed && <span>Show composer</span>}
                    </button>
                  </div>
                  <div
                    id="browser-chat-composer-body"
                    class="browser-chat-composer-body"
                    hidden={composerCollapsed}
                  >
                    <InputArea
                      draftKey={composerDraftKey}
                      onSend={handleSend}
                      sendAcceptanceScope={
                        isAskAgentSelected ? foreground?.sessionId : undefined
                      }
                      onDraftChanged={() => {
                        // Other tabs have their own drafts; editing one must
                        // not forget an unconfirmed Ask Agent delivery.
                        if (isAskAgentSelected)
                          askAgentSendTransportRef.current.discardDraft();
                      }}
                      voiceInput={voiceInput}
                      placeholder={
                        isAskAgentSelected ? productCopy.placeholder : undefined
                      }
                      contextMode={
                        visibleQuestion && activeQuestionContextMode
                          ? ({
                              key: `${visibleQuestion.id}:${activeQuestionContextMode.questionId}`,
                              questionId: activeQuestionContextMode.questionId,
                              title: "Adding context to agent question",
                              placeholder:
                                "Add details, paste a screenshot, or attach supporting files…",
                              initialText:
                                activeQuestionContextMode.initialText,
                              focusComposer:
                                activeQuestionContextMode.focusComposer,
                              initialAttachments:
                                activeQuestionAttachments[
                                  activeQuestionContextMode.questionId
                                ]?.paths,
                              initialMedia:
                                activeQuestionAttachments[
                                  activeQuestionContextMode.questionId
                                ]?.media,
                              onSubmit: (
                                text,
                                paths,
                                _displayText,
                                _slashLabel,
                                media,
                              ) => {
                                activeQuestionContextMode.onCommit(text);
                                setQuestionAttachments(
                                  visibleQuestion.id,
                                  activeQuestionContextMode.questionId,
                                  { paths, media: media ?? [] },
                                );
                              },
                              onCancel: () => setQuestionContextMode(null),
                              content: (
                                <QuestionCard
                                  key={`${snapshotOriginRef.current.tabId}:${visibleQuestion.id}:composer`}
                                  id={visibleQuestion.id}
                                  context={visibleQuestion.context}
                                  questions={visibleQuestion.questions}
                                  backgroundTask={
                                    visibleQuestion.backgroundTask
                                  }
                                  modes={modes}
                                  onOpenFile={openFileHandler}
                                  attachmentCounts={Object.fromEntries(
                                    Object.entries(
                                      activeQuestionAttachments,
                                    ).map(([questionId, value]) => [
                                      questionId,
                                      value.paths.length + value.media.length,
                                    ]),
                                  )}
                                  integratedComposer
                                  onComposerStateChange={(next) =>
                                    setQuestionContextMode((current) =>
                                      current?.requestId ===
                                        visibleQuestion.id &&
                                      current.state.revision ===
                                        next.revision &&
                                      current.state.questionId ===
                                        next.questionId
                                        ? current
                                        : {
                                            requestId: visibleQuestion.id,
                                            state: next,
                                          },
                                    )
                                  }
                                  remoteProgress={
                                    remoteQuestionProgress &&
                                    remoteQuestionProgress.id ===
                                      visibleQuestion.id
                                      ? {
                                          step: remoteQuestionProgress.step,
                                          answers:
                                            remoteQuestionProgress.answers,
                                          notes: remoteQuestionProgress.notes,
                                        }
                                      : null
                                  }
                                  onProgressChange={(progress) => {
                                    setLocalQuestionProgress(
                                      visibleQuestion.id,
                                      progress,
                                    );
                                    browserVscodeApi.postMessage({
                                      command: "agentQuestionProgress",
                                      id: visibleQuestion.id,
                                      step: progress.step,
                                      answers: progress.answers,
                                      notes: progress.notes,
                                      origin: questionProgressOriginRef.current,
                                      originTabId:
                                        snapshotOriginRef.current.tabId,
                                    });
                                  }}
                                  onSubmit={(
                                    id,
                                    answers,
                                    notes,
                                    currentAttachments,
                                  ) => {
                                    const attachmentsByQuestion =
                                      currentAttachments
                                        ? {
                                            ...activeQuestionAttachments,
                                            [currentAttachments.questionId]: {
                                              paths: currentAttachments.paths,
                                              media: currentAttachments.media,
                                            },
                                          }
                                        : activeQuestionAttachments;
                                    const attachments = Object.fromEntries(
                                      Object.entries(
                                        attachmentsByQuestion,
                                      ).flatMap(([questionId, value]) => {
                                        const items = [
                                          ...value.paths.map((path) => ({
                                            kind: "file" as const,
                                            name:
                                              path.split(/[\\/]/).pop() || path,
                                            path,
                                          })),
                                          ...value.media.map((media) => ({
                                            kind: media.kind,
                                            name: media.name,
                                            mimeType: media.mimeType,
                                            base64: media.base64,
                                          })),
                                        ];
                                        return items.length > 0
                                          ? [[questionId, items]]
                                          : [];
                                      }),
                                    );
                                    setLocalDismissedQuestionId(id);
                                    setQuestionContextMode(null);
                                    removeQuestionDraft(id);
                                    browserVscodeApi.postMessage({
                                      command: "agentQuestionResponse",
                                      id,
                                      answers,
                                      notes,
                                      attachments,
                                      originTabId:
                                        snapshotOriginRef.current.tabId,
                                    });
                                  }}
                                />
                              ),
                              actions: {
                                canGoBack: activeQuestionContextMode.canGoBack,
                                onBack: activeQuestionContextMode.onBack,
                                primaryLabel:
                                  activeQuestionContextMode.primaryLabel,
                                primaryDisabled:
                                  activeQuestionContextMode.primaryDisabled,
                                onPrimary: activeQuestionContextMode.onPrimary,
                                hidePrimaryAction:
                                  activeQuestionContextMode.hidePrimaryAction,
                              },
                            } satisfies ComposerContextMode)
                          : null
                      }
                      onInterject={
                        !isAskAgentSelected || askAgentInterjectionAvailable
                          ? handleInterject
                          : undefined
                      }
                      onPolishPrompt={
                        isAskAgentSelected ? undefined : handlePolishPrompt
                      }
                      onComposerEvent={
                        isAskAgentSelected
                          ? (event, fields) =>
                              logAskAgentBrowserEvent(
                                `composer.${event}`,
                                fields,
                              )
                          : undefined
                      }
                      onStop={handleStop}
                      streaming={Boolean(streaming)}
                      submitOnEnter={!mobileLayout && !touchInput}
                      reasoningEffort={effectiveReasoningEffort}
                      onSetReasoningEffort={handleSetReasoningEffort}
                      serviceTier={effectiveServiceTier}
                      onSetServiceTier={
                        isAskAgentSelected || !foreground
                          ? undefined
                          : handleSetServiceTier
                      }
                      onExportTranscript={handleExportTranscript}
                      hasMessages={messages.length > 0}
                      vscodeApi={browserVscodeApi}
                      injection={composerInjection}
                      onInjectionConsumed={() => setComposerInjection(null)}
                      slashCommands={slashCommands}
                      mcpSessionId={
                        selectedLogicalTabRef.current?.sessionId ??
                        selectedTabId
                      }
                      onExecuteBuiltinCommand={
                        isAskAgentSelected
                          ? handleAskAgentExecuteBuiltinCommand
                          : handleExecuteBuiltinCommand
                      }
                      modes={isAskAgentSelected ? [] : composerModes}
                      currentMode={foreground?.mode ?? "ask"}
                      currentModel={
                        foreground?.model ?? "ask-agent-unavailable"
                      }
                      currentCondenseThreshold={foreground?.condenseThreshold}
                      availableModels={composerModels}
                      onSwitchMode={
                        isAskAgentSelected ? undefined : handleSwitchMode
                      }
                      onSelectModel={handleSelectModel}
                      onSetCondenseThreshold={
                        isAskAgentSelected
                          ? undefined
                          : handleSetCondenseThreshold
                      }
                      onResetCondenseThreshold={
                        isAskAgentSelected
                          ? undefined
                          : handleResetCondenseThreshold
                      }
                      onSignIn={isAskAgentSelected ? undefined : handleSignIn}
                      agentWriteApproval={
                        isAskAgentSelected
                          ? undefined
                          : (foreground?.agentWriteApproval ?? "prompt")
                      }
                      onSetAgentWriteApproval={
                        isAskAgentSelected ? undefined : handleSetWriteApproval
                      }
                      sessionApprovalMode={snapshot?.approvalMode}
                      onSetSessionApprovalMode={
                        assistantFleet && snapshot?.approvalMode
                          ? handleSetSessionApprovalMode
                          : undefined
                      }
                      commandApprovalPolicy={
                        isAskAgentSelected
                          ? askAgentCommandPolicy.approveForMe
                            ? "approve-for-me"
                            : "safe"
                          : (foreground?.commandApprovalPolicy ?? "safe")
                      }
                      approveForMeTitles={
                        isAskAgentSelected
                          ? {
                              on: "Approve for Me is on: commands and file edits in granted folders run without asking. They still run in the sandbox; agent instruction files, Prompt and Forbidden rules, internet destinations and full terminal access still ask.",
                              off: "Run commands and file edits in granted folders without asking. They still run in the sandbox; agent instruction files, Prompt and Forbidden rules, internet destinations and full terminal access still ask. Can be turned on only on the computer running AgentLink.",
                            }
                          : undefined
                      }
                      configuredCommandApprovalPolicy={
                        isAskAgentSelected
                          ? "safe"
                          : (foreground?.configuredCommandApprovalPolicy ??
                            "safe")
                      }
                      onSetCommandApprovalPolicy={
                        isAskAgentSelected
                          ? (policy) =>
                              void updateAskAgentCommandPolicy({
                                kind: "approve-for-me",
                                enabled: policy === "approve-for-me",
                              })
                          : handleSetCommandApprovalPolicy
                      }
                      autoContinueEnabled={
                        isAskAgentSelected ? false : autoContinueEnabled
                      }
                      onToggleAutoContinue={
                        isAskAgentSelected
                          ? undefined
                          : handleToggleAutoContinue
                      }
                      autoContinueStatus={
                        isAskAgentSelected ? "" : autoContinueStatus
                      }
                      allowAttachments={!isAskAgentSelected}
                      allowMediaPaste={true}
                      mediaPickerSources={
                        isAskAgentSelected && (mobileLayout || touchInput)
                          ? ASK_AGENT_MOBILE_MEDIA_PICKER_SOURCES
                          : undefined
                      }
                      allowUriAttachments={false}
                      allowThinkingToggle={true}
                      allowExportTranscript={isAskAgentSelected}
                      allowFileMentions={!isAskAgentSelected}
                      disabled={
                        !isAskAgentSelected &&
                        foreground?.project?.availability === "unavailable"
                      }
                      disabledReason={
                        !isAskAgentSelected &&
                        foreground?.project?.availability === "unavailable"
                          ? `Project unavailable: ${foreground.project.displayName}`
                          : undefined
                      }
                      sendBlockedReason={browserSendBlockedReason}
                    />
                  </div>
                </div>
              )}
            </div>
          </PaneCard>
        </section>
      </main>
    </div>
  );
}
