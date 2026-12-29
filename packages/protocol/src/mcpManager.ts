export type McpManagerProfile = "main" | "ask-agent";

export type McpManagerScope = "global" | "project" | "ask-agent-global";

export type McpConfigMutationTarget =
  | {
      kind: "native";
      profile: McpManagerProfile;
      scope: McpManagerScope;
      projectId?: string;
    }
  | {
      kind: "agent-plugin-overlay";
      installInstanceId: string;
      packageDigest: string;
      declaredServerName: string;
      runtimeServerName: string;
      scope: "global" | "project";
      projectId: string;
    };

export type McpManagerView = "status" | "config" | "add" | "edit";

export interface McpManagerProjectInfo {
  projectId: string;
  displayName: string;
  availability: "available" | "unavailable";
}

export type McpTransportType = "stdio" | "sse" | "streamable-http" | "http";

export interface McpManagerToolInfo {
  name: string;
  description?: string;
}

export interface McpManagerStatusInfo {
  name: string;
  status: string;
  error?: string;
  toolCount: number;
  resourceCount: number;
  promptCount: number;
  tools: McpManagerToolInfo[];
  /** Parked until browser sign-in; reconnecting starts that sign-in. */
  awaitingSignIn?: boolean;
}

export type McpConfigSourceReadStatus =
  | "available"
  | "missing"
  | "invalid"
  | "unreadable";

export type McpConfigSourceReadError =
  | "invalid_json"
  | "permission_denied"
  | "read_failed";

export interface McpConfigSourceSummary {
  id: string;
  profile: McpManagerProfile;
  scope: McpManagerScope;
  label: string;
  path: string;
  exists: boolean;
  editable: boolean;
  priority: number;
  inherited?: boolean;
  readStatus: McpConfigSourceReadStatus;
  readError?: McpConfigSourceReadError;
  revision?: string;
}

export interface McpManagerServerDraft {
  name: string;
  type?: McpTransportType;
  command?: string;
  args?: string[];
  /**
   * Stdio working directory. A relative path resolves against the folder that
   * holds the config's `.agentlink`/`.claude`/`.agents` directory.
   */
  cwd?: string;
  url?: string;
  timeout?: number;
  toolPolicy?: "ask" | "allow";
  toolDisclosure?: "inline" | "deferred" | "auto";
  /** Explicit opt-in for concurrent tool calls to this server. */
  supportsParallelToolCalls?: boolean;
  allowedTools?: string[];
  /** "allow" adds this server's prompts to a chat without an approval card. */
  promptPolicy?: "ask" | "allow";
  /** Prompts that may be added to a chat without an approval card. */
  allowedPrompts?: string[];
  disabled?: boolean;
}

export type McpSecretMutationMode = "preserve" | "patch" | "replace" | "remove";

export interface McpSecretRecordMutation {
  mode: McpSecretMutationMode;
  set?: Record<string, string>;
  remove?: string[];
}

export interface McpManagerServerWriteDraft extends McpManagerServerDraft {
  env?: McpSecretRecordMutation;
  headers?: McpSecretRecordMutation;
}

export interface McpConfigSourceContribution {
  sourceId: string;
  scope: McpManagerScope;
  editable: boolean;
  fields: string[];
  envKeys: string[];
  headerKeys: string[];
}

export interface McpConfigEntrySummary {
  name: string;
  config: McpManagerServerDraft;
  mutationTarget?: McpConfigMutationTarget;
  /** Authority-specific optimistic revision used instead of the native source revision. */
  mutationRevision?: string;
  mutationCapabilities?: {
    connectionFields: boolean;
    policyFields: boolean;
    remove: boolean;
    openRaw: boolean;
  };
  sourceIds: string[];
  editableScopes: McpManagerScope[];
  preferredEditScope?: McpManagerScope;
  inherited: boolean;
  hasSecrets: boolean;
  sourceContributions?: McpConfigSourceContribution[];
  writableOverrideScopes?: McpManagerScope[];
  envKeys?: string[];
  headerKeys?: string[];
}

/**
 * Startup decision for a server declared in a project's root `.mcp.json`.
 * Separate from connection status: only `approved` servers may connect.
 */
export type McpProjectFileServerState =
  | "pending"
  | "changed"
  | "approved"
  | "ignored"
  | "disabled"
  | "shadowed"
  | "blocked"
  | "invalid";

export interface McpProjectFileServerSummary {
  name: string;
  state: McpProjectFileServerState;
  reason?: string;
  transport?: "stdio" | "http" | "sse";
  /** Executable name or remote origin only. */
  target?: string;
  notes: string[];
}

/** Read-only view of a project's root `.mcp.json`. AgentLink never writes it. */
export interface McpProjectFileSummary {
  path: string;
  status: "available" | "missing" | "invalid" | "unavailable";
  message?: string;
  servers: McpProjectFileServerSummary[];
}

export type McpProjectFileReviewAction = "review" | "revoke" | "open";

export type McpConfigConflictAction = "skip" | "replace" | "rename";

export interface McpConfigUpsertOperation {
  kind: "upsert";
  server: McpManagerServerWriteDraft;
  conflictAction: McpConfigConflictAction;
  renameTo?: string;
}

export interface McpConfigRemoveOperation {
  kind: "remove";
  serverName: string;
}

export type McpConfigBatchOperation =
  | McpConfigUpsertOperation
  | McpConfigRemoveOperation;

export interface McpConfigBatchMutation {
  operationId: string;
  profile: McpManagerProfile;
  scope: McpManagerScope;
  /** Canonical authority target. Omitted only by legacy native callers. */
  target?: McpConfigMutationTarget;
  /** Project targeted by a main-profile mutation in a multi-project workspace. */
  projectId?: string;
  expectedRevision: string;
  operations: McpConfigBatchOperation[];
}

export interface McpConfigMutationError {
  code:
    | "invalid_request"
    | "invalid_field"
    | "config_changed"
    | "config_invalid"
    | "config_unreadable"
    | "conflict_unresolved"
    | "scope_not_writable"
    | "browser_local_process_requires_loopback"
    | "browser_secret_write_requires_loopback"
    | "write_failed";
  message: string;
  operationIndex?: number;
  path?: string;
}

export interface McpServerConnectionOutcome {
  serverName: string;
  status:
    | "connected"
    | "connecting"
    | "authentication_required"
    | "failed"
    | "disabled"
    | "not_connected";
  error?: string;
}

export interface McpConfigMutationResult {
  operationId: string;
  ok: boolean;
  configSaved: boolean;
  errors: McpConfigMutationError[];
  configSnapshot?: McpConfigSnapshot;
  connectionOutcomes?: McpServerConnectionOutcome[];
}

export interface McpConfigSnapshot {
  profile: McpManagerProfile;
  /** Explicit main-profile project scope represented by this snapshot. */
  project?: McpManagerProjectInfo;
  /** Workspace projects available for main-profile MCP management. */
  projects?: McpManagerProjectInfo[];
  version: number;
  revision?: string;
  sources: McpConfigSourceSummary[];
  entries: McpConfigEntrySummary[];
  statusInfos: McpManagerStatusInfo[];
  /** The selected project's `.mcp.json`, when this host reads it. */
  projectFile?: McpProjectFileSummary;
  capabilities: {
    canEditConfig: boolean;
    canOpenRawConfig: boolean;
    canReconnect: boolean;
    canReauthenticate: boolean;
    canDisable: boolean;
    canUseProjectConfig: boolean;
    canWriteSecrets?: boolean;
    canConfigureLocalProcess?: boolean;
  };
  unavailableReason?: string;
}

export interface McpConfigServerMutation {
  profile: McpManagerProfile;
  scope: McpManagerScope;
  projectId?: string;
  server: McpManagerServerDraft;
}

export interface McpConfigRemoveMutation {
  profile: McpManagerProfile;
  scope: McpManagerScope;
  projectId?: string;
  serverName: string;
}

export interface McpRawConfigOpenRequest {
  profile: McpManagerProfile;
  scope: McpManagerScope;
  projectId?: string;
}
