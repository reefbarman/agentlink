import type { EditDurabilityEvidence } from "../editDurability.js";
import type { OnApprovalRequest } from "@agentlink/protocol/inline-approval";
import type { ToolResult } from "@agentlink/protocol/tool-result";

export { normalizeEditorText } from "../editDurability.js";

export const DEFAULT_DIAGNOSTIC_DELAY_MS = 1_500;

export interface EditorRevealParams {
  absolutePath: string;
  line?: number;
  column?: number;
  end_line?: number;
  end_column?: number;
}

export interface EditorRevealProvider {
  reveal(params: EditorRevealParams): Promise<ToolResult>;
}

export type EditReviewMode = "auto" | "interactive";
export type EditReviewDecision =
  | "accept"
  | "accept-session"
  | "accept-project"
  | "accept-always"
  | "reject";

export type EditReviewPrepareResult =
  | { status: "continue"; content: string }
  | { status: "abort"; result: EditReviewResult };

export interface PreparedWriteProposal {
  absolutePath: string;
  baselineExists: boolean;
  baselineContent: string;
  proposedContent: string;
}

/** One exact proposal or an atomic set that must be consumed together. */
export type PreparedWriteProposalInput =
  | PreparedWriteProposal
  | readonly PreparedWriteProposal[];

export interface OneShotWriteAuthorization {
  authorization: WriteAuthorizationDecision;
  consume(current: PreparedWriteProposalInput): boolean;
}

export interface EditApplyFailureRecovery {
  document_dirty: boolean | "unavailable";
  document_state: "matches_baseline" | "differs_from_baseline" | "unavailable";
  disk_state: "unchanged" | "changed" | "missing" | "unreadable";
  concurrent_change: boolean | "unknown";
  retryable: true;
}

export interface EditSaveFailureRecovery {
  document_dirty: boolean;
  disk_state: "unchanged" | "changed" | "missing" | "unreadable";
  concurrent_change: boolean | "unknown";
  review_state: "diff_snapshot_preserved" | "dirty_document_preserved";
  dirty_document_state:
    | "matches_save_attempt"
    | "changed_after_save_attempt"
    | "unavailable";
  vscode_error_detail: "available" | "unavailable";
  vscode_error_message?: string;
  save_outcome?: "returned_false" | "exception";
  retryable: true;
  retry_target: "editor_save";
  disk_error_code?: string;
}

/**
 * How an auto-approved commit recovered from a failed save of its own,
 * unchanged editor buffer without human-reviewed save_editor recovery.
 * - `late_save_detected`: the save landed shortly after VS Code reported failure.
 * - `save_retried`: one automatic retry of the same save succeeded.
 * - `buffer_reverted_to_disk`: the retry failed too, so the buffer holding
 *   only the agent's proposal was reverted to disk; the edit was not applied.
 */
export type EditCommitPath =
  | "editor_save"
  | "direct_write"
  | "direct_write_stale_editor";

export type AutoSaveRecovery =
  | "late_save_detected"
  | "save_retried"
  | "buffer_reverted_to_disk";

export interface EditReviewParams {
  mode: EditReviewMode;
  absolutePath: string;
  relativePath: string;
  content: string;
  outsideWorkspace: boolean;
  diagnosticDelay: number;
  saveWithoutFormatting?: boolean;
  approvalPanel?: unknown;
  onApprovalRequest?: OnApprovalRequest;
  /** Called only after the interactive approval UI has been enqueued. */
  onApprovalPresented?: () => void;
  sessionId: string;
  /**
   * Optional portable content refresh that runs inside the provider-owned write
   * lock before review or commit. Tools such as apply_diff use this to rebase
   * precomputed edits onto the current file content without owning writes.
   */
  prepareContent?: (
    currentContent: string,
  ) => EditReviewPrepareResult | Promise<EditReviewPrepareResult>;
  /**
   * Optional one-shot authorization prepared from the exact locked proposal.
   * Providers must rebuild the proposal and consume immediately before writing.
   */
  prepareOneShotAuthorization?: (
    proposal: PreparedWriteProposalInput,
  ) =>
    | OneShotWriteAuthorization
    | undefined
    | Promise<OneShotWriteAuthorization | undefined>;
  /** Whether the provider may create a missing file before writing. Defaults to true. */
  allowCreate?: boolean;
  operation?: EditReviewResult["operation"];
}

/**
 * Host-only wall-clock milliseconds spent in each step of an auto-approved
 * edit. Used for local telemetry and never returned to the model.
 */
export interface EditCommitTiming {
  /** Waiting for the per-file edit lock. */
  lockWaitMs: number;
  /** Reading the baseline and opening the document. */
  prepareMs: number;
  /** Waiting for the pre-edit diagnostics baseline to settle. */
  baselineDiagnosticsMs: number;
  /** Waiting for a clean editor copy to catch up with disk. */
  editorSyncMs: number;
  /** Applying and saving (or writing) the edit, including verification. */
  commitMs: number;
  /** Waiting for post-edit diagnostics to settle. */
  newDiagnosticsMs: number;
  totalMs: number;
}

export interface EditReviewResult {
  status?: "accepted" | "rejected" | "rejected_by_user" | "error";
  path?: string;
  operation?: "auto-approved" | "created" | "modified";
  user_edits?: string;
  format_on_save?: boolean;
  format_on_save_edits?: string;
  format_on_save_edits_omitted?: "size_cap";
  format_on_save_reverted_proposal?: true;
  format_on_save_changed_lines?: { added: number; removed: number };
  reviewed_changed_lines?: { added: number; removed: number };
  format_on_save_exceeds_proposal?: true;
  /** Host temp copy of the approved proposal, restorable with write_file restore_file. */
  approved_proposal_file?: string;
  eol_changed?: boolean;
  durability?: EditDurabilityEvidence;
  hint?: string;
  new_diagnostics?: string;
  finalContent?: string;
  note?: string;
  partial?: boolean;
  failed_blocks?: unknown[];
  failed_block_details?: unknown[];
  block_results?: unknown[];
  malformed_blocks?: number;
  atomic?: boolean;
  no_changes_applied?: boolean;
  reason?: string;
  follow_up?: string;
  error?: string;
  document_dirty?: boolean;
  document_state?: "matches_baseline" | "differs_from_baseline" | "unavailable";
  pending_buffer_matches_proposal?: boolean;
  /**
   * `buffer_replaced_failed_proposal`: the dirty buffer held exactly an
   * earlier AgentLink proposal over an unchanged disk file, so it was
   * replaced with this proposal; no user edit was in it.
   */
  recovered_dirty_buffer?:
    | "buffer_matched_proposal"
    | "buffer_matched_disk"
    | "buffer_replaced_failed_proposal";
  apply_failure?: EditApplyFailureRecovery;
  save_failure?: EditSaveFailureRecovery;
  auto_recovery?: AutoSaveRecovery;
  /**
   * How an auto-approved edit reached disk: `editor_save` saved VS Code's
   * copy (running save participants), `direct_write` wrote the exact bytes,
   * and `direct_write_stale_editor` wrote directly because VS Code's copy was
   * out of date with disk, skipping save participants to avoid a conflict.
   */
  commit_path?: EditCommitPath;
  next_steps?: string[];
  warnings?: string[];
  decision?: EditReviewDecision;
  writeApprovalResponse?: unknown;
  authorization?: WriteAuthorizationDecision;
  /** Compare-and-swap evidence when a caller-supplied baseline hash is stale. */
  expected_content_hash?: string;
  current_content_hash?: string;
  /** Host-only step timings; stripped from the public response. */
  timing?: EditCommitTiming;
}

export interface EditReviewProvider {
  reviewAndApply(params: EditReviewParams): Promise<EditReviewResult>;
}

export interface MultiFileEditReplacement {
  startOffset: number;
  endOffset: number;
  newText: string;
  matchId: string;
}

export interface MultiFileEditMatch {
  id: string;
  line: number;
  columnStart: number;
  columnEnd: number;
  matchText: string;
  replaceText: string;
  contextBefore: Array<{ lineNumber: number; text: string }>;
  matchLine: { lineNumber: number; text: string };
  contextAfter: Array<{ lineNumber: number; text: string }>;
}

export interface MultiFileEditFile {
  /** Required for regex proposals: context outside a match can affect captures. */
  regexBaselineHash?: string;
  absolutePath: string;
  relativePath: string;
  replacements: MultiFileEditReplacement[];
  matches: MultiFileEditMatch[];
}

export interface MultiFileEditReviewParams {
  find: string;
  replace: string;
  isRegex: boolean;
  files: MultiFileEditFile[];
  totalMatches: number;
  sessionId: string;
  approvalPanel?: unknown;
  onApprovalRequest?: OnApprovalRequest;
  prepareOneShotAuthorization?: EditReviewParams["prepareOneShotAuthorization"];
  /**
   * Save each changed file without format-on-save or other ordinary save
   * participants and verify exact disk preservation per file. Defaults to the
   * ordinary editor save.
   */
  saveWithoutFormatting?: boolean;
}

export interface MultiFileEditReviewProvider {
  reviewAndApply(params: MultiFileEditReviewParams): Promise<ToolResult>;
}

export interface RenameSymbolParams {
  path: string;
  line: number;
  column: number;
  newName: string;
  sessionId: string;
  approvalPanel?: unknown;
  onApprovalRequest?: OnApprovalRequest;
  /** The calling tool already authorized reading the source document. */
  sourceReadAuthorized?: boolean;
}

export interface RenameSymbolProvider {
  rename(params: RenameSymbolParams): Promise<ToolResult>;
}

export interface WriteApprovalQuery {
  sessionId: string;
  absolutePath: string;
  relativePath: string;
  inWorkspace: boolean;
  mode?: string;
}

export type WriteAuthorizationBasis =
  | "master_bypass"
  | "architect_plan"
  | "approve_for_me_temp"
  | "blanket_approval"
  | "write_rule"
  | "settings_rule"
  | "guardian"
  | "human"
  | "none";

export interface WriteAuthorizationDecision {
  allowed: boolean;
  basis: WriteAuthorizationBasis;
  scope?: "session" | "project" | "global" | "workspace_setting";
  rule?: { pattern: string; mode: "glob" | "prefix" | "exact" };
  reason?: string;
  decision?: EditReviewDecision;
}

export interface WriteApprovalPromptEvent extends WriteApprovalQuery {
  authorization: WriteAuthorizationDecision;
}

export interface WriteApprovalPolicyProvider {
  /** Explain the exact policy basis used for the automatic-write decision. */
  getAuthorization?(query: WriteApprovalQuery): WriteAuthorizationDecision;
  /** Compatibility convenience for callers that only need the decision bit. */
  canAutoApprove(query: WriteApprovalQuery): boolean;
  recordDecision(params: {
    decision: EditReviewDecision;
    sessionId: string;
    absolutePath: string;
    relativePath: string;
    inWorkspace: boolean;
    writeApprovalResponse?: unknown;
  }): void;
}

export function evaluateWriteAuthorization(
  provider: WriteApprovalPolicyProvider | undefined,
  query: WriteApprovalQuery,
): WriteAuthorizationDecision {
  if (!provider) return { allowed: false, basis: "none" };
  return (
    provider.getAuthorization?.(query) ?? {
      allowed: provider.canAutoApprove(query),
      basis: "none",
      reason: "legacy_policy_provider",
    }
  );
}
