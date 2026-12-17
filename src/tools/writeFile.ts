import { readFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import {
  getRelativePath,
  isPathInsideHostTemporaryDirectory,
  resolveAndValidatePath,
} from "../util/paths.js";
import type { ApprovalManager } from "../approvals/ApprovalManager.js";
import type { ApprovalPanelProvider } from "../approvals/ApprovalPanelProvider.js";

import {
  errorResult,
  successResult,
  type ToolResult,
} from "@agentlink/protocol/tool-result";
import type { OnApprovalRequest } from "@agentlink/protocol/inline-approval";
import type {
  EditReviewProvider,
  EditReviewParams,
  WriteApprovalPromptEvent,
  WriteApprovalPolicyProvider,
} from "../core/capabilities/editReview.js";
import {
  finalizeEditReviewResult,
  withEditTimingTelemetry,
} from "./editReviewResult.js";
import { handlePendingEditLockError } from "./pendingEditLock.js";
import { findRedactionPlaceholderOverwrite } from "../shared/structuredSecretRedaction.js";
import {
  DEFAULT_DIAGNOSTIC_DELAY_MS,
  evaluateWriteAuthorization,
} from "../core/capabilities/editReview.js";
import { hashEditContent } from "../core/editDurability.js";
import { readApprovedProposal } from "../util/approvedProposalArtifacts.js";

function getWriteRiskWarnings(
  relPath: string,
  content: string,
): string[] | undefined {
  const warnings: string[] = [];

  const isTestFile = /(?:^|\/).+\.(test|spec)\.[^.]+$/i.test(relPath);
  const hasVitestMock = /\bvi\.mock\s*\(/.test(content);
  const hasHoistedHelper = /\bvi\.hoisted\s*\(/.test(content);

  if (isTestFile && hasVitestMock && !hasHoistedHelper) {
    warnings.push(
      "This full-file rewrite targets a test file containing vi.mock(...). Vitest mock factories are hoisted, so references to later top-level variables can break at runtime. Review the diff carefully; apply_diff is often safer for small test edits.",
    );
  }

  return warnings.length > 0 ? warnings : undefined;
}

export interface WriteFileProviders {
  editReviewProvider?: EditReviewProvider;
  writeApprovalPolicyProvider?: WriteApprovalPolicyProvider;
  onApprovalPrompt?: (event: WriteApprovalPromptEvent) => void;
  prepareOneShotAuthorization?: EditReviewParams["prepareOneShotAuthorization"];
  diagnosticDelay?: number;
}

export async function handleWriteFile(
  params: {
    path: string;
    content?: string;
    restore_file?: string;
    save_without_formatting?: boolean;
    expected_content_hash?: string;
  },
  _approvalManager: ApprovalManager,
  approvalPanel: ApprovalPanelProvider,
  sessionId: string,
  onApprovalRequest?: OnApprovalRequest,
  mode?: string,
  providers: WriteFileProviders = {},
): Promise<ToolResult> {
  try {
    const { absolutePath: filePath, inWorkspace } = resolveAndValidatePath(
      params.path,
    );
    const relPath = getRelativePath(filePath);

    const restoreFile = params.restore_file?.trim() || undefined;
    if ((params.content === undefined) === (restoreFile === undefined)) {
      return errorResult(
        "write_file requires exactly one of content or restore_file",
        { path: relPath, reason: "invalid_content_source" },
      );
    }
    let content: string;
    let saveWithoutFormatting = params.save_without_formatting;
    if (restoreFile !== undefined) {
      if (!params.expected_content_hash) {
        return errorResult(
          "restore_file requires expected_content_hash: pass the post_edit_content_hash of the transformed save you are undoing.",
          { path: relPath, reason: "restore_requires_expected_hash" },
        );
      }
      const restored = await readApprovedProposal(restoreFile, filePath);
      if (!restored.ok) {
        return errorResult(restored.error, {
          path: relPath,
          reason: restored.reason,
          restore_file: restoreFile,
        });
      }
      content = restored.content;
      // Replaying the proposal through the same save participants would
      // reproduce the transformation it is meant to undo.
      saveWithoutFormatting = true;
    } else {
      content = params.content!;
    }

    if (
      mode === "review" &&
      (inWorkspace ||
        !path.isAbsolute(params.path) ||
        !isPathInsideHostTemporaryDirectory(filePath))
    ) {
      return errorResult(
        "Review mode can only use write_file for files inside the host temporary directory",
        {
          path: relPath,
          reason: "review_mode_temporary_write_only",
          temporaryDirectory: os.tmpdir(),
        },
      );
    }

    // Note: for writes, the diff view acts as the approval gate for outside-workspace paths.
    // No separate path access prompt — that would be double-prompting. The PathRule is stored
    // as a side effect when the user clicks "For Session"/"Always" on the diff view.

    if (!providers.editReviewProvider) {
      return errorResult("Edit review is unavailable in this runtime", {
        path: relPath,
        reason: "edit_review_unavailable",
      });
    }

    // read_file shows structured-config secrets as "[REDACTED]". Rewriting
    // the whole file from that view would silently replace real credentials.
    const existingContent = await readFile(filePath, "utf-8").catch(
      () => undefined,
    );
    const overwrittenKeys =
      existingContent === undefined
        ? undefined
        : findRedactionPlaceholderOverwrite(filePath, existingContent, content);
    if (overwrittenKeys) {
      return errorResult(
        "write_file would replace redacted secret values with the [REDACTED] placeholder. Use apply_diff to edit only the non-secret lines, or supply the real values if this task is authorised to change them.",
        {
          path: relPath,
          reason: "redaction_placeholder_overwrite",
          redacted_keys: overwrittenKeys,
        },
      );
    }

    const authorization = evaluateWriteAuthorization(
      providers.writeApprovalPolicyProvider,
      {
        sessionId,
        absolutePath: filePath,
        relativePath: relPath,
        inWorkspace,
        mode,
      },
    );
    const canAutoApprove = authorization.allowed;
    const expectedHash = params.expected_content_hash?.toLowerCase();
    const approvalPromptEvent = !canAutoApprove
      ? {
          authorization,
          sessionId,
          absolutePath: filePath,
          relativePath: relPath,
          inWorkspace,
          mode,
        }
      : undefined;

    const result = await providers.editReviewProvider.reviewAndApply({
      mode: canAutoApprove ? "auto" : "interactive",
      absolutePath: filePath,
      relativePath: relPath,
      content,
      outsideWorkspace: !inWorkspace,
      diagnosticDelay: providers.diagnosticDelay ?? DEFAULT_DIAGNOSTIC_DELAY_MS,
      saveWithoutFormatting,
      ...(expectedHash
        ? {
            // Compare-and-swap: runs inside the provider's write lock, so a
            // concurrent edit between the caller's read and this write is
            // refused rather than silently overwritten.
            prepareContent: (currentContent: string) => {
              const currentHash = hashEditContent(currentContent);
              return currentHash === expectedHash
                ? { status: "continue" as const, content }
                : {
                    status: "abort" as const,
                    result: {
                      status: "error" as const,
                      path: relPath,
                      reason: "content_hash_mismatch",
                      error:
                        "File changed since the content you based this rewrite on. Nothing was written.",
                      expected_content_hash: expectedHash,
                      current_content_hash: currentHash,
                      next_steps: [
                        "Re-read the file, merge the intervening change into your content, and retry with the new hash.",
                      ],
                    },
                  };
            },
          }
        : {}),
      approvalPanel,
      onApprovalRequest,
      prepareOneShotAuthorization: providers.prepareOneShotAuthorization,
      ...(approvalPromptEvent
        ? {
            onApprovalPresented: () =>
              providers.onApprovalPrompt?.(approvalPromptEvent),
          }
        : {}),
      sessionId,
    });

    if (!canAutoApprove && result.decision && result.decision !== "reject") {
      providers.writeApprovalPolicyProvider?.recordDecision({
        decision: result.decision,
        sessionId,
        absolutePath: filePath,
        relativePath: relPath,
        inWorkspace,
        writeApprovalResponse: result.writeApprovalResponse,
      });
    }

    const appliedAuthorization = result.authorization
      ? result.authorization
      : canAutoApprove
        ? authorization
        : result.decision
          ? {
              allowed: result.decision !== "reject",
              basis: "human" as const,
              decision: result.decision,
            }
          : undefined;

    const warnings =
      result.status === "accepted"
        ? getWriteRiskWarnings(relPath, content)
        : undefined;
    const finalized = finalizeEditReviewResult(result, {
      ...(appliedAuthorization ? { authorization: appliedAuthorization } : {}),
      ...(warnings
        ? { warnings: [...(result.warnings ?? []), ...warnings] }
        : {}),
    });
    return withEditTimingTelemetry(
      finalized.accepted ? successResult(finalized.response) : finalized.result,
      result.timing,
    );
  } catch (err) {
    return (
      handlePendingEditLockError(err, params.path) ??
      errorResult(err instanceof Error ? err.message : String(err), {
        path: params.path,
      })
    );
  }
}
