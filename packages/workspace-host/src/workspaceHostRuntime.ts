import {
  createSummarizingContextCondenser,
  createTurnInteractionTokenService,
  projectCondensedHistory,
  type AgentEngine,
  type AgentModelReference,
  type AgentPrincipal,
  type AgentTurnAttachment,
  type AgentTurnEvent,
  type AgentTurnInput,
  type AgentTurnInterjection,
  type AgentTurnResult,
  type AuthorizeToolCallRequest,
  type CoreModelMessage,
  type CoreReasoningEffort,
  type HostTool,
  type HostToolResolveRequest,
  type HostToolResolver,
  type TurnExecutionLimits,
} from "@agentlink/core";
import { ResponsesConversationState } from "@agentlink/core/codex";
import { createModelDiscoveryTool } from "@agentlink/core/model-discovery";
import {
  buildModesOverviewSection,
  formatModeInstructionBlock,
} from "@agentlink/core/system-prompt";
import {
  createNodeHostAgentInstructions,
  createFileNodeHostPersistence,
  createNodeHostAgent,
  createNodeHostLocalFileSystem,
  createNodeHostSessionRecallTools,
  loadModeRules,
  type FileAgentStateRepository,
} from "@agentlink/node-host";
import {
  isBuiltInWorkspaceMode,
  isToolAllowedInWorkspaceMode,
  latestModeInstructionBlock,
  loadWorkspaceModes,
  outOfModeTool,
  resolveWorkspaceMode,
  WORKSPACE_BUILT_IN_MODE_SLUGS,
  workspaceModeAllowsWrites,
  workspaceModePromptCapabilities,
  workspaceModeRunsReadOnlyCommands,
  workspaceToolsForMode,
} from "./workspaceModes.js";
import { randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";

import {
  createWorkspaceArtifactTools,
  type WorkspaceArtifactRoot,
} from "./artifactTools.js";
import {
  isReadOnlyBackgroundTaskClass,
  readWorkspaceBackgroundSessionIds,
  WorkspaceBackgroundSupervisor,
  type WorkspaceBackgroundChange,
} from "./backgroundSupervisor.js";
import { createWorkspaceBackgroundTools } from "./backgroundTools.js";
import {
  createWorkspaceCommandTools,
  isWorkspaceCommandApprovalDisplay,
  type WorkspaceCommandApprovalDisplay,
  type WorkspaceCommandRule,
  type WorkspaceReadOnlyCommandPolicy,
} from "./commandTools.js";
import {
  WorkspaceCommandSupervisor,
  type WorkspaceCommandIdentity,
  type WorkspaceCommandObservation,
  type WorkspaceCommandRecord,
} from "./commandSupervisor.js";
import {
  createWorkspaceFileTools,
  workspaceFileScopesContain,
  type ResolveWorkspaceFileScopes,
  type WorkspaceFileApprovalPolicy,
} from "./fileTools.js";
import { createManagedTypeScriptReadFileEnrichment } from "./workspaceReadFileContext.js";
import {
  createWorkspaceMcpToolApproval,
  createWorkspaceMcpTools,
  isWorkspaceMcpToolApprovalDisplay,
  validateWorkspaceMcpToolApproval,
  type CreateWorkspaceMcpToolsOptions,
  type WorkspaceMcpToolApprovalDisplay,
} from "./mcpTools.js";
import type { WorkspaceMcpConfiguration } from "./mcpConfig.js";
import {
  createWorkspaceSharedMcpTools,
  isWorkspaceSharedMcpToolApproval,
  sameWorkspaceSharedMcpToolApproval,
  type CreateWorkspaceSharedMcpToolsOptions,
  type WorkspaceSharedMcpToolApproval,
} from "./sharedMcpTools.js";
import { getManagedTypeScriptStatus } from "./managedTypeScriptInstaller.js";
import { ManagedTypeScriptService } from "./managedTypeScriptService.js";
import {
  createManagedTypeScriptTools,
  sanitizeManagedTypeScriptResult,
} from "./managedTypeScriptTools.js";
import { WorkspaceMutationCoordinator } from "./mutationCoordinator.js";
import {
  createWorkspaceSessionInteractionTools,
  type CreateWorkspaceSessionInteractionToolsOptions,
  type WorkspaceModeSwitcher,
} from "./sessionInteractionTools.js";
import {
  MAX_MODE_SWITCH_RESUMES,
  buildModeSwitchResumePrompt,
} from "@agentlink/core/interaction-tools";
import {
  createWorkspaceCondenseCompletion,
  createWorkspaceModelRuntime,
  isWorkspaceContextLimitError,
  type WorkspaceModelRequestLimits,
  type WorkspaceProviderConfig,
} from "./modelRuntime.js";
import {
  resolveWorkspaceProject,
  type WorkspaceProjectIdentity,
} from "./projectIdentity.js";
import {
  composeSharedWorkspaceGuidance,
  composeWorkspaceIdentity,
  composeWorkspacePromptProfile,
  resolveWorkspacePromptProfile,
  validateWorkspacePromptIdentity,
  type WorkspacePromptIdentity,
} from "./promptProfile.js";
import type { WorkspaceExecutionBackend } from "./workspaceExecutionBackend.js";

/** Background lifecycles that keep their parent session from being deleted. */
const ACTIVE_BACKGROUND: ReadonlySet<string> = new Set([
  "queued",
  "running",
  "awaiting_approval",
]);

function isSessionNotFound(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    (error as { code?: unknown }).code === "session_not_found"
  );
}

/** What a host's `instructions` function knows about the turn. */
export interface WorkspaceHostInstructionsRequest {
  readonly sessionId: string;
  /** A background child's turn (its input was written by its parent). */
  readonly background: boolean;
  /** The session's messages before this turn. */
  readonly messages: readonly CoreModelMessage[];
  /** The input that starts this turn, when the engine reports it. */
  readonly input: AgentTurnInput | undefined;
}

/** A model's request to change a session's mode, for the user to decide. */
export interface WorkspaceModeSwitchConfirmation {
  readonly sessionId: string;
  /** The target mode's slug and display name. */
  readonly mode: string;
  readonly modeName: string;
  /** Why the model wants to switch, if it said. */
  readonly reason?: string;
  readonly signal?: AbortSignal;
}

export interface WorkspaceModeSwitchDecision {
  readonly approved: boolean;
  /** Why the user declined, returned to the model. */
  readonly rejectionReason?: string;
  /** A message the user typed with their decision. */
  readonly followUp?: string;
}

export interface CreateWorkspaceHostOptions {
  readonly projectRoot: string;
  readonly dataRoot: string;
  /**
   * A stable name for this project's state (sessions, commands, background
   * agents) under `dataRoot/projects/`. Without it the project is known by
   * its folder's path, device and inode, so a restored, copied or moved
   * folder starts with no history. Hosts that keep their own catalogue of
   * projects pass its ID: letters, digits, `.`, `_` and `-`. The key is
   * also the sessions' principal, so state kept under the folder identity
   * is not carried over when a key is first given.
   */
  readonly storageKey?: string;
  /** Optional normal write limit for this project's file-backed session store. */
  readonly sessionStateMaxBytes?: number;
  /** Use per-session snapshots and byte limits instead of one snapshot per project. */
  readonly sessionStatePerSession?: boolean;
  readonly ownerId: string;
  readonly providers: readonly WorkspaceProviderConfig[];
  readonly defaultModel: AgentModelReference;
  /** Offer read-only list_models from this host's live principal-scoped catalog. */
  readonly modelDiscovery?: boolean;
  readonly defaultReasoningEffort?: CoreReasoningEffort;
  readonly requestLimits?: WorkspaceModelRequestLimits;
  /**
   * How much one turn may do (model calls, tool calls, elapsed time, tool
   * output replayed). Without it, the core's defaults for headless turns
   * apply, which suit short tasks only.
   */
  readonly turnLimits?: TurnExecutionLimits;
  /**
   * How long a running turn's lease lasts and how often it is renewed. After
   * a crash, another process can recover the session only once the lease
   * expires. Without it, the core's defaults apply (30 seconds, renewed every
   * 10).
   */
  readonly turnLease?: {
    readonly ttlMs: number;
    readonly renewIntervalMs: number;
  };
  /**
   * Host instructions appended to every prompt. A function is read for
   * each turn, so a host's settings apply without reopening the project,
   * and can add context for that turn (its input and earlier messages).
   */
  readonly instructions?:
    | string
    | ((
        request: WorkspaceHostInstructionsRequest,
      ) => string | undefined | Promise<string | undefined>);
  /**
   * Optional assistant identity. When set, prompts lead with
   * `You are AgentLink, <role>.` for foreground and background sessions.
   */
  readonly promptIdentity?: WorkspacePromptIdentity;
  /**
   * Lead the prompt with VS Code's shared guidance (`@agentlink/core/system-prompt`)
   * for the tools each session actually registers: file edits, `ask_user`,
   * `todo_write`, `set_task_status` and history recall. Off by default, so
   * hosts keep the short standalone prompt until they opt in. A general
   * assistant passes `{ codingAssistant: false }` to leave out the
   * "primarily a coding assistant" rule.
   */
  readonly sharedPromptGuidance?:
    | boolean
    | { readonly codingAssistant?: boolean };
  /**
   * VS Code's agent modes for foreground sessions: Code, Architect, Ask,
   * Debug and Review plus custom modes from the project's `modes.json`
   * (Orchestrate needs tiered background agents and is not offered). Every
   * tool is advertised, as in VS Code, and tools outside the session's mode
   * are refused when called. The mode's instructions travel in a
   * `<current_mode>` block in front of the first message after a change,
   * so the system prompt stays the same across modes. Background children
   * keep their parent's mode.
   */
  readonly modes?: {
    readonly enabled: true;
    /**
     * Lets the model change a foreground session's mode with VS Code's
     * `switch_mode` (the user approves each switch here) and `ask_user`
     * `modeSwitch` (the chosen answer is the approval). Needs
     * `sessionInteractions.askQuestions` for `modeSwitch`. An approved
     * switch ends the turn, and the host continues it in the new mode with
     * VS Code's resume message.
     */
    readonly confirmSwitch?: (
      request: WorkspaceModeSwitchConfirmation,
    ) => Promise<WorkspaceModeSwitchDecision>;
    /** A session's mode changed other than through `setSessionMode`. */
    readonly onSessionModeChanged?: (sessionId: string, mode: string) => void;
  };
  readonly artifacts?: {
    readonly roots: readonly WorkspaceArtifactRoot[];
  };
  /**
   * VS Code's instruction, rule and skill behaviour: `AGENTS.md` /
   * `CLAUDE.md`, `AGENTS.local.md` and rules from the project (and from
   * `~/.agents`, `~/.claude` and `~/.agentlink` unless `homeDir` is null),
   * a budgeted skill catalog in the prompt, and the `load_skill`,
   * `read_skill_resource` and `load_rule` tools. Reads this machine's
   * files. Cannot be combined with `artifacts`.
   */
  readonly agentInstructions?: {
    readonly enabled: true;
    /** Home folder for global sources. Defaults to `os.homedir()`; `null` skips them. */
    readonly homeDir?: string | null;
    /** Built-in skill folders this host ships. Defaults to none. */
    readonly builtinSkillDirs?: readonly string[];
  };
  /**
   * VS Code's `search_session_history` and `read_session_excerpt` over the
   * session's stored transcript (earlier turns; the current turn is already
   * in context).
   */
  readonly sessionRecall?: { readonly enabled: true };
  /**
   * VS Code's context condensing. Before a turn's first request, history
   * near the model's limit is summarised with VS Code's summariser and
   * default thresholds; a request the provider rejects as too long is
   * retried once after condensing. Summaries are kept in the transcript and
   * point the model at the recall tools, so this requires `sessionRecall`.
   * The model can also condense in the middle of a turn, and
   * `condenseSession` condenses on request (VS Code's /condense).
   */
  readonly condense?: {
    readonly enabled: true;
    /**
     * Per-model thresholds (fraction of usable input, keyed by model ID),
     * like VS Code's `modelCondenseThresholds`. Read before every check.
     */
    readonly thresholds?: () => Readonly<Record<string, number>> | undefined;
  };
  /**
   * Where project file access, search, git status and `execute_command`
   * processes run. Defaults to this machine. Supplying one with commands
   * enabled requires an explicit `commands.resolveEnvironment` so the host
   * process environment is never forwarded implicitly. Project identity,
   * ownership, language services, MCP servers and artifacts still run on
   * the host; a backend is not an isolation boundary by itself.
   */
  readonly executionBackend?: WorkspaceExecutionBackend;
  readonly files?: {
    readonly enabled: true;
    readonly approvalPolicy?: WorkspaceFileApprovalPolicy;
    readonly resolveScopes?: ResolveWorkspaceFileScopes;
    readonly ripgrepExecutable?: string;
  };
  readonly commands?: {
    readonly enabled: true;
    readonly shellExecutable?: string;
    /**
     * Absolute folder inside the project that commands are confined to
     * (their default and allowed working directories). Defaults to the
     * project root.
     */
    readonly root?: string;
    /** Required when a top-level `executionBackend` is supplied. */
    readonly resolveEnvironment?: () =>
      | NodeJS.ProcessEnv
      | Promise<NodeJS.ProcessEnv>;
    /**
     * What `execute_command`'s `env` may do: `allow` (default) sets any
     * variable, `add_only` refuses a variable the host environment already
     * has, so host-set values (proxy settings, tokens) cannot be replaced.
     */
    readonly environmentOverrides?: "allow" | "add_only";
    /**
     * A read-only command policy for a session, such as `refuse` for a
     * reviewer that must not change anything. Commands VS Code's read-only
     * check clears then run without asking. Sessions in a mode with VS
     * Code's `read-only-command` group (Ask) use `prompt` without this.
     */
    readonly readOnlyCommands?: (request: {
      readonly sessionId: string;
      readonly turnId: string;
    }) => WorkspaceReadOnlyCommandPolicy | undefined;
    readonly hasSessionGrant?: (
      proposal: WorkspaceCommandApprovalDisplay,
      request: { readonly sessionId: string; readonly turnId: string },
    ) => boolean;
    /**
     * `hasSessionGrant` also covers background commands. Off by default:
     * they always ask, because files can change while they run. For a folder
     * nobody else edits, such as a task's own clone.
     */
    readonly grantsCoverBackground?: boolean;
  };
  readonly languageIntelligence?: {
    readonly enabled: true;
  };
  /**
   * Read-only structural code index tools (`get_repo_map`,
   * `get_module_neighbors`) built by the host. The factory receives the
   * canonical project root and the session's file-scope resolver (a
   * background child's narrower scopes included), so the tools only show
   * files the session may read. Not offered with an `executionBackend`:
   * the index reads this machine's files, never a substitute for the
   * backend's.
   */
  readonly structuralIndex?: (context: {
    readonly projectRoot: string;
    readonly resolveScopes: ResolveWorkspaceFileScopes;
  }) => HostToolResolver;
  readonly background?: {
    readonly enabled: true;
    /**
     * Children a foreground session may run at once: 1 to 8, default 2.
     */
    readonly maxActiveChildren?: number;
    /**
     * Named models a parent can request with `model_role` when it spawns a
     * child, for example `review`. Children otherwise use the parent's model.
     */
    readonly modelRoles?: Readonly<Record<string, AgentModelReference>>;
    /**
     * A child's commands and file writes use its parent's session grant, so
     * they run without asking when the parent's would. Off by default: every
     * child command and write pauses for the foreground. Children stay inside
     * their file scopes, protected paths and command rules still apply, and
     * MCP calls still ask.
     */
    readonly inheritSessionGrants?: boolean;
    readonly onApprovalAvailable?: (request: {
      readonly parentSessionId: string;
      readonly childSessionId: string;
    }) => void;
    /** Lifecycle, phase, or current-tool changes of a child (no output text). */
    readonly onAgentChanged?: (change: WorkspaceBackgroundChange) => void;
  };
  /** Session todos are rebuilt from the stored transcript by the host. */
  readonly sessionInteractions?: Omit<
    CreateWorkspaceSessionInteractionToolsOptions,
    "readTranscript"
  >;
  readonly sharedMcp?: Omit<CreateWorkspaceSharedMcpToolsOptions, "secret"> & {
    readonly hasSessionGrant?: (
      proposal: WorkspaceSharedMcpToolApproval,
      request: { readonly sessionId: string; readonly turnId: string },
    ) => boolean | Promise<boolean>;
  };
  readonly mcp?: Omit<
    CreateWorkspaceMcpToolsOptions,
    "operationDigestSecret" | "projectRoot"
  > & {
    readonly authorizeToolCall?: (
      proposal: WorkspaceMcpToolApprovalDisplay,
      request: { readonly sessionId: string; readonly turnId: string },
    ) => boolean | Promise<boolean>;
  };
  /**
   * Extra host-built tools offered every turn, after the built-in ones (for
   * example web tools). They must not need authorization: they run without
   * the owner's approval, so only read-only tools belong here.
   */
  readonly hostTools?: HostToolResolver;
  /**
   * Host-built tools that always need the owner's approval, whatever the
   * session's approval mode (for example scheduling a job).
   */
  readonly approvalHostTools?: WorkspaceApprovalHostTools;
  /**
   * The private cause of a failed turn, before it is replaced by the safe
   * public error in events. The host decides what, if anything, to keep.
   */
  readonly onTurnError?: (report: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly error: unknown;
    readonly publicError: { readonly code: string; readonly message: string };
  }) => void;
}

/**
 * Tools whose every call is checked and described by the host, then
 * approved or denied by the owner. The host can refuse a call, and can
 * allow one only when `prepare` says so for a foreground session (for
 * example repeat work the owner already approved); a background child's
 * call always goes to the owner.
 */
export interface WorkspaceApprovalHostTools {
  /** Names of the tools `resolveTools` offers, known before any turn. */
  readonly toolNames: readonly string[];
  /** Each tool must have `authorization: "required"`. */
  readonly resolveTools: HostToolResolver;
  /**
   * Check a call and describe it for the approval card. `preparedInput`,
   * when given, is what runs after approval, unchanged.
   */
  readonly prepare: (
    request: AuthorizeToolCallRequest,
  ) => WorkspaceHostToolApproval | Promise<WorkspaceHostToolApproval>;
  /** Before an approved call runs: whether it still applies. */
  readonly validatePending?: (request: {
    readonly sessionId: string;
    readonly toolName: string;
    readonly input: Readonly<Record<string, unknown>>;
  }) =>
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: string }
    | Promise<
        { readonly ok: true } | { readonly ok: false; readonly reason: string }
      >;
}

export type WorkspaceHostToolApproval =
  | { readonly decision: "deny"; readonly reason: string }
  | {
      /**
       * `allow` runs the call without a card, with `preparedInput`. In a
       * background child it is shown to the owner as `require_user`.
       */
      readonly decision: "require_user" | "allow";
      readonly summary: string;
      readonly displayContent?: unknown;
      readonly preparedInput?: Readonly<Record<string, unknown>>;
    };

export interface WorkspaceHostSession {
  readonly sessionId: string;
  readonly updatedAt: number;
  readonly model: AgentModelReference | undefined;
  readonly reasoningEffort: CoreReasoningEffort | undefined;
  /** The session's mode slug, when modes are enabled and one was chosen. */
  readonly mode?: string;
  readonly state: string;
}

/** A mode a session can use, from `listModes`. */
export interface WorkspaceModeSummary {
  readonly slug: string;
  readonly name: string;
  readonly custom: boolean;
  /** Whether the mode's tools can change project files. */
  readonly writes: boolean;
}

export interface WorkspaceHost {
  readonly project: WorkspaceProjectIdentity;
  /** Committed snapshot usage, or largest session and available disk bytes in per-session mode. */
  sessionStateUsage(): ReturnType<FileAgentStateRepository["stateUsage"]>;
  readonly principal: AgentPrincipal;
  readonly engine: AgentEngine;
  languageStatus(): ReturnType<ManagedTypeScriptService["status"]>;
  listCommands(
    identity?: Omit<WorkspaceCommandIdentity, "ownerId">,
  ): readonly WorkspaceCommandRecord[];
  observeCommand(
    commandId: string,
    identity?: Omit<WorkspaceCommandIdentity, "ownerId">,
    options?: { readonly offset?: number; readonly limitBytes?: number },
  ): WorkspaceCommandObservation;
  stopCommand(
    commandId: string,
    identity?: Omit<WorkspaceCommandIdentity, "ownerId">,
  ): Promise<WorkspaceCommandRecord>;
  listCommandRules(): readonly WorkspaceCommandRule[];
  addCommandRule(rule: WorkspaceCommandRule): Promise<void>;
  acknowledgeBackgroundCommand(commandId: string): void;
  readMcpConfiguration(): Promise<WorkspaceMcpConfiguration | undefined>;
  isBackgroundSession(sessionId: string): boolean;
  listBackgroundAgents(
    parentSessionId: string,
  ): ReturnType<WorkspaceBackgroundSupervisor["list"]>;
  /**
   * Read a background child's transcript through its parent. Throws
   * `background_child_not_owned` unless the child belongs to that parent.
   */
  readBackgroundAgentSession(
    parentSessionId: string,
    childSessionId: string,
  ): ReturnType<AgentEngine["sessions"]["hydrate"]>;
  listBackgroundApprovals(
    parentSessionId: string,
  ): ReturnType<WorkspaceBackgroundSupervisor["listPendingApprovals"]>;
  requestBackgroundApproval(
    request: Parameters<
      WorkspaceBackgroundSupervisor["requestForegroundApproval"]
    >[0],
  ): ReturnType<WorkspaceBackgroundSupervisor["requestForegroundApproval"]>;
  respondToBackgroundApproval(
    request: Parameters<WorkspaceBackgroundSupervisor["respondToApproval"]>[0],
  ): ReturnType<WorkspaceBackgroundSupervisor["respondToApproval"]>;
  steerBackgroundAgent(
    request: Parameters<WorkspaceBackgroundSupervisor["steer"]>[0],
  ): ReturnType<WorkspaceBackgroundSupervisor["steer"]>;
  stopBackgroundAgent(
    request: Parameters<WorkspaceBackgroundSupervisor["stop"]>[0],
  ): ReturnType<WorkspaceBackgroundSupervisor["stop"]>;
  close(): Promise<void>;
  createSession(options?: {
    readonly sessionId?: string;
    readonly model?: AgentModelReference;
    readonly reasoningEffort?: CoreReasoningEffort;
    /** Requires the `modes` option. */
    readonly mode?: string;
  }): Promise<{ readonly sessionId: string }>;
  /** Modes a session can use. Empty without the `modes` option. */
  listModes(): Promise<readonly WorkspaceModeSummary[]>;
  /**
   * Change an idle session's mode. Requires the `modes` option; throws
   * `unknown_mode` for a slug `listModes` does not offer.
   */
  setSessionMode(sessionId: string, mode: string): Promise<void>;
  listSessions(): Promise<readonly WorkspaceHostSession[]>;
  readSession(
    sessionId: string,
  ): ReturnType<AgentEngine["sessions"]["hydrate"]>;
  setSessionModel(sessionId: string, model: AgentModelReference): Promise<void>;
  setSessionReasoningEffort(
    sessionId: string,
    reasoningEffort: CoreReasoningEffort,
  ): Promise<void>;
  listModels(): ReturnType<AgentEngine["models"]["listCatalog"]>;
  readSessionInteractions(sessionId: string): {
    readonly todos: readonly import("@agentlink/protocol/chat-transcript").TodoItem[];
  };
  deleteSession(sessionId: string): Promise<void>;
  recoverInterrupted(sessionId: string): Promise<void>;
  revalidatePendingInteraction(
    sessionId: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; reason: string }>;
  resumeInteraction(
    sessionId: string,
    decision: "allow" | "deny",
    options?: WorkspaceResumeInteractionOptions,
  ): Promise<AgentTurnResult>;
  runTurn(
    sessionId: string,
    text: string,
    options?: {
      readonly attachments?: readonly AgentTurnAttachment[];
      readonly signal?: AbortSignal;
      readonly onEvent?: (event: AgentTurnEvent) => void;
      /** Messages the user sent while the turn runs, admitted into it. */
      readonly takeInterjections?: () => readonly AgentTurnInterjection[];
    },
  ): Promise<AgentTurnResult>;
  cancel(sessionId: string, reason?: string): Promise<void>;
  /**
   * Summarise an idle session's history now, as VS Code's /condense does.
   * Requires the `condense` option; `cancel` stops it.
   */
  condenseSession(
    sessionId: string,
    options?: {
      readonly signal?: AbortSignal;
      /**
       * Only if over the automatic threshold, as VS Code does after a
       * threshold change; otherwise `not_needed`.
       */
      readonly ifOverThreshold?: boolean;
    },
  ): Promise<WorkspaceCondenseResult>;
}

export type WorkspaceCondenseResult =
  | { readonly status: "not_needed" }
  | {
      readonly status: "condensed";
      /** Estimated input of the next request, before and after. */
      readonly previousInputTokens: number;
      readonly estimatedInputTokens: number;
    }
  | { readonly status: "failed"; readonly message: string }
  | { readonly status: "cancelled" };

export async function createWorkspaceHost(
  options: CreateWorkspaceHostOptions,
): Promise<WorkspaceHost> {
  if (options.promptIdentity) {
    validateWorkspacePromptIdentity(options.promptIdentity);
  }
  if (options.artifacts && options.agentInstructions) {
    throw new Error("agent_instructions_and_artifacts_are_exclusive");
  }
  if (options.condense && !options.sessionRecall) {
    throw new Error("condense_requires_session_recall");
  }
  if (
    options.executionBackend &&
    options.commands &&
    !options.commands.resolveEnvironment
  ) {
    throw new Error(
      "A command execution backend requires an explicit resolveEnvironment",
    );
  }
  const resolved = await resolveWorkspaceProject(options.projectRoot);
  const project: WorkspaceProjectIdentity =
    options.storageKey === undefined
      ? resolved
      : { ...resolved, id: validStorageKey(options.storageKey) };
  const principal: AgentPrincipal = {
    tenantId: "local",
    subjectId: project.id,
  };
  const projectDataRoot = path.join(options.dataRoot, "projects", project.id);

  const backgroundStateDirectory = path.join(projectDataRoot, "background");
  const durableBackgroundSessionIds = await readWorkspaceBackgroundSessionIds(
    backgroundStateDirectory,
  );
  const commandOwnerId = `workspace:${project.id}`;
  const persistence = createFileNodeHostPersistence({
    state: {
      directory: path.join(projectDataRoot, "sessions"),
      ...(options.sessionStatePerSession ? { perSession: true } : {}),
      ...(options.sessionStateMaxBytes === undefined
        ? {}
        : { maxStateBytes: options.sessionStateMaxBytes }),
    },
  });
  if (options.background && !options.files) {
    throw new Error("Background writers require file tools");
  }
  const approvalSecret =
    options.files ||
    options.commands ||
    options.mcp ||
    options.sharedMcp ||
    options.background ||
    options.approvalHostTools
      ? await readOrCreateApprovalKey(projectDataRoot)
      : undefined;
  const approvalHostTools = options.approvalHostTools;
  const approvalToolNames = new Set(approvalHostTools?.toolNames ?? []);
  const responsesConversationStates = new Map<
    string,
    ResponsesConversationState
  >();
  const getResponsesConversationState = (
    sessionId: string,
  ): ResponsesConversationState => {
    let state = responsesConversationStates.get(sessionId);
    if (!state) {
      state = new ResponsesConversationState();
      responsesConversationStates.set(sessionId, state);
    }
    return state;
  };
  const disposeResponsesConversationState = (sessionId: string): void => {
    responsesConversationStates.get(sessionId)?.dispose();
    responsesConversationStates.delete(sessionId);
  };
  const pruneResponsesConversationStates = async (): Promise<void> => {
    if (responsesConversationStates.size === 0) return;
    const sessions = await engine.sessions.list({ principal });
    const liveSessionIds = new Set(
      sessions.map((session) => session.sessionId),
    );
    for (const sessionId of responsesConversationStates.keys()) {
      if (!liveSessionIds.has(sessionId)) {
        disposeResponsesConversationState(sessionId);
      }
    }
  };
  const runtime = createWorkspaceModelRuntime({
    ownerId: options.ownerId,
    providers: options.providers,
    limits: options.requestLimits,
  });
  const mutations = new WorkspaceMutationCoordinator();
  const hostFileSystem =
    options.executionBackend?.fileSystem ?? createNodeHostLocalFileSystem();
  let backgroundSupervisor: WorkspaceBackgroundSupervisor | undefined;
  const inheritSessionGrants =
    options.background?.inheritSessionGrants === true;
  /** A child's grant check asks about its parent; others are unchanged. */
  const grantRequest = <T extends { readonly sessionId: string }>(
    request: T,
  ): T => {
    const parentSessionId = backgroundSupervisor?.getRecordForSession(
      request.sessionId,
    )?.parentSessionId;
    return parentSessionId
      ? { ...request, sessionId: parentSessionId }
      : request;
  };
  const supervisor = options.commands
    ? await WorkspaceCommandSupervisor.create({
        stateDirectory: path.join(projectDataRoot, "commands"),
        ownerId: commandOwnerId,
        executionBackend: options.executionBackend,
      })
    : undefined;
  const commandTools =
    options.commands && supervisor
      ? await createWorkspaceCommandTools({
          projectRoot: project.root,
          ...(options.commands.root
            ? { commandRoot: options.commands.root }
            : {}),
          ownerId: commandOwnerId,
          supervisor,
          mutations,
          stateDirectory: path.join(projectDataRoot, "commands"),
          shellExecutable: options.commands.shellExecutable,
          environmentDigestSecret: approvalSecret!,
          resolveEnvironment: options.commands.resolveEnvironment,
          ...(options.commands.environmentOverrides
            ? { environmentOverrides: options.commands.environmentOverrides }
            : {}),
          readOnlyCommands: async (request) => {
            // A background child follows its parent's policy.
            // A review or research child runs only commands VS Code's
            // read-only check clears and refuses the rest, as VS Code's
            // review and research profiles do, whatever its parent allows.
            const child = backgroundSupervisor?.getRecordForSession(
              request.sessionId,
            );
            if (child && isReadOnlyBackgroundTaskClass(child.taskClass)) {
              return "refuse";
            }
            const hosted = options.commands?.readOnlyCommands?.(
              grantRequest(request),
            );
            if (hosted) return hosted;
            if (!options.modes) return undefined;
            const { mode } = await readSessionMode(request.sessionId);
            return workspaceModeRunsReadOnlyCommands(mode)
              ? "prompt"
              : undefined;
          },
          hasSessionGrant:
            inheritSessionGrants && options.commands.hasSessionGrant
              ? (proposal, request) =>
                  options.commands!.hasSessionGrant!(
                    proposal,
                    grantRequest(request),
                  )
              : options.commands.hasSessionGrant,
          ...(options.commands.grantsCoverBackground
            ? { grantsCoverBackground: true }
            : {}),
          requiresApproval: (_proposal, request) =>
            !inheritSessionGrants &&
            backgroundSupervisor?.getRecordForSession(request.sessionId) !==
              undefined,
          resolveBackgroundOwnerSessionId: (request) =>
            backgroundSupervisor?.getRecordForSession(request.sessionId)
              ?.parentSessionId,
        })
      : undefined;
  const artifactTools = options.artifacts
    ? createWorkspaceArtifactTools({ roots: options.artifacts.roots })
    : undefined;
  const agentInstructions = options.agentInstructions
    ? createNodeHostAgentInstructions({
        projectRoot: project.root,
        homeDir: options.agentInstructions.homeDir,
        builtinSkillDirs: options.agentInstructions.builtinSkillDirs,
        // With modes, each mode's rules travel in its <current_mode> block.
        ...(options.modes ? { includeModeRules: false } : {}),
      })
    : undefined;
  let engine!: AgentEngine;
  const sessionRecallTools = options.sessionRecall
    ? createNodeHostSessionRecallTools({
        readTranscript: async (request) =>
          (await engine.sessions.hydrate(request)).record.messages,
      })
    : undefined;
  backgroundSupervisor = options.background
    ? await WorkspaceBackgroundSupervisor.create({
        stateDirectory: backgroundStateDirectory,
        projectRoot: project.root,
        projectId: project.id,
        maxActiveChildren: options.background.maxActiveChildren,
        // Children report through VS Code's background set_task_status
        // whenever the session interaction tools are on.
        childFinalStatus: options.sessionInteractions !== undefined,
        // A child spawned without read_paths reads what its parent can.
        ...(options.files?.resolveScopes
          ? {
              resolveParentReadScopes: async (request) =>
                (
                  await options.files!.resolveScopes!({
                    principal,
                    sessionId: request.parentSessionId,
                    turnId: request.parentTurnId,
                  })
                ).map((scope) => ({ path: scope.path, kind: scope.kind })),
            }
          : {}),
        onApprovalAvailable: options.background.onApprovalAvailable,
        onAgentChanged: options.background.onAgentChanged,
        createChildSession: async (request) => {
          const parent = await engine.sessions.read({
            principal,
            sessionId: request.parentSessionId,
          });
          if (!parent.ok)
            throw new Error("background_parent_session_not_found");
          const model = request.model ?? parent.record.selectedModel;
          const reasoningEffort =
            request.reasoningEffort ?? parent.record.reasoningEffort;
          // A child works in its parent's mode, unless its task class has
          // its own (Review for reviews, Ask for research).
          const mode = options.modes
            ? (request.mode ?? parent.record.mode)
            : undefined;
          const created = await engine.sessions.create({
            principal,
            model,
            reasoningEffort,
            ...(mode !== undefined ? { mode } : {}),
          });
          return {
            sessionId: created.record.sessionId,
            model,
            reasoningEffort,
            ...(options.modes && request.mode !== undefined
              ? { mode: request.mode }
              : {}),
          };
        },
        validateScopes: async (request) => {
          const parentScopes = options.files?.resolveScopes
            ? await options.files.resolveScopes({
                principal,
                sessionId: request.parentSessionId,
                turnId: request.parentTurnId,
              })
            : [
                {
                  path: ".",
                  kind: "directory" as const,
                  access: "read_write" as const,
                },
              ];
          return await workspaceFileScopesContain(
            project.root,
            parentScopes,
            request.scopes,
            hostFileSystem,
          );
        },
        runTurn: async (sessionId, text, runOptions) => {
          const stream = engine.sessions.runTurn(
            {
              principal,
              sessionId,
              input: {
                text: await withModeBlock(sessionId, text),
                attachments: undefined,
              },
              model: undefined,
            },
            {
              signal: runOptions.signal,
              modelRequest: {
                conversationState: getResponsesConversationState(sessionId),
              },
            },
          );
          return await collectTurn(stream, runOptions.onEvent);
        },
        resumeInteraction: async (sessionId, decision, runOptions) =>
          await resumeWorkspaceInteraction(
            engine,
            principal,
            sessionId,
            decision,
            revalidatePendingInteractionInternal,
            runOptions,
            getResponsesConversationState(sessionId),
          ),
        cancelSession: async (sessionId, reason) => {
          await engine.sessions.cancel({ principal, sessionId, reason });
        },
      })
    : undefined;
  const backgroundTools = backgroundSupervisor
    ? createWorkspaceBackgroundTools({
        supervisor: backgroundSupervisor,
        isForegroundSession: (sessionId) =>
          backgroundSupervisor.getRecordForSession(sessionId) === undefined,
        ...(options.background?.modelRoles
          ? { modelRoles: options.background.modelRoles }
          : {}),
      })
    : undefined;
  const sharedMcpOptions = options.sharedMcp;
  const sharedMcpTools = sharedMcpOptions
    ? createWorkspaceSharedMcpTools({
        ...sharedMcpOptions,
        secret: approvalSecret!,
        runOutsideExclusive: (operation) =>
          mutations.outsideExclusive(operation),
        authorizeAdmission: (proposal, request) =>
          mutations.outsideExclusive(() =>
            sharedMcpOptions.authorizeAdmission(proposal, request),
          ),
        authorizeLaunch: (proposal, request) =>
          mutations.outsideExclusive(() =>
            sharedMcpOptions.authorizeLaunch(proposal, request),
          ),
        authorizeNetwork: (proposal, request) =>
          mutations.outsideExclusive(() =>
            sharedMcpOptions.authorizeNetwork(proposal, request),
          ),
      })
    : undefined;
  const mcpTools = options.mcp
    ? createWorkspaceMcpTools({
        ...options.mcp,
        projectRoot: project.root,
        operationDigestSecret: approvalSecret!,
        authorizeLaunch: options.mcp.authorizeLaunch
          ? (request) =>
              mutations.outsideExclusive(() =>
                Promise.resolve(options.mcp!.authorizeLaunch!(request)),
              )
          : undefined,
        authorizeNetwork: options.mcp.authorizeNetwork
          ? (request) =>
              mutations.outsideExclusive(() =>
                Promise.resolve(options.mcp!.authorizeNetwork!(request)),
              )
          : undefined,
        authorizeOAuthNetwork: options.mcp.authorizeOAuthNetwork
          ? (request) =>
              mutations.outsideExclusive(() =>
                Promise.resolve(options.mcp!.authorizeOAuthNetwork!(request)),
              )
          : undefined,
      })
    : undefined;
  const resolveHostFileScopes: ResolveWorkspaceFileScopes = async (request) => {
    const child = backgroundSupervisor?.getRecordForSession(request.sessionId);
    if (child) {
      const childScopes = child.scopes.map((scope) => ({
        path: scope.path,
        kind: scope.kind,
        access: scope.access,
      }));
      const parentScopes = options.files?.resolveScopes
        ? await options.files.resolveScopes({
            principal,
            sessionId: child.parentSessionId,
            turnId: child.parentTurnId,
          })
        : [
            {
              path: ".",
              kind: "directory" as const,
              access: "read_write" as const,
            },
          ];
      return (await workspaceFileScopesContain(
        project.root,
        parentScopes,
        childScopes,
        hostFileSystem,
      ))
        ? childScopes
        : [];
    }
    return options.files?.resolveScopes
      ? await options.files.resolveScopes(request)
      : [{ path: ".", kind: "directory", access: "read_write" }];
  };
  const languageService = options.languageIntelligence
    ? new ManagedTypeScriptService({
        projectRoot: project.root,
        dataRoot: options.dataRoot,
      })
    : undefined;
  const canReadLanguagePath = async (
    request: Parameters<ResolveWorkspaceFileScopes>[0],
    relativePath: string,
  ): Promise<boolean> => {
    const scopes = await resolveHostFileScopes(request);
    return await workspaceFileScopesContain(
      project.root,
      scopes,
      [{ path: relativePath, kind: "file", access: "read" }],
      hostFileSystem,
    );
  };
  const languageTools = languageService
    ? createManagedTypeScriptTools({
        projectRoot: project.root,
        service: languageService,
        canReadPath: canReadLanguagePath,
      })
    : undefined;
  const structuralIndexTools =
    options.structuralIndex && !options.executionBackend
      ? options.structuralIndex({
          projectRoot: project.root,
          resolveScopes: resolveHostFileScopes,
        })
      : undefined;
  const fileTools = options.files
    ? createWorkspaceFileTools({
        projectRoot: project.root,
        // Unless the host lets children inherit it, a background child never
        // has a session grant: its writes pause for the foreground, like its
        // commands and MCP calls.
        approvalPolicy: options.files.approvalPolicy?.hasSessionGrant
          ? {
              hasSessionGrant: (proposal, request) =>
                (inheritSessionGrants ||
                  backgroundSupervisor?.getRecordForSession(
                    request.sessionId,
                  ) === undefined) &&
                options.files!.approvalPolicy!.hasSessionGrant!(
                  proposal,
                  grantRequest(request),
                ),
            }
          : options.files.approvalPolicy,
        resolveScopes: resolveHostFileScopes,
        ripgrepExecutable: options.files.ripgrepExecutable,
        executionBackend: options.executionBackend,
        processOwnerId: commandOwnerId,
        enrichReadFileContext: languageService
          ? async (request, relativePath, contextOptions) => {
              const filePath = path.join(project.root, relativePath);
              const canReadResultPath = (resultPath: string) =>
                canReadLanguagePath(request, resultPath);
              const [diagnostics, symbols] = await Promise.all([
                languageService
                  .diagnostics(filePath, contextOptions.signal)
                  .then((result) =>
                    sanitizeManagedTypeScriptResult(
                      result,
                      project.root,
                      canReadResultPath,
                    ),
                  ),
                contextOptions.includeSymbols
                  ? languageService
                      .symbols(filePath, contextOptions.signal)
                      .then((result) =>
                        sanitizeManagedTypeScriptResult(
                          result,
                          project.root,
                          canReadResultPath,
                        ),
                      )
                  : undefined,
              ]);
              return createManagedTypeScriptReadFileEnrichment(
                diagnostics,
                symbols,
              );
            }
          : undefined,
        onFileCommitted: languageService
          ? async (_request, relativePath) => {
              await languageService
                .synchronizeFile(path.join(project.root, relativePath))
                .catch(() => undefined);
            }
          : undefined,
        canWritePath: async (request, relativePath) => {
          if (!(
            backgroundSupervisor?.assertWriteAllowed(
              request.sessionId,
              relativePath,
            ) ?? true
          )) {
            return false;
          }
          const child = backgroundSupervisor?.getRecordForSession(
            request.sessionId,
          );
          if (!child) return true;
          const parentScopes = options.files?.resolveScopes
            ? await options.files.resolveScopes({
                principal,
                sessionId: child.parentSessionId,
                turnId: child.parentTurnId,
              })
            : [
                {
                  path: ".",
                  kind: "directory" as const,
                  access: "read_write" as const,
                },
              ];
          return await workspaceFileScopesContain(
            project.root,
            parentScopes,
            [{ path: relativePath, kind: "file", access: "read_write" }],
            hostFileSystem,
          );
        },
        mutations,
      })
    : undefined;
  // Approved model-requested switches waiting for the turn to end: the mode
  // can only be stored while the session is idle. Until then the session
  // already works under the new mode's tools.
  const pendingModeSwitches = new Map<
    string,
    {
      readonly mode: string;
      readonly reason?: string;
      readonly followUp?: string;
    }
  >();
  const confirmModeSwitch = options.modes?.confirmSwitch;
  const modeSwitcher: WorkspaceModeSwitcher | undefined = confirmModeSwitch
    ? {
        available: (sessionId) => !isBackgroundSession(sessionId),
        switchMode: async ({ sessionId, mode, reason, silent, signal }) => {
          const slug = await requireOfferedMode(mode);
          const target = (await listWorkspaceModes()).find(
            (candidate) => candidate.slug === slug,
          )!;
          let followUp: string | undefined;
          if (!silent) {
            const decision = await confirmModeSwitch({
              sessionId,
              mode: slug,
              modeName: target.name,
              ...(reason ? { reason } : {}),
              ...(signal ? { signal } : {}),
            });
            followUp = decision.followUp?.trim() || undefined;
            if (!decision.approved) {
              return {
                approved: false,
                mode: slug,
                ...(decision.rejectionReason
                  ? { rejectionReason: decision.rejectionReason }
                  : {}),
                ...(followUp ? { followUp } : {}),
              };
            }
          }
          pendingModeSwitches.set(sessionId, {
            mode: slug,
            ...(reason ? { reason } : {}),
            ...(followUp ? { followUp } : {}),
          });
          return {
            approved: true,
            mode: slug,
            ...(followUp ? { followUp } : {}),
          };
        },
      }
    : undefined;
  const sessionInteractionTools = options.sessionInteractions
    ? createWorkspaceSessionInteractionTools({
        ...options.sessionInteractions,
        ...(modeSwitcher ? { modeSwitch: modeSwitcher } : {}),
        ...(backgroundSupervisor
          ? {
              backgroundFinalStatus: {
                delegation: (sessionId: string) => {
                  const child =
                    backgroundSupervisor!.getRecordForSession(sessionId);
                  return child
                    ? child.expectedResult
                      ? { expectedResult: child.expectedResult }
                      : {}
                    : undefined;
                },
                record: (sessionId, marker) =>
                  backgroundSupervisor!.recordFinalStatus(sessionId, marker),
              },
            }
          : {}),
        readTranscript: async (sessionId) =>
          (await engine.sessions.hydrate({ principal, sessionId })).record
            .messages,
      })
    : undefined;
  // The tool names the shared prompt guidance may mention, from the same
  // resolvers the turn uses. MCP, web, language and index tools are not
  // resolved here: the guidance never names them.
  const resolvePromptToolNames = async (
    request: HostToolResolveRequest<typeof principal>,
  ): Promise<string[]> => {
    const groups = await Promise.all([
      fileTools?.resolveTools(request),
      commandTools?.resolveTools(request),
      backgroundTools?.resolveTools(request),
      sessionInteractionTools?.resolveTools(request),
      sessionRecallTools?.resolveTools(request),
    ]);
    return groups.flatMap((tools) =>
      (tools ?? []).map((tool) => tool.definition.name),
    );
  };

  // The `modes` option. Custom modes are read again each time, so edits to
  // modes.json apply from the next turn, as VS Code's file watcher does.
  const listWorkspaceModes = async () =>
    options.modes ? await loadWorkspaceModes(project.root, hostFileSystem) : [];
  const readSessionMode = async (sessionId: string) => {
    const current = await engine.sessions.read({ principal, sessionId });
    if (!current.ok) throw new Error("session_not_found");
    return {
      mode: resolveWorkspaceMode(
        pendingModeSwitches.get(sessionId)?.mode ?? current.record.mode,
        await listWorkspaceModes(),
      ),
      record: current.record,
    };
  };
  // Store a switch the turn approved, once the session is idle again. The
  // pending entry stays (and keeps governing the session) until it is
  // stored, so a failed store is retried at the next turn's end.
  const applyPendingModeSwitch = async (sessionId: string) => {
    const pending = pendingModeSwitches.get(sessionId);
    if (!pending) return undefined;
    const current = await engine.sessions.hydrate({ principal, sessionId });
    if (current.record.mode !== pending.mode) {
      await engine.sessions.setMode({
        principal,
        sessionId,
        mode: pending.mode,
        expectedRevision: current.summary.revision,
      });
    }
    if (pendingModeSwitches.get(sessionId) === pending) {
      pendingModeSwitches.delete(sessionId);
    }
    options.modes?.onSessionModeChanged?.(sessionId, pending.mode);
    return pending;
  };
  // After a turn ends on an approved switch, continue it in the new mode
  // with VS Code's resume message, up to VS Code's per-turn limit.
  const continueAfterModeSwitch = async (
    sessionId: string,
    first: AgentTurnResult,
    runOptions: WorkspaceResumeInteractionOptions,
  ): Promise<AgentTurnResult> => {
    let result = first;
    for (let resumes = 0; ; resumes += 1) {
      // A suspended turn keeps the session busy; it is applied on resume.
      if (result.status === "suspended") return result;
      const pending = await applyPendingModeSwitch(sessionId);
      if (
        !pending ||
        result.status !== "completed" ||
        resumes >= MAX_MODE_SWITCH_RESUMES ||
        runOptions.signal?.aborted
      ) {
        return result;
      }
      const stream = engine.sessions.runTurn(
        {
          principal,
          sessionId,
          input: {
            text: await withModeBlock(
              sessionId,
              buildModeSwitchResumePrompt(pending),
            ),
            attachments: undefined,
          },
          model: undefined,
        },
        {
          signal: runOptions.signal,
          modelRequest: {
            conversationState: getResponsesConversationState(sessionId),
          },
          ...(runOptions.takeInterjections
            ? { takeInterjections: runOptions.takeInterjections }
            : {}),
        },
      );
      result = await collectTurn(stream, runOptions.onEvent);
    }
  };
  // Every tool stays advertised, as in VS Code; one outside the session's
  // mode is refused when called, before any approval card.
  const gateToolsToMode = async (
    sessionId: string,
    tools: HostTool<typeof principal>[],
    mcpToolNames: ReadonlySet<string>,
  ): Promise<HostTool<typeof principal>[]> => {
    if (!options.modes) return tools;
    const { mode } = await readSessionMode(sessionId);
    const allowed = workspaceToolsForMode(mode);
    const mcpAllowed = mode.toolGroups.includes("mcp");
    return tools.map((tool) => {
      const name = tool.definition.name;
      const permitted = mcpToolNames.has(name)
        ? mcpAllowed
        : isToolAllowedInWorkspaceMode(name, allowed);
      return permitted
        ? tool
        : outOfModeTool(
            tool,
            mode.slug,
            modeSwitcher?.available(sessionId) === true,
          );
    });
  };
  // VS Code sends the mode's instructions in front of the first message
  // after a change. The block is stored with the message here, so a later
  // turn only repeats it when the mode changed or condensing dropped it.
  const withModeBlock = async (
    sessionId: string,
    text: string,
  ): Promise<string> => {
    if (!options.modes) return text;
    const { mode, record } = await readSessionMode(sessionId);
    const model = runtime.resolveModel({
      principal,
      authContext: undefined,
      model: record.selectedModel ?? options.defaultModel,
    });
    const toolNames = await resolvePromptToolNames({
      principal,
      sessionId,
      turnId: "mode-instructions",
      input: { text, attachments: undefined },
    });
    const block = formatModeInstructionBlock(mode.slug, {
      agentMode: mode,
      promptProfile: resolveWorkspacePromptProfile(model),
      ...(agentInstructions
        ? { modeRules: await loadModeRules(project.root, mode.slug) }
        : {}),
      ...(mode.slug === "architect"
        ? {
            plansFolderExists: await hostFileSystem
              .stat(path.join(project.root, "plans"))
              .then((stat) => stat.kind === "directory")
              .catch(() => false),
          }
        : {}),
      capabilities: workspaceModePromptCapabilities(toolNames),
    });
    return latestModeInstructionBlock(
      projectCondensedHistory(record.messages),
    ) === block
      ? text
      : `${block}\n\n${text}`;
  };
  const requireOfferedMode = async (slug: string): Promise<string> => {
    if (!options.modes) throw new Error("modes_not_enabled");
    const modes = await listWorkspaceModes();
    if (!modes.some((mode) => mode.slug === slug)) {
      throw new Error("unknown_mode");
    }
    return slug;
  };
  const interactionTokens =
    options.files ||
    options.commands ||
    options.mcp ||
    options.sharedMcp ||
    approvalHostTools
      ? createTurnInteractionTokenService({
          secret: approvalSecret!,
        })
      : undefined;
  engine = createNodeHostAgent({
    ownerId: options.ownerId,
    models: runtime,
    persistence,
    defaultModel: options.defaultModel,
    defaultReasoningEffort: options.defaultReasoningEffort,
    maxOutputTokens: 4_096,
    ...(options.turnLimits ? { limits: options.turnLimits } : {}),
    ...(options.turnLease
      ? {
          leaseTtlMs: options.turnLease.ttlMs,
          leaseRenewIntervalMs: options.turnLease.renewIntervalMs,
        }
      : {}),
    ...(options.condense
      ? {
          contextCondenser: createSummarizingContextCondenser({
            // The host's own size check rejects before dispatch; condense
            // and retry as for a provider's context-too-long error.
            isContextOverflow: isWorkspaceContextLimitError,
            complete: createWorkspaceCondenseCompletion(options.requestLimits),
            ...(options.condense.thresholds
              ? { thresholds: options.condense.thresholds }
              : {}),
          }),
        }
      : {}),
    ...(options.onTurnError
      ? {
          onTurnError: ({ sessionId, turnId, error, publicError }) =>
            options.onTurnError?.({ sessionId, turnId, error, publicError }),
        }
      : {}),
    ...(options.modelDiscovery ||
    fileTools ||
    commandTools ||
    artifactTools ||
    agentInstructions ||
    sessionRecallTools ||
    mcpTools ||
    sharedMcpTools ||
    backgroundTools ||
    languageTools ||
    structuralIndexTools ||
    sessionInteractionTools ||
    options.hostTools ||
    approvalHostTools
      ? {
          tools: {
            resolveTools: async (request) => {
              const shared = await sharedMcpTools?.resolveTools(request);
              try {
                const projectMcpTools = mcpTools
                  ? (await mcpTools.resolveTools(request)).map((tool) =>
                      serializeMcpToolExecution(tool, mutations),
                    )
                  : [];
                const tools = [
                  ...(options.modelDiscovery
                    ? [
                        createModelDiscoveryTool({
                          listModels: async ({ principal: toolPrincipal }) =>
                            (
                              await engine.models.listCatalog({
                                principal: toolPrincipal,
                                authContext: undefined,
                              })
                            ).models,
                        }),
                      ]
                    : []),
                  ...(fileTools ? await fileTools.resolveTools(request) : []),
                  ...(commandTools
                    ? await commandTools.resolveTools(request)
                    : []),
                  ...(artifactTools
                    ? await artifactTools.resolveTools(request)
                    : []),
                  ...(agentInstructions
                    ? requireUnauthorizedTools(
                        await agentInstructions.resolveTools(request),
                      )
                    : []),
                  ...(sessionRecallTools
                    ? requireUnauthorizedTools(
                        await sessionRecallTools.resolveTools(request),
                      )
                    : []),
                  ...projectMcpTools,
                  ...(backgroundTools
                    ? await backgroundTools.resolveTools(request)
                    : []),
                  ...(languageTools
                    ? await languageTools.resolveTools(request)
                    : []),
                  ...(structuralIndexTools
                    ? requireUnauthorizedTools(
                        await structuralIndexTools(request),
                      )
                    : []),
                  ...(sessionInteractionTools
                    ? await sessionInteractionTools.resolveTools(request)
                    : []),
                  ...(options.hostTools
                    ? requireUnauthorizedTools(await options.hostTools(request))
                    : []),
                  ...(approvalHostTools
                    ? requireApprovalTools(
                        await approvalHostTools.resolveTools(request),
                        approvalToolNames,
                      )
                    : []),
                ];
                const mcpToolNames = new Set(
                  [...projectMcpTools, ...(shared?.tools ?? [])].map(
                    (tool) => tool.definition.name,
                  ),
                );
                const all = await gateToolsToMode(
                  request.sessionId,
                  [
                    ...tools,
                    ...(shared?.tools ?? []).map((tool) =>
                      serializeMcpToolExecution(tool, mutations),
                    ),
                  ],
                  mcpToolNames,
                );
                return shared ? { tools: all, dispose: shared.dispose } : all;
              } catch (error) {
                await shared?.dispose();
                throw error;
              }
            },
          },
        }
      : {}),
    ...(interactionTokens
      ? {
          interactions: {
            interactions: persistence.interactions,
            interactionTokens,
            authorizeToolCall: async (request) => {
              // Refused, allowed by the host for a foreground session when
              // `prepare` says so, or the owner decides.
              if (
                approvalHostTools &&
                approvalToolNames.has(request.toolName)
              ) {
                const approval = await approvalHostTools.prepare(request);
                if (
                  approval.decision === "allow" &&
                  backgroundSupervisor?.getRecordForSession(
                    request.sessionId,
                  ) === undefined
                ) {
                  return {
                    decision: "allow" as const,
                    ...(approval.preparedInput
                      ? { preparedInput: approval.preparedInput }
                      : {}),
                  };
                }
                return approval.decision !== "deny"
                  ? {
                      decision: "require_user" as const,
                      summary: approval.summary,
                      ...(approval.displayContent !== undefined
                        ? { displayContent: approval.displayContent }
                        : {}),
                      ...(approval.preparedInput
                        ? { preparedInput: approval.preparedInput }
                        : {}),
                    }
                  : { decision: "deny" as const, reason: approval.reason };
              }
              if (request.toolName === "execute_command") {
                return commandTools
                  ? await commandTools.authorizeToolCall(request)
                  : { decision: "deny" as const, reason: "Commands disabled" };
              }
              if (sharedMcpTools) {
                const proposal = await sharedMcpTools.toolApproval(
                  request.toolName,
                  request.input,
                );
                if (proposal) {
                  const policy = await sharedMcpTools.toolPolicy(proposal);
                  if (policy === "deny") {
                    return {
                      decision: "deny" as const,
                      reason: "MCP tool policy or configuration changed",
                    };
                  }
                  const child = backgroundSupervisor?.getRecordForSession(
                    request.sessionId,
                  );
                  // A background child never inherits a global allow: its
                  // MCP calls are external effects the foreground approves.
                  if (policy === "allow" && !child) {
                    return { decision: "allow" as const };
                  }
                  if (
                    !child &&
                    (await options.sharedMcp?.hasSessionGrant?.(
                      proposal,
                      request,
                    ))
                  ) {
                    return { decision: "allow" as const };
                  }
                  return {
                    decision: "require_user" as const,
                    summary: `Call MCP tool ${proposal.serverId}/${proposal.serverToolName}`,
                    displayContent: proposal,
                  };
                }
              }
              if (mcpTools) {
                const proposal = createWorkspaceMcpToolApproval(
                  request.toolName,
                  request.input,
                  await mcpTools.snapshot(),
                  approvalSecret!,
                );
                if (proposal) {
                  const child = backgroundSupervisor?.getRecordForSession(
                    request.sessionId,
                  );
                  if (
                    !child &&
                    (await options.mcp?.authorizeToolCall?.(proposal, request))
                  ) {
                    return { decision: "allow" as const };
                  }
                  return {
                    decision: "require_user" as const,
                    summary: `Call MCP tool ${proposal.serverId}/${proposal.serverToolName}`,
                    displayContent: proposal,
                  };
                }
              }
              return fileTools
                ? await fileTools.authorizeToolCall(request)
                : { decision: "deny" as const, reason: "File tools disabled" };
            },
          },
        }
      : {}),
    instructions: async (request) => {
      const model = runtime.resolveModel({
        principal: request.principal,
        authContext: undefined,
        model:
          request.model ??
          request.session.selectedModel ??
          options.defaultModel,
      });
      const resolvedArtifacts = artifactTools
        ? await artifactTools.resolveInstructions(request)
        : undefined;
      const artifactInstructions =
        typeof resolvedArtifacts === "string"
          ? resolvedArtifacts
          : resolvedArtifacts?.instructions;
      const lead = options.sharedPromptGuidance
        ? [
            composeSharedWorkspaceGuidance({
              model,
              projectRoot: project.root,
              toolNames: await resolvePromptToolNames({
                principal: request.principal,
                sessionId: request.session.sessionId,
                turnId: request.turnId,
                input: request.input ?? { text: "", attachments: undefined },
              }),
              ...(options.promptIdentity
                ? { identity: options.promptIdentity }
                : {}),
              ...(typeof options.sharedPromptGuidance === "object" &&
              options.sharedPromptGuidance.codingAssistant === false
                ? { codingAssistant: false }
                : {}),
            }),
          ]
        : [
            composeWorkspaceIdentity(options.promptIdentity),
            `The canonical project root is ${project.root}.`,
            composeWorkspacePromptProfile(model),
          ];
      return [
        ...lead,
        options.modes
          ? buildModesOverviewSection({
              builtInModes: WORKSPACE_BUILT_IN_MODE_SLUGS,
              modeSwitching: modeSwitcher !== undefined,
            }).trim()
          : undefined,
        options.files
          ? 'Use only the project-relative file tools that are actually exposed. Prefer read_file with view "context" for first-pass orientation; its working_set.content_hash is the SHA-256 baseline for an edit. Expect every ungranted write to pause for human review.'
          : "File tools are not enabled.",
        options.commands
          ? "Commands are unsandboxed, non-PTY, close stdin, and have no persistent shell state. Use background mode only for a long-lived development process that may run concurrently with file edits."
          : "Command tools are not enabled.",
        options.artifacts
          ? "Host-approved instructions and rules are active. Use list_artifacts and load_artifact for exact advertised skills or prompt commands."
          : agentInstructions
            ? undefined
            : "Instruction and skill artifacts are not enabled.",
        options.mcp || options.sharedMcp
          ? "MCP servers are unsandboxed external capabilities. Discovery requires foreground launch or destination trust, and MCP tool calls follow host authorization and configured policy."
          : approvalToolNames.has("call_mcp_tool")
            ? "The host provides the owner's MCP servers: list their tools with find_mcp_tools, then call one with call_mcp_tool. Each call follows the owner's per-tool policy and may wait for the owner's approval."
            : "MCP tools are not enabled.",
        options.languageIntelligence
          ? "Optional TypeScript/JavaScript diagnostics, symbols, definition, references, and hover are available through an explicitly installed unsandboxed language server. Treat unavailable, warming, stale, and failed states as incomplete analysis, never as zero findings."
          : "Managed TypeScript/JavaScript intelligence is not enabled.",
        options.background
          ? backgroundSupervisor?.getRecordForSession(request.session.sessionId)
            ? "You are a one-level background child. Work only within your assigned file scopes. You cannot delegate. Commands, MCP calls, and writes may pause for foreground human approval."
            : `You may run up to ${backgroundSupervisor?.activeChildLimit ?? 2} one-level background children at once, each writing only inside its ownedPaths (none for a read-only reviewer) without overlapping another running child, then observe, steer, wait for, or stop them.${
                options.background.modelRoles?.review
                  ? ' For a review, spawn a child with taskClass "review_code", which runs read-only on the "review" model role.'
                  : ' For a review, spawn a child with taskClass "review_code", which runs read-only.'
              }`
          : "Background writers are not enabled.",
        artifactInstructions,
        agentInstructions
          ? await agentInstructions.resolveInstructions(request)
          : undefined,
        typeof options.instructions === "function"
          ? await options.instructions({
              sessionId: request.session.sessionId,
              background:
                backgroundSupervisor?.getRecordForSession(
                  request.session.sessionId,
                ) !== undefined,
              messages: request.session.messages,
              input: request.input,
            })
          : options.instructions,
      ]
        .filter(Boolean)
        .join("\n\n");
    },
  });

  const isBackgroundSession = (sessionId: string): boolean =>
    durableBackgroundSessionIds.has(sessionId) ||
    backgroundSupervisor?.getRecordForSession(sessionId) !== undefined;
  const assertForegroundSession = (sessionId: string): void => {
    if (isBackgroundSession(sessionId)) {
      throw new Error("background_child_requires_supervisor_control");
    }
  };

  const revalidatePendingInteractionInternal = async (
    sessionId: string,
  ): Promise<
    { readonly ok: true } | { readonly ok: false; reason: string }
  > => {
    if (
      !fileTools &&
      !commandTools &&
      !mcpTools &&
      !sharedMcpTools &&
      !approvalHostTools
    ) {
      return { ok: false, reason: "Approval tools are not enabled" };
    }
    const pending = await engine.sessions.inspect({ principal, sessionId });
    if (
      !pending.pendingInteraction ||
      pending.summary.runState.phase !== "suspended"
    ) {
      return {
        ok: false,
        reason: `Session ${sessionId} has no pending interaction`,
      };
    }
    const stored = await persistence.interactions.readInteraction({
      principal,
      sessionId,
      interactionId: pending.pendingInteraction.request.interactionId,
    });
    if (!stored.ok) {
      return {
        ok: false,
        reason: "Pending interaction is no longer available",
      };
    }
    const call = stored.record.continuation.pendingToolCalls[0];
    if (!call) {
      return {
        ok: false,
        reason: "Pending interaction has no prepared operation",
      };
    }
    const validationRequest = {
      principal,
      sessionId,
      turnId: stored.record.turnId,
      toolName: call.name,
      input: call.input,
      displayContent: stored.record.request.displayContent,
    };
    if (approvalHostTools && approvalToolNames.has(call.name)) {
      return approvalHostTools.validatePending
        ? await approvalHostTools.validatePending({
            sessionId,
            toolName: call.name,
            input: call.input,
          })
        : { ok: true };
    }
    if (isWorkspaceSharedMcpToolApproval(validationRequest.displayContent)) {
      return sharedMcpTools &&
        sameWorkspaceSharedMcpToolApproval(
          validationRequest.displayContent,
          await sharedMcpTools.toolApproval(call.name, call.input),
        )
        ? { ok: true }
        : {
            ok: false,
            reason: "Shared MCP tool proposal no longer matches config",
          };
    }
    if (isWorkspaceMcpToolApprovalDisplay(validationRequest.displayContent)) {
      if (!mcpTools) return { ok: false, reason: "MCP is not enabled" };
      return validateWorkspaceMcpToolApproval(
        validationRequest.displayContent,
        validationRequest.toolName,
        validationRequest.input,
        await mcpTools.snapshot(),
        approvalSecret!,
      )
        ? { ok: true }
        : { ok: false, reason: "MCP tool proposal no longer matches config" };
    }
    if (isWorkspaceCommandApprovalDisplay(validationRequest.displayContent)) {
      return commandTools
        ? await commandTools.validatePendingLaunch(validationRequest)
        : { ok: false, reason: "Commands are not enabled" };
    }
    return fileTools
      ? await fileTools.validatePendingWrite(validationRequest)
      : { ok: false, reason: "File tools are not enabled" };
  };
  const revalidatePendingInteraction = async (
    sessionId: string,
  ): Promise<
    { readonly ok: true } | { readonly ok: false; reason: string }
  > => {
    assertForegroundSession(sessionId);
    return await revalidatePendingInteractionInternal(sessionId);
  };

  return {
    project,
    principal,
    sessionStateUsage: () => persistence.sessions.stateUsage(),
    engine,
    async languageStatus() {
      if (!languageService) {
        return {
          state: "unavailable",
          reason: "Managed TypeScript/JavaScript intelligence is not enabled",
          restarts: 0,
          logs: [],
          installation: await getManagedTypeScriptStatus(options.dataRoot),
        };
      }
      return await languageService.status();
    },
    listCommands(identity = {}) {
      return supervisor?.list({ ownerId: commandOwnerId, ...identity }) ?? [];
    },
    observeCommand(commandId, identity = {}, observeOptions = {}) {
      if (!supervisor) throw new Error("Commands are not enabled");
      return supervisor.observe(
        commandId,
        { ownerId: commandOwnerId, ...identity },
        observeOptions,
      );
    },
    async stopCommand(commandId, identity = {}) {
      if (!supervisor) throw new Error("Commands are not enabled");
      return await supervisor.stop(commandId, {
        ownerId: commandOwnerId,
        ...identity,
      });
    },
    listCommandRules() {
      return commandTools?.listRules() ?? [];
    },
    async addCommandRule(rule) {
      if (!commandTools) throw new Error("Commands are not enabled");
      await commandTools.addRule(rule);
    },
    acknowledgeBackgroundCommand(commandId) {
      if (!commandTools) throw new Error("Commands are not enabled");
      commandTools.acknowledgeBackgroundLaunch(commandId);
    },
    async readMcpConfiguration() {
      return await mcpTools?.snapshot();
    },
    isBackgroundSession,
    listBackgroundAgents(parentSessionId) {
      return backgroundSupervisor?.list(parentSessionId) ?? [];
    },
    async readBackgroundAgentSession(parentSessionId, childSessionId) {
      const owned = (backgroundSupervisor?.list(parentSessionId) ?? []).some(
        (record) => record.childSessionId === childSessionId,
      );
      if (!owned) throw new Error("background_child_not_owned");
      return await engine.sessions.hydrate({
        principal,
        sessionId: childSessionId,
      });
    },
    listBackgroundApprovals(parentSessionId) {
      return backgroundSupervisor?.listPendingApprovals(parentSessionId) ?? [];
    },
    async requestBackgroundApproval(request) {
      if (!backgroundSupervisor)
        throw new Error("Background writers are not enabled");
      return await mutations.outsideExclusive(() =>
        backgroundSupervisor!.requestForegroundApproval(request),
      );
    },
    async respondToBackgroundApproval(request) {
      if (!backgroundSupervisor)
        throw new Error("Background writers are not enabled");
      return await backgroundSupervisor.respondToApproval(request);
    },
    async steerBackgroundAgent(request) {
      if (!backgroundSupervisor)
        throw new Error("Background writers are not enabled");
      return await backgroundSupervisor.steer(request);
    },
    async stopBackgroundAgent(request) {
      if (!backgroundSupervisor)
        throw new Error("Background writers are not enabled");
      return await backgroundSupervisor.stop(request);
    },
    async close() {
      for (const state of responsesConversationStates.values()) {
        state.dispose();
      }
      responsesConversationStates.clear();
      await backgroundSupervisor?.close();
      await sharedMcpTools?.close();
      await languageService?.close();
      await supervisor?.close();
    },
    async createSession(sessionOptions = {}) {
      await pruneResponsesConversationStates();
      const mode =
        sessionOptions.mode === undefined
          ? undefined
          : await requireOfferedMode(sessionOptions.mode);
      const created = await engine.sessions.create({
        principal,
        sessionId: sessionOptions.sessionId,
        model: sessionOptions.model,
        reasoningEffort: sessionOptions.reasoningEffort,
        ...(mode !== undefined ? { mode } : {}),
      });
      // A reused ID never inherits an earlier session's approved switch.
      pendingModeSwitches.delete(created.record.sessionId);
      return { sessionId: created.record.sessionId };
    },
    async listModes() {
      return (await listWorkspaceModes()).map((mode) => ({
        slug: mode.slug,
        name: mode.name,
        custom: !isBuiltInWorkspaceMode(mode),
        writes: workspaceModeAllowsWrites(mode),
      }));
    },
    async setSessionMode(sessionId, mode) {
      assertForegroundSession(sessionId);
      const slug = await requireOfferedMode(mode);
      const current = await engine.sessions.hydrate({ principal, sessionId });
      if (current.record.mode === slug) return;
      await engine.sessions.setMode({
        principal,
        sessionId,
        mode: slug,
        expectedRevision: current.summary.revision,
      });
    },
    async listSessions() {
      return (await engine.sessions.list({ principal }))
        .filter(
          (session) =>
            !durableBackgroundSessionIds.has(session.sessionId) &&
            backgroundSupervisor?.getRecordForSession(session.sessionId) ===
              undefined,
        )
        .map((session) => ({
          sessionId: session.sessionId,
          updatedAt: session.updatedAt,
          model: session.selectedModel,
          reasoningEffort: session.reasoningEffort,
          ...(options.modes && session.mode !== undefined
            ? { mode: session.mode }
            : {}),
          state: session.runState.phase,
        }))
        .sort(
          (left, right) =>
            right.updatedAt - left.updatedAt ||
            left.sessionId.localeCompare(right.sessionId),
        );
    },
    async readSession(sessionId) {
      assertForegroundSession(sessionId);
      const hydration = await engine.sessions.hydrate({ principal, sessionId });
      sessionInteractionTools?.restore(sessionId, hydration.record.messages);
      return hydration;
    },
    async setSessionModel(sessionId, model) {
      assertForegroundSession(sessionId);
      const current = await engine.sessions.hydrate({ principal, sessionId });
      await engine.sessions.setModel({
        principal,
        sessionId,
        model,
        expectedRevision: current.summary.revision,
      });
    },
    async setSessionReasoningEffort(sessionId, reasoningEffort) {
      assertForegroundSession(sessionId);
      const current = await engine.sessions.hydrate({ principal, sessionId });
      await engine.sessions.setReasoningEffort({
        principal,
        sessionId,
        reasoningEffort,
        expectedRevision: current.summary.revision,
      });
    },
    listModels() {
      return engine.models.listCatalog({ principal, authContext: undefined });
    },
    readSessionInteractions(sessionId) {
      assertForegroundSession(sessionId);
      return sessionInteractionTools?.snapshot(sessionId) ?? { todos: [] };
    },
    async deleteSession(sessionId) {
      assertForegroundSession(sessionId);
      // Checked before anything changes: a running child or command keeps
      // the whole session. A running turn is refused by the engine itself.
      const children = backgroundSupervisor?.list(sessionId) ?? [];
      if (children.some((child) => ACTIVE_BACKGROUND.has(child.lifecycle))) {
        throw new Error("background_child_running");
      }
      const sessionIds = [
        sessionId,
        ...children.map((child) => child.childSessionId),
      ];
      if (
        supervisor &&
        sessionIds.some((id) =>
          supervisor
            .list({ ownerId: commandOwnerId, sessionId: id })
            .some((record) => record.state === "running"),
        )
      ) {
        throw new Error("command_running");
      }
      await engine.sessions.delete({ principal, sessionId });
      pendingModeSwitches.delete(sessionId);
      disposeResponsesConversationState(sessionId);
      await sharedMcpTools?.closeSession(sessionId);
      // Its background children: their records, then their sessions.
      for (const childSessionId of (await backgroundSupervisor?.forgetParent(
        sessionId,
      )) ?? []) {
        await engine.sessions
          .delete({ principal, sessionId: childSessionId })
          .catch((error: unknown) => {
            if (!isSessionNotFound(error)) throw error;
          });
        disposeResponsesConversationState(childSessionId);
      }
      await supervisor?.forgetSessions(sessionIds);
    },
    async recoverInterrupted(sessionId) {
      assertForegroundSession(sessionId);
      await engine.sessions.recoverInterrupted({
        principal,
        sessionId,
        reason: "The previous standalone CLI process exited during this turn",
      });
    },
    revalidatePendingInteraction,
    async resumeInteraction(sessionId, decision, runOptions = {}) {
      assertForegroundSession(sessionId);
      return await continueAfterModeSwitch(
        sessionId,
        await resumeWorkspaceInteraction(
          engine,
          principal,
          sessionId,
          decision,
          revalidatePendingInteraction,
          runOptions,
          getResponsesConversationState(sessionId),
        ),
        runOptions,
      );
    },
    async runTurn(sessionId, text, runOptions = {}) {
      assertForegroundSession(sessionId);
      const stream = engine.sessions.runTurn(
        {
          principal,
          sessionId,
          input: {
            text: await withModeBlock(sessionId, text),
            attachments: runOptions.attachments,
          },
          model: undefined,
        },
        {
          signal: runOptions.signal,
          modelRequest: {
            conversationState: getResponsesConversationState(sessionId),
          },
          ...(runOptions.takeInterjections
            ? { takeInterjections: runOptions.takeInterjections }
            : {}),
        },
      );
      return await continueAfterModeSwitch(
        sessionId,
        await collectTurn(stream, runOptions.onEvent),
        runOptions,
      );
    },
    async cancel(sessionId, reason) {
      assertForegroundSession(sessionId);
      await engine.sessions.cancel({ principal, sessionId, reason });
      // A switch approved before a suspended turn was cancelled still
      // stands, as in VS Code, where it applies at once.
      await applyPendingModeSwitch(sessionId).catch(() => undefined);
    },
    async condenseSession(sessionId, condenseOptions = {}) {
      assertForegroundSession(sessionId);
      if (!options.condense) throw new Error("condense_not_enabled");
      const result = await engine.sessions.condense({
        principal,
        sessionId,
        ...(condenseOptions.signal ? { signal: condenseOptions.signal } : {}),
        ...(condenseOptions.ifOverThreshold ? { ifOverThreshold: true } : {}),
      });
      if (result.status === "condensed") {
        return {
          status: "condensed",
          previousInputTokens: result.previousInputTokens,
          estimatedInputTokens: result.estimatedInputTokens,
        };
      }
      if (result.status === "failed") {
        return { status: "failed", message: result.message };
      }
      return { status: result.status };
    },
  };
}

function serializeMcpToolExecution(
  tool: HostTool,
  mutations: WorkspaceMutationCoordinator,
): HostTool {
  return {
    ...tool,
    execute: (input, context) =>
      mutations.withExclusive(
        () => tool.execute(input, context),
        context.signal,
      ),
    executeValidated: (input, context) =>
      mutations.withExclusive(
        () => tool.executeValidated(input, context),
        context.signal,
      ),
  };
}

export interface WorkspaceResumeInteractionOptions {
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: AgentTurnEvent) => void;
  /** Messages the user sent while the turn runs, admitted into it. */
  readonly takeInterjections?: () => readonly AgentTurnInterjection[];
  /**
   * The exact interaction the decision answers. When set, the resume fails
   * with code `stale_interaction` unless it is still the pending interaction,
   * and the engine's resume is bound to it (and its session revision), so a
   * decision can never apply to a replacement request.
   */
  readonly expected?: {
    readonly interactionId: string;
    readonly interactionRevision: string;
  };
}

async function resumeWorkspaceInteraction(
  engine: AgentEngine,
  principal: AgentPrincipal,
  sessionId: string,
  decision: "allow" | "deny",
  revalidatePendingInteraction: (
    sessionId: string,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; reason: string }>,
  runOptions: WorkspaceResumeInteractionOptions,
  conversationState: ResponsesConversationState,
): Promise<AgentTurnResult> {
  const pending = await engine.sessions.inspect({ principal, sessionId });
  if (!pending.pendingInteraction) {
    throw new Error(`Session ${sessionId} has no pending interaction`);
  }
  if (pending.summary.runState.phase !== "suspended") {
    throw new Error(`Session ${sessionId} is not suspended`);
  }
  const expected = runOptions.expected;
  if (
    expected &&
    (pending.pendingInteraction.request.interactionId !==
      expected.interactionId ||
      pending.pendingInteraction.interactionRevision !==
        expected.interactionRevision)
  ) {
    throw Object.assign(
      new Error(`Session ${sessionId} has a different pending interaction`),
      { code: "stale_interaction" },
    );
  }
  if (decision === "allow") {
    const current = await revalidatePendingInteraction(sessionId);
    if (!current.ok) {
      await engine.sessions.cancel({
        principal,
        sessionId,
        reason: `Stale proposal rejected: ${current.reason}`,
      });
      throw new Error(`Stale proposal rejected: ${current.reason}`);
    }
  }
  const interaction = pending.pendingInteraction;
  const stream = engine.sessions.resumeInteraction(
    {
      principal,
      sessionId,
      turnId: pending.summary.runState.turnId,
      interactionId: interaction.request.interactionId,
      interactionRevision: interaction.interactionRevision,
      expectedSessionRevision: interaction.sessionRevision,
      decision,
    },
    {
      signal: runOptions.signal,
      modelRequest: { conversationState },
      ...(runOptions.takeInterjections
        ? { takeInterjections: runOptions.takeInterjections }
        : {}),
    },
  );
  return await collectTurn(stream, runOptions.onEvent);
}

async function collectTurn(
  stream: AsyncGenerator<AgentTurnEvent, AgentTurnResult>,
  onEvent?: (event: AgentTurnEvent) => void,
): Promise<AgentTurnResult> {
  for (;;) {
    const next = await stream.next();
    if (next.done) return next.value;
    onEvent?.(next.value);
  }
}

function validStorageKey(key: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(key)) {
    throw new Error(`Invalid project storage key: ${JSON.stringify(key)}`);
  }
  return key;
}

async function readOrCreateApprovalKey(
  projectDataRoot: string,
): Promise<string> {
  const keyPath = path.join(projectDataRoot, "approval-signing-key");
  await fs.mkdir(projectDataRoot, { recursive: true, mode: 0o700 });
  try {
    const key = (await fs.readFile(keyPath, "utf8")).trim();
    if (Buffer.byteLength(key, "utf8") < 32) {
      throw new Error("Stored approval signing key is invalid");
    }
    return key;
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  const key = randomBytes(32).toString("base64url");
  try {
    const handle = await fs.open(
      keyPath,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(`${key}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    return key;
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
    const existing = (await fs.readFile(keyPath, "utf8")).trim();
    if (Buffer.byteLength(existing, "utf8") < 32) {
      throw new Error("Stored approval signing key is invalid");
    }
    return existing;
  }
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

/** Host-supplied extra tools run unapproved, so none may ask for approval. */
function requireApprovalTools(
  tools: readonly HostTool[],
  names: ReadonlySet<string>,
): readonly HostTool[] {
  for (const tool of tools) {
    if (tool.authorization !== "required" || !names.has(tool.definition.name)) {
      throw new Error(
        `Host tool "${tool.definition.name}" must need authorization and be named in approvalHostTools.toolNames`,
      );
    }
  }
  return tools;
}

function requireUnauthorizedTools(
  tools: readonly HostTool[],
): readonly HostTool[] {
  for (const tool of tools) {
    if (tool.authorization !== "none") {
      throw new Error(
        `Host tool "${tool.definition.name}" needs authorization; hostTools cannot offer it`,
      );
    }
  }
  return tools;
}
