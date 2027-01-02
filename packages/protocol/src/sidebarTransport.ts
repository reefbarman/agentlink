import type { ContextHealthSnapshot } from "./contextHealth.js";
import type { SemanticReadinessReason } from "./semanticReadiness.js";

export interface CommandRule {
  pattern: string;
  mode: "prefix" | "regex" | "exact";
  decision?: "allow" | "prompt" | "forbidden";
}

export interface PathRule {
  pattern: string;
  mode: "glob" | "prefix" | "exact";
}

export interface SessionInfo {
  id: string;
  writeApproved: boolean;
  agentWriteApproved?: boolean;
  commandRules: CommandRule[];
  pathRules: PathRule[];
  writeRules: PathRule[];
}

export interface IndexStatusInfo {
  state: "idle" | "discovering" | "indexing" | "error";
  phase?: string;
  current?: number;
  total?: number;
  detail?: string;
  lastCompleted?: {
    filesIndexed: number;
    totalFilesInIndex: number;
    chunksCreated: number;
    totalChunksInIndex: number;
    embeddedChunksInIndex?: number;
    unmeasuredChunksInIndex?: number;
    /** Why embedding stopped early, such as a rejected API key. */
    embeddingError?: string;
    durationMs: number;
    errorCount?: number;
    cancelled?: boolean;
  };
  error?: string;
  readinessReason?: SemanticReadinessReason;
  readinessMessage?: string;
  /** Disk space used by this window's index stores, measured when idle. */
  storeBytes?: number;
}

export type WriteApprovalMode = "prompt" | "session" | "project" | "global";

export interface SidebarState {
  masterBypass: boolean;
  hasWorkspace: boolean;
  /** True when a workspace folder is the AgentLink source repository. */
  isAgentLinkProject?: boolean;
  writeApproval?: WriteApprovalMode;
  globalCommandRules?: CommandRule[];
  projectCommandRules?: CommandRule[];
  globalPathRules?: PathRule[];
  projectPathRules?: PathRule[];
  globalWriteRules?: PathRule[];
  projectWriteRules?: PathRule[];
  settingsWriteRules?: string[];
  activeSessions?: SessionInfo[];
  contextHealth?: ContextHealthSnapshot;
  indexStatus?: IndexStatusInfo;
}

export interface TrackedCallInfo {
  id: string;
  toolName: string;
  displayArgs: string;
  params?: string;
  startedAt: number;
  status: "active" | "completed";
  completedAt?: number;
  parentCallId?: string;
  canContinueInBackground?: boolean;
}

export type FeedbackPriority = "P0" | "P1" | "P2" | "P3";

export const feedbackStates = [
  "waiting",
  "working",
  "pull_request",
  "merged",
  "closed",
  "declined",
  "covered",
  "on_hold",
] as const;
export function isFeedbackPullRequest(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^https:\/\/github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+\/pull\/[1-9]\d*\/?$/.test(
      value,
    )
  );
}

export interface FeedbackStatus {
  id: string;
  /** `not_sent` is set by the client only; Assistant never reports it. */
  state: (typeof feedbackStates)[number] | "not_sent";
  pullRequestUrl?: string;
  reason?: string;
}

/** Longest answer to a `FeedbackDecision`, with the chosen proposal. */
export const MAX_FEEDBACK_ANSWER = 1_000;

/** Something Assistant's automatic work left for the owner to decide. */
export interface FeedbackDecision {
  id: string;
  /** When it was asked; sent back with the answer. */
  askedAt: number;
  kind: "feedback" | "finding" | "idea";
  title: string;
  reason: string;
  question?: string;
  /** Proposals, the recommended one first. */
  options?: string[];
  /** Feedback reports it is about. */
  feedbackIds: string[];
}

export interface FeedbackEntry {
  id: string;
  status?: FeedbackStatus;
  global_index: number;
  timestamp: string;
  tool_name: string;
  feedback: string;
  category?: "bug" | "improvement" | "feature_request";
  suspected_cause?: string;
  suggested_change?: string;
  observed_impact?: string;
  workaround?: string;
  observed_recurrence?: string;
  improvement_signal?: string;
  session_id?: string;
  workspace?: string;
  extension_version: string;
  tool_params?: string;
  tool_result_summary?: string;
  triaged: boolean;
  priority?: FeedbackPriority;
  triaged_at?: string;
  content_capture?: {
    version: number;
    storage: "inline" | "overflow";
    bytes: number;
    sha256: string;
    truncated_fields: string[];
  };
  content_status?:
    | "complete"
    | "preview"
    | "legacy_unverified"
    | "unsupported_capture"
    | "invalid_capture";
}

export type ExtensionMessage =
  | { type: "stateUpdate"; state: SidebarState }
  | { type: "updateToolCalls"; calls: TrackedCallInfo[] }
  | {
      type: "updateFeedback";
      entries: FeedbackEntry[];
      decisions?: FeedbackDecision[];
    }
  | { type: "updateContextHealth"; health: ContextHealthSnapshot }
  | { type: "updateIndexStatus"; status: IndexStatusInfo };

export type RuleEditCommand =
  | "editGlobalRule"
  | "editProjectRule"
  | "editSessionRule"
  | "editGlobalPathRule"
  | "editProjectPathRule"
  | "editGlobalWriteRule"
  | "editProjectWriteRule";

export type RuleRemoveCommand =
  | "removeGlobalRule"
  | "removeProjectRule"
  | "removeSessionRule"
  | "removeGlobalPathRule"
  | "removeProjectPathRule"
  | "removeSessionPathRule"
  | "removeGlobalWriteRule"
  | "removeProjectWriteRule"
  | "removeSessionWriteRule";

type SimpleWebviewCommand =
  | "webviewReady"
  | "openSettings"
  | "openOutput"
  | "openBrowserGateway"
  | "addGlobalRule"
  | "clearAllSessions"
  | "refreshFeedback"
  | "clearAllFeedback"
  | "openFeedbackFile"
  | "rebuildIndex"
  | "cancelIndex"
  | "resumeIndex"
  | "maintainIndex"
  | "embedMissingChunks"
  | "setOpenaiApiKey"
  | "enableSemanticEmbeddings"
  | "disableSemanticEmbeddings"
  | "openSemanticEmbeddingsHelp"
  | "setOpenaiModelsAndEmbeddingsApiKey";

type SessionRuleEditCommand = "editSessionRule";
type NonSessionRuleEditCommand = Exclude<
  RuleEditCommand,
  SessionRuleEditCommand
>;
type RuleEditMessage =
  | {
      [C in NonSessionRuleEditCommand]: {
        command: C;
        pattern: string;
        mode: string;
        decision?: "allow" | "prompt" | "forbidden";
      };
    }[NonSessionRuleEditCommand]
  | {
      command: SessionRuleEditCommand;
      pattern: string;
      mode: string;
      decision?: "allow" | "prompt" | "forbidden";
      sessionId: string;
    };

type SessionRuleRemoveCommand =
  | "removeSessionRule"
  | "removeSessionPathRule"
  | "removeSessionWriteRule";
type NonSessionRuleRemoveCommand = Exclude<
  RuleRemoveCommand,
  SessionRuleRemoveCommand
>;
type RuleRemoveMessage =
  | {
      [C in NonSessionRuleRemoveCommand]: {
        command: C;
        pattern: string;
        mode?: string;
        decision?: "allow" | "prompt" | "forbidden";
      };
    }[NonSessionRuleRemoveCommand]
  | {
      [C in SessionRuleRemoveCommand]: {
        command: C;
        pattern: string;
        mode?: string;
        decision?: "allow" | "prompt" | "forbidden";
        sessionId: string;
      };
    }[SessionRuleRemoveCommand];

type ToolCallControlCommand =
  | "cancelToolCall"
  | "completeToolCall"
  | "continueToolCallInBackground";

type ToolCallControlMessage = {
  [C in ToolCallControlCommand]: { command: C; id: string };
}[ToolCallControlCommand];

export type WebviewCommand =
  | { command: SimpleWebviewCommand }
  | { command: "setWriteApproval"; mode: WriteApprovalMode }
  | RuleEditMessage
  | RuleRemoveMessage
  | { command: "clearSessionRules"; sessionId: string }
  | ToolCallControlMessage
  | { command: "deleteFeedbackEntry"; id: string }
  | {
      command: "answerFeedbackDecision";
      id: string;
      askedAt: number;
      answer: string;
    }
  | {
      command: "triageFeedbackEntry";
      id: string;
      triaged: boolean;
      priority?: FeedbackPriority;
    }
  | { command: "setupSemanticSearch"; reason?: string };

type DataWebviewCommand = Exclude<
  WebviewCommand,
  { command: SimpleWebviewCommand }
>;
type DataWebviewCommandName = DataWebviewCommand["command"];

export interface PostCommand {
  (command: SimpleWebviewCommand): void;
  <C extends DataWebviewCommandName>(
    command: C,
    data: Omit<Extract<DataWebviewCommand, { command: C }>, "command">,
  ): void;
}
