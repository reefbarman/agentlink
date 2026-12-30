import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import {
  DiffViewProvider,
  diagnoseEditApplyFailure,
  snapshotDiagnostics,
} from "../../integrations/DiffViewProvider.js";
import {
  captureDocumentState,
  canWriteDocumentDirectly,
  documentTextMatchesDisk,
  commitAndVerifyEdit,
  commitExactEditToDisk,
  logEditCommit,
  waitForDocumentToMatchDisk,
  documentChangedSince,
  documentMatchesTarget,
} from "../../integrations/editDurability.js";
import { getEditDurabilityPolicy } from "../../core/editDurability.js";
import {
  normalizeEditorText,
  type EditCommitPath,
  type EditCommitTiming,
  type EditReviewDecision,
  EditReviewParams,
  EditReviewProvider,
  EditReviewResult,
  EditorRevealParams,
  EditorRevealProvider,
  MultiFileEditReviewParams,
  MultiFileEditReviewProvider,
  OneShotWriteAuthorization,
  PreparedWriteProposal,
  RenameSymbolParams,
  RenameSymbolProvider,
  WriteApprovalPolicyProvider,
  WriteApprovalQuery,
} from "../../core/capabilities/editReview.js";
import type {
  FindReplaceFileGroup,
  FindReplacePreviewData,
} from "@agentlink/protocol/find-replace-preview";
import { isMemoryProtectedPath } from "../../approvals/protectedPaths.js";
import { classifyGuardianPathRisk } from "../../approvals/actionApprovalReview.js";
import {
  decisionToScope,
  saveInlineWriteTrustRules,
  saveWriteTrustRules,
} from "../../tools/writeApprovalUI.js";

import type { ApprovalManager } from "../../approvals/ApprovalManager.js";
import type { ApprovalPanelProvider } from "../../approvals/ApprovalPanelProvider.js";
import { FindReplacePreviewPanel } from "../../findReplace/FindReplacePreviewPanel.js";
import type { WriteApprovalResponse } from "../../approvals/ApprovalPanelProvider.js";
import {
  applyWorkspaceEditAndSave,
  applyWorkspaceEditAndSaveWithoutFormatting,
} from "./workspaceEditOrchestration.js";
import type { CommitAndVerifyEditResult } from "../../integrations/editDurability.js";
import {
  isOrphanedAgentProposalBuffer,
  recordAgentProposalBuffer,
} from "../../integrations/agentProposalBuffers.js";
import { approveOutsideWorkspaceAccess } from "../../tools/pathAccessUI.js";
import { getConfiguredMasterBypass } from "./agentLinkConfig.js";
import { canonicalizePath, getRelativePath } from "../../util/paths.js";
import { resolveAndValidatePath } from "../../util/paths.js";
import { hashContent } from "../../indexer/workerLib.js";
import { withFileLock, withFileLocks } from "../../util/fileLock.js";
import { withPrimaryEditorColumn } from "../../util/editorPlacement.js";
import { errorResult, type ToolResult } from "@agentlink/protocol/tool-result";

interface ClassifiedWriteTarget {
  absolutePath: string;
  inWorkspace: boolean;
}

function isApproveForMePolicy(
  policy:
    | import("@agentlink/protocol/terminal").TerminalApprovalModeSnapshot
    | undefined,
): boolean {
  return (
    policy?.commandApprovalPolicy === "approve-for-me" &&
    policy.approvalPolicy === "on-request" &&
    policy.approvalReviewer === "auto-review" &&
    policy.executionPreset === "workspace-write"
  );
}

function temporaryWriteRoot(absolutePath: string): string | undefined {
  const canonicalTarget = canonicalizePath(absolutePath);
  const temporaryRoots = [os.tmpdir()];
  if (process.platform === "darwin") {
    temporaryRoots.push("/tmp", "/private/tmp");
  }
  return temporaryRoots.map(canonicalizePath).find((canonicalRoot) => {
    const relative = path.relative(canonicalRoot, canonicalTarget);
    return (
      relative === "" ||
      (!relative.startsWith(`..${path.sep}`) &&
        relative !== ".." &&
        !path.isAbsolute(relative))
    );
  });
}

function isTemporaryWriteGuardianEligible(
  absolutePath: string,
  temporaryRoot: string,
): boolean {
  const canonicalTarget = canonicalizePath(absolutePath);
  const relativeParts = path
    .relative(temporaryRoot, canonicalTarget)
    .split(path.sep);
  const parentParts = relativeParts.slice(0, -1);
  const candidateHomes = [temporaryRoot];
  for (let index = 1; index <= parentParts.length; index += 1) {
    candidateHomes.push(
      path.join(temporaryRoot, ...parentParts.slice(0, index)),
    );
  }
  return candidateHomes.every(
    (home) =>
      classifyGuardianPathRisk(
        { status: "resolved", canonicalPath: canonicalTarget },
        { home },
      ).guardianEligible,
  );
}

function classifyWriteTargets(
  paths: readonly string[],
): ClassifiedWriteTarget[] | undefined {
  const targets: ClassifiedWriteTarget[] = [];
  const canonicalPaths = new Set<string>();
  try {
    for (const filePath of paths) {
      const target = resolveAndValidatePath(filePath);
      if (canonicalPaths.has(target.absolutePath)) return undefined;
      canonicalPaths.add(target.absolutePath);
      targets.push(target);
    }
  } catch {
    return undefined;
  }
  return targets;
}

function areWriteTargetsAutoApproved(
  targets: readonly ClassifiedWriteTarget[],
  approvalManager: ApprovalManager,
  sessionId: string,
): boolean {
  if (
    targets.some(
      (target) =>
        !classifyGuardianPathRisk({
          status: "resolved",
          canonicalPath: target.absolutePath,
        }).guardianEligible,
    )
  ) {
    return false;
  }
  if (getConfiguredMasterBypass()) return true;
  return targets.every((target) =>
    target.inWorkspace
      ? approvalManager.isAgentWriteApproved(sessionId, target.absolutePath)
      : approvalManager.isFileWriteApproved(sessionId, target.absolutePath),
  );
}

function proposedContentForTextEdits(
  document: vscode.TextDocument,
  edits: readonly vscode.TextEdit[],
): string | undefined {
  const baseline = document.getText();
  const replacements = edits
    .map((edit) => ({
      start: document.offsetAt(edit.range.start),
      end: document.offsetAt(edit.range.end),
      newText: edit.newText,
    }))
    .sort((left, right) => left.start - right.start || left.end - right.end);

  let previousEnd = -1;
  let previousStart = -1;
  for (const replacement of replacements) {
    if (
      replacement.start < 0 ||
      replacement.end < replacement.start ||
      replacement.end > baseline.length ||
      replacement.start < previousEnd ||
      replacement.start === previousStart
    ) {
      return undefined;
    }
    previousStart = replacement.start;
    previousEnd = replacement.end;
  }

  let proposed = baseline;
  for (let index = replacements.length - 1; index >= 0; index--) {
    const replacement = replacements[index]!;
    proposed =
      proposed.slice(0, replacement.start) +
      replacement.newText +
      proposed.slice(replacement.end);
  }
  return proposed;
}

async function buildPreparedWorkspaceEditProposals(
  entries: readonly (readonly [vscode.Uri, readonly vscode.TextEdit[]])[],
  expectedCanonicalPaths?: readonly string[],
): Promise<PreparedWriteProposal[] | undefined> {
  if (entries.length === 0) return undefined;
  const documents = await Promise.all(
    entries.map(([uri]) => vscode.workspace.openTextDocument(uri)),
  );
  const proposals: PreparedWriteProposal[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < entries.length; index++) {
    const [uri, edits] = entries[index]!;
    const canonicalPath = canonicalizePath(uri.fsPath);
    if (
      seen.has(canonicalPath) ||
      (expectedCanonicalPaths &&
        expectedCanonicalPaths[index] !== canonicalPath)
    ) {
      return undefined;
    }
    seen.add(canonicalPath);
    const document = documents[index]!;
    if (document.isDirty) return undefined;
    const baselineContent = document.getText();
    const proposedContent = proposedContentForTextEdits(document, edits);
    if (proposedContent === undefined) return undefined;
    proposals.push({
      absolutePath: canonicalPath,
      baselineExists: true,
      baselineContent,
      proposedContent,
    });
  }
  return proposals;
}

async function prepareAtomicWorkspaceEditAuthorization(
  edit: vscode.WorkspaceEdit,
  prepareOneShotAuthorization: MultiFileEditReviewParams["prepareOneShotAuthorization"],
): Promise<OneShotWriteAuthorization | undefined> {
  if (!prepareOneShotAuthorization) return undefined;
  const proposals = await buildPreparedWorkspaceEditProposals(edit.entries());
  if (!proposals) return undefined;
  return prepareOneShotAuthorization(proposals);
}

async function consumeAtomicWorkspaceEditAuthorization(
  edit: vscode.WorkspaceEdit,
  authorization: OneShotWriteAuthorization,
): Promise<boolean> {
  const entries = edit.entries();
  const current = await buildPreparedWorkspaceEditProposals(entries);
  return !!current && authorization.consume(current);
}

function renameFailureResult(params: {
  error: string;
  reason?: string;
  path: string;
  line: number;
  column: number;
  oldName: string;
  newName: string;
  languageId?: string;
}): ToolResult {
  return errorResult(params.error, {
    ...(params.reason ? { reason: params.reason } : {}),
    path: params.path,
    line: params.line,
    column: params.column,
    old_name: params.oldName,
    new_name: params.newName,
    ...(params.languageId ? { language_id: params.languageId } : {}),
    next_steps: [
      "Verify that line and column point to the intended symbol; both are 1-indexed.",
      "If the position is correct, inspect the symbol with get_hover or go_to_definition. When the language service cannot rename this element, use get_references and reviewed edits as a fallback.",
    ],
  });
}

export function createVscodeEditorRevealProvider(): EditorRevealProvider {
  return {
    async reveal(params: EditorRevealParams) {
      const uri = vscode.Uri.file(params.absolutePath);
      const stat = await fs.stat(params.absolutePath);
      if (stat.isDirectory()) {
        await vscode.commands.executeCommand("revealInExplorer", uri);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                status: "revealed",
                path: getRelativePath(params.absolutePath),
              }),
            },
          ],
        };
      }

      const doc = await vscode.workspace.openTextDocument(params.absolutePath);
      const editor = await vscode.window.showTextDocument(
        doc,
        withPrimaryEditorColumn({ preview: false }),
      );

      if (params.line) {
        const line = Math.max(0, params.line - 1);
        const col = Math.max(0, (params.column ?? 1) - 1);
        const startPos = new vscode.Position(line, col);

        if (params.end_line) {
          const endLine = Math.max(0, params.end_line - 1);
          const endCol = Math.max(0, (params.end_column ?? 1) - 1);
          const endPos = new vscode.Position(endLine, endCol);
          editor.selection = new vscode.Selection(startPos, endPos);
          editor.revealRange(
            new vscode.Range(startPos, endPos),
            vscode.TextEditorRevealType.InCenterIfOutsideViewport,
          );
        } else {
          editor.selection = new vscode.Selection(startPos, startPos);
          editor.revealRange(
            new vscode.Range(startPos, startPos),
            vscode.TextEditorRevealType.InCenterIfOutsideViewport,
          );
        }
      }

      const response: Record<string, unknown> = {
        status: "opened",
        path: getRelativePath(params.absolutePath),
      };
      if (params.line) response.line = params.line;
      if (params.column) response.column = params.column;
      if (params.end_line) response.end_line = params.end_line;
      if (params.end_column) response.end_column = params.end_column;

      return {
        content: [{ type: "text", text: JSON.stringify(response) }],
      };
    },
  };
}

type DirtyBufferRecovery = NonNullable<
  EditReviewResult["recovered_dirty_buffer"]
>;

function reconcileDirtyDocument(params: {
  document: vscode.TextDocument | undefined;
  absolutePath: string;
  baselineContent: string;
  proposedContent: string;
}): DirtyBufferRecovery | undefined {
  if (!params.document?.isDirty) return undefined;
  const bufferContent = params.document.getText();
  if (bufferContent === params.proposedContent) {
    return "buffer_matched_proposal";
  }
  if (bufferContent === params.baselineContent) {
    return "buffer_matched_disk";
  }
  if (
    isOrphanedAgentProposalBuffer(
      params.absolutePath,
      bufferContent,
      params.baselineContent,
    )
  ) {
    return "buffer_replaced_failed_proposal";
  }
  return undefined;
}

function dirtyDocumentConflictResult(params: {
  document: vscode.TextDocument;
  absolutePath: string;
  relativePath: string;
  baselineContent: string;
  proposedContent: string;
}): EditReviewResult {
  const targetPath = canonicalizePath(params.absolutePath);
  const trackedDocument = vscode.workspace.textDocuments.find(
    (document) =>
      document.uri.scheme === "file" &&
      !document.isClosed &&
      canonicalizePath(document.uri.fsPath) === targetPath &&
      document.isDirty,
  );
  const document = trackedDocument ?? params.document;
  const inspectable =
    document.uri.scheme === "file" &&
    !document.isClosed &&
    canonicalizePath(document.uri.fsPath) === targetPath;
  const pendingBufferMatchesProposal =
    normalizeEditorText(document.getText()) ===
    normalizeEditorText(params.proposedContent);
  return {
    error: "File has unsaved editor changes",
    path: params.relativePath,
    reason: "dirty_document_conflict",
    document_dirty: true,
    document_state:
      normalizeEditorText(document.getText()) ===
      normalizeEditorText(params.baselineContent)
        ? "matches_baseline"
        : "differs_from_baseline",
    pending_buffer_matches_proposal: pendingBufferMatchesProposal,
    next_steps: [
      !inspectable
        ? "This retained buffer is not an open file-backed editor for the target. Inspect it in VS Code before closing or saving anything; get_editor_state cannot inspect this buffer. Re-open the target and compose the edit again only after reconciling it."
        : pendingBufferMatchesProposal
          ? "The unsaved editor buffer already contains the proposed content. Inspect it with get_editor_state, then use save_editor with its hashes/version for a reviewed exact save."
          : "The unsaved editor buffer differs from the proposed content. Use get_editor_state to compare it with disk. Save the existing buffer with save_editor only if it is correct; otherwise reconcile it in VS Code.",
    ],
  };
}

type AutoApprovedCommit =
  | { kind: "aborted"; result: EditReviewResult }
  | {
      kind: "committed";
      commit: CommitAndVerifyEditResult & { commit_path: EditCommitPath };
    };

const STALE_EDITOR_WRITE_WARNING =
  "VS Code's copy of this file was out of date with disk, so the edit was written to disk directly without format-on-save or other save actions. This avoids a save conflict dialog. Run the project formatter if formatting matters.";

/**
 * Apply and commit an auto-approved edit without opening an editor tab or
 * risking a VS Code save conflict.
 *
 * - Exact saves of a clean document write straight to disk.
 * - Ordinary saves first wait for VS Code's copy to match disk, then edit and
 *   `document.save()` it so format-on-save and code actions still run. When
 *   the copy stays out of date with disk, saving it would make VS Code show a
 *   "file is newer" Compare/Overwrite dialog, so the edit is written to disk
 *   directly instead and reported as `direct_write_stale_editor`.
 * - A dirty buffer that only holds an earlier agent proposal is edited and
 *   saved through VS Code as before.
 *
 * Callers must hold the file lock.
 */
type EditTimingStep = Exclude<keyof EditCommitTiming, "totalMs">;

/** Accumulates wall-clock time per auto-approved edit step for telemetry. */
function createEditTimingRecorder(startedAt: number) {
  const timing: EditCommitTiming = {
    lockWaitMs: Date.now() - startedAt,
    prepareMs: 0,
    baselineDiagnosticsMs: 0,
    editorSyncMs: 0,
    commitMs: 0,
    newDiagnosticsMs: 0,
    totalMs: 0,
  };
  return {
    record(step: EditTimingStep, ms: number): void {
      timing[step] += Math.max(0, ms);
    },
    async measure<T>(step: EditTimingStep, run: () => Promise<T>): Promise<T> {
      const stepStartedAt = Date.now();
      try {
        return await run();
      } finally {
        timing[step] += Date.now() - stepStartedAt;
      }
    },
    finish(): EditCommitTiming {
      return { ...timing, totalMs: Date.now() - startedAt };
    },
  };
}

type EditTimingRecorder = ReturnType<typeof createEditTimingRecorder>;

async function commitAutoApprovedEdit(args: {
  doc: vscode.TextDocument;
  params: EditReviewParams;
  snap: ReturnType<typeof snapshotDiagnostics>;
  baselineExists: boolean;
  baselineContent: string;
  content: string;
  timing: EditTimingRecorder;
}): Promise<AutoApprovedCommit> {
  const {
    doc,
    params,
    snap,
    baselineExists,
    baselineContent,
    content,
    timing,
  } = args;
  const documentState = captureDocumentState(doc);
  await timing.measure("baselineDiagnosticsMs", () =>
    snap.settleBaseline(params.diagnosticDelay, {
      reuseSettledOpenDocument: true,
    }),
  );
  // A clean buffer that now holds exactly the baseline the edit was composed
  // against is a late reload of the previous write (for example VS Code
  // catching up after a back-to-back edit), not a concurrent user change.
  const settledOnBaseline =
    documentMatchesTarget(doc, params.absolutePath) &&
    !doc.isDirty &&
    normalizeEditorText(doc.getText()) === normalizeEditorText(baselineContent);
  if (
    !settledOnBaseline &&
    documentChangedSince(doc, params.absolutePath, documentState)
  ) {
    return {
      kind: "aborted",
      result: {
        error: "Edit document changed while preparing diagnostics",
        path: params.relativePath,
        reason: "apply_edit_failed",
        next_steps: [
          "The editor buffer is preserved. Re-read the target file before composing the edit again.",
          ...(!baselineExists
            ? [
                "The new file placeholder and any created directories are retained.",
              ]
            : []),
        ],
      },
    };
  }

  const commitRequest = {
    document: doc,
    absolutePath: params.absolutePath,
    relativePath: params.relativePath,
    baselineExists,
    baselineContent,
    approvedContent: content,
    reviewState: "dirty_document_preserved" as const,
    saveWithoutFormatting: params.saveWithoutFormatting,
    autoApproved: true,
  };
  const exact =
    params.saveWithoutFormatting ||
    getEditDurabilityPolicy(params.relativePath) === "preserve_exact";
  // Direct writes emit UTF-8, so only use them when VS Code decoded the file
  // as UTF-8; other encodings keep the editor save path.
  if (!doc.isDirty && canWriteDocumentDirectly(doc, baselineContent)) {
    const editorInSync =
      exact ||
      (await timing.measure("editorSyncMs", () =>
        waitForDocumentToMatchDisk(doc, params.absolutePath, baselineContent),
      ));
    if (exact || !editorInSync) {
      snap.beginPostChangeObservation();
      const commit = await timing.measure("commitMs", () =>
        commitExactEditToDisk({
          ...commitRequest,
          editorKnownStale: !editorInSync,
        }),
      );
      snap.recordPostChangeDocumentVersion();
      const commitPath: EditCommitPath = editorInSync
        ? "direct_write"
        : "direct_write_stale_editor";
      logEditCommit(
        `${commitPath} ${commit.status}: ${params.absolutePath}${
          commit.reason ? ` (${commit.reason})` : ""
        }`,
      );
      return {
        kind: "committed",
        commit: {
          ...commit,
          commit_path: commitPath,
          ...(commitPath === "direct_write_stale_editor" &&
          commit.status === "accepted"
            ? {
                warnings: [
                  ...(commit.warnings ?? []),
                  STALE_EDITOR_WRITE_WARNING,
                ],
              }
            : {}),
        },
      };
    }
  }

  const commitStartedAt = Date.now();
  if (doc.getText() !== content) {
    snap.beginPostChangeObservation();
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      doc.uri,
      new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
      content,
    );
    if (!(await vscode.workspace.applyEdit(edit))) {
      return {
        kind: "aborted",
        result: {
          error: "File edit failed",
          path: params.relativePath,
          reason: "apply_edit_failed",
          ...(await diagnoseEditApplyFailure({
            absolutePath: params.absolutePath,
            baselineContent,
            document: doc,
          })),
        },
      };
    }
    recordAgentProposalBuffer(params.absolutePath, content, baselineContent);
  }
  snap.recordPostChangeDocumentVersion();
  const commit = await commitAndVerifyEdit(commitRequest);
  timing.record("commitMs", Date.now() - commitStartedAt);
  if (commit.status !== "accepted" || commit.auto_recovery) {
    logEditCommit(
      `editor_save ${commit.status}: ${params.absolutePath}${
        commit.reason ? ` (${commit.reason})` : ""
      }${commit.auto_recovery ? ` recovery=${commit.auto_recovery}` : ""}`,
    );
  }
  return {
    kind: "committed",
    commit: { ...commit, commit_path: "editor_save" },
  };
}

export function createVscodeEditReviewProvider(): EditReviewProvider {
  return {
    async reviewAndApply(params: EditReviewParams) {
      // Don't apply the open workspace's save participants to another project.
      if (
        params.outsideWorkspace &&
        params.saveWithoutFormatting === undefined
      ) {
        params = { ...params, saveWithoutFormatting: true };
      }
      if (params.mode === "auto") {
        const startedAt = Date.now();
        return await withFileLock(params.absolutePath, async () => {
          const timing = createEditTimingRecorder(startedAt);
          const lockAcquiredAt = Date.now();
          const snap = snapshotDiagnostics(params.absolutePath);
          try {
            await fs.mkdir(path.dirname(params.absolutePath), {
              recursive: true,
            });

            let baselineExists = true;
            try {
              await fs.access(params.absolutePath);
            } catch {
              baselineExists = false;
              if (params.allowCreate === false) {
                return {
                  error: "File not found",
                  path: params.relativePath,
                };
              }
              await fs.writeFile(params.absolutePath, "", "utf-8");
            }

            const baselineContent = baselineExists
              ? await fs.readFile(params.absolutePath, "utf-8")
              : "";
            let content = params.content;
            if (params.prepareContent) {
              const prepared = await params.prepareContent(baselineContent);
              if (prepared.status === "abort") {
                return prepared.result;
              }
              content = prepared.content;
            }

            const doc = await vscode.workspace.openTextDocument(
              params.absolutePath,
            );
            const recoveredDirtyBuffer = reconcileDirtyDocument({
              document: doc,
              absolutePath: params.absolutePath,
              baselineContent,
              proposedContent: content,
            });
            if (doc.isDirty && !recoveredDirtyBuffer) {
              return dirtyDocumentConflictResult({
                document: doc,
                absolutePath: params.absolutePath,
                relativePath: params.relativePath,
                baselineContent,
                proposedContent: content,
              });
            }
            if (!documentMatchesTarget(doc, params.absolutePath)) {
              return {
                error: "Edit document does not match the target file",
                path: params.relativePath,
                reason: "document_target_mismatch",
                next_steps: [
                  "Inspect the retained buffer in VS Code, then re-open the target file and compose the edit again.",
                ],
              };
            }
            timing.record("prepareMs", Date.now() - lockAcquiredAt);
            const committed = await commitAutoApprovedEdit({
              doc,
              params,
              snap,
              baselineExists,
              baselineContent,
              content,
              timing,
            });
            if (committed.kind === "aborted") return committed.result;
            const commit = committed.commit;
            const newDiagnostics = await timing.measure(
              "newDiagnosticsMs",
              () =>
                snap.collectNewErrors(params.diagnosticDelay, baselineContent),
            );
            return {
              ...commit,
              operation: params.operation ?? "auto-approved",
              ...(recoveredDirtyBuffer
                ? { recovered_dirty_buffer: recoveredDirtyBuffer }
                : {}),
              ...(newDiagnostics ? { new_diagnostics: newDiagnostics } : {}),
              timing: timing.finish(),
            };
          } finally {
            snap.dispose();
          }
        });
      }

      return await withFileLock(params.absolutePath, async () => {
        const readBaseline = async () => {
          try {
            return {
              exists: true as const,
              content: await fs.readFile(params.absolutePath, "utf-8"),
            };
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            return { exists: false as const, content: "" };
          }
        };
        const prepare = async (baselineContent: string) => {
          if (!params.prepareContent) {
            return { status: "continue" as const, content: params.content };
          }
          return params.prepareContent(baselineContent);
        };

        let baseline = await readBaseline();
        let existingDocument = baseline.exists
          ? await vscode.workspace.openTextDocument(params.absolutePath)
          : undefined;
        let prepared = await prepare(baseline.content);
        if (prepared.status === "abort") return prepared.result;
        let content = prepared.content;
        let recoveredDirtyBuffer = reconcileDirtyDocument({
          document: existingDocument,
          absolutePath: params.absolutePath,
          baselineContent: baseline.content,
          proposedContent: content,
        });
        if (existingDocument?.isDirty && !recoveredDirtyBuffer) {
          return dirtyDocumentConflictResult({
            document: existingDocument,
            absolutePath: params.absolutePath,
            relativePath: params.relativePath,
            baselineContent: baseline.content,
            proposedContent: content,
          });
        }

        if (params.outsideWorkspace && params.prepareOneShotAuthorization) {
          const proposal = {
            absolutePath: canonicalizePath(params.absolutePath),
            baselineExists: baseline.exists,
            baselineContent: baseline.content,
            proposedContent: content,
          };
          const authorization =
            await params.prepareOneShotAuthorization(proposal);
          if (authorization) {
            baseline = await readBaseline();
            existingDocument = baseline.exists
              ? await vscode.workspace.openTextDocument(params.absolutePath)
              : undefined;
            prepared = await prepare(baseline.content);
            if (prepared.status === "abort") return prepared.result;
            content = prepared.content;
            const currentProposal = {
              absolutePath: canonicalizePath(params.absolutePath),
              baselineExists: baseline.exists,
              baselineContent: baseline.content,
              proposedContent: content,
            };
            recoveredDirtyBuffer = reconcileDirtyDocument({
              document: existingDocument,
              absolutePath: params.absolutePath,
              baselineContent: baseline.content,
              proposedContent: content,
            });
            if (existingDocument?.isDirty && !recoveredDirtyBuffer) {
              return dirtyDocumentConflictResult({
                document: existingDocument,
                absolutePath: params.absolutePath,
                relativePath: params.relativePath,
                baselineContent: baseline.content,
                proposedContent: content,
              });
            }
            if (authorization.consume(currentProposal)) {
              // Guardian review time before this point is not an edit step.
              const timing = createEditTimingRecorder(Date.now());
              const snap = snapshotDiagnostics(params.absolutePath);
              try {
                await fs.mkdir(path.dirname(params.absolutePath), {
                  recursive: true,
                });
                if (!baseline.exists) {
                  if (params.allowCreate === false) {
                    return {
                      error: "File not found",
                      path: params.relativePath,
                    };
                  }
                  await fs.writeFile(params.absolutePath, "", "utf-8");
                }
                const doc =
                  existingDocument ??
                  (await vscode.workspace.openTextDocument(
                    params.absolutePath,
                  ));
                timing.record("prepareMs", timing.finish().totalMs);
                const committed = await commitAutoApprovedEdit({
                  doc,
                  params,
                  snap,
                  baselineExists: baseline.exists,
                  baselineContent: baseline.content,
                  content,
                  timing,
                });
                if (committed.kind === "aborted") return committed.result;
                const commit = committed.commit;
                const newDiagnostics = await timing.measure(
                  "newDiagnosticsMs",
                  () =>
                    snap.collectNewErrors(
                      params.diagnosticDelay,
                      baseline.content,
                    ),
                );
                return {
                  ...commit,
                  operation: params.operation ?? "auto-approved",
                  authorization: authorization.authorization,
                  timing: timing.finish(),
                  ...(recoveredDirtyBuffer
                    ? { recovered_dirty_buffer: recoveredDirtyBuffer }
                    : {}),
                  ...(newDiagnostics
                    ? { new_diagnostics: newDiagnostics }
                    : {}),
                };
              } finally {
                snap.dispose();
              }
            }
          }
        }

        const diffView = new DiffViewProvider(
          params.diagnosticDelay,
          undefined,
          params.saveWithoutFormatting,
        );

        try {
          await diffView.open(
            params.absolutePath,
            params.relativePath,
            content,
            {
              outsideWorkspace: params.outsideWorkspace,
            },
          );
          const decision = (await diffView.waitForUserDecision(
            params.approvalPanel as ApprovalPanelProvider,
            params.onApprovalRequest,
            params.sessionId,
            params.onApprovalPresented,
          )) as EditReviewDecision;

          if (decision === "reject") {
            return {
              ...(await diffView.revertChanges(
                diffView.writeApprovalResponse?.rejectionReason,
              )),
              decision,
              writeApprovalResponse: diffView.writeApprovalResponse,
              ...(recoveredDirtyBuffer
                ? { recovered_dirty_buffer: recoveredDirtyBuffer }
                : {}),
            };
          }

          return {
            ...(await diffView.saveChanges()),
            decision,
            writeApprovalResponse: diffView.writeApprovalResponse,
            ...(recoveredDirtyBuffer
              ? { recovered_dirty_buffer: recoveredDirtyBuffer }
              : {}),
          };
        } finally {
          diffView.dispose();
        }
      });
    },
  };
}

interface ExactReplacementWrite {
  absolutePath: string;
  relativePath: string;
  document: vscode.TextDocument;
  proposedContent: string;
}

/**
 * Commit exact find_and_replace changes straight to disk, without editing
 * VS Code's copies or opening editor tabs, when every target is a clean UTF-8
 * document that matches disk. Returns undefined, writing nothing, when any
 * target needs the editor save path. Callers must hold every file lock.
 */
async function commitExactReplacementsToDisk(
  writes: readonly ExactReplacementWrite[],
): Promise<CommitAndVerifyEditResult[] | undefined> {
  const baselines: string[] = [];
  for (const write of writes) {
    let disk: string;
    try {
      disk = await fs.readFile(write.absolutePath, "utf-8");
    } catch {
      return undefined;
    }
    if (
      write.document.isDirty ||
      !documentMatchesTarget(write.document, write.absolutePath) ||
      !canWriteDocumentDirectly(write.document, disk) ||
      !documentTextMatchesDisk(write.document.getText(), disk)
    ) {
      return undefined;
    }
    baselines.push(disk);
  }
  const commits: CommitAndVerifyEditResult[] = [];
  for (let index = 0; index < writes.length; index++) {
    const write = writes[index]!;
    const commit = await commitExactEditToDisk({
      document: write.document,
      absolutePath: write.absolutePath,
      relativePath: write.relativePath,
      baselineExists: true,
      baselineContent: baselines[index]!,
      approvedContent: write.proposedContent,
      reviewState: "dirty_document_preserved",
      saveWithoutFormatting: true,
      autoApproved: true,
    });
    if (commit.status !== "accepted") {
      logEditCommit(
        `find_and_replace direct_write ${commit.status}: ${write.absolutePath}${
          commit.reason ? ` (${commit.reason})` : ""
        }`,
      );
    }
    commits.push(commit);
  }
  return commits;
}

/**
 * Build the public find_and_replace result for a save_without_formatting
 * commit. Full success requires durable evidence with a final-content hash for
 * every changed file; anything less is an error naming the affected files.
 */
function buildExactSaveReplacementResult(params: {
  commits: readonly CommitAndVerifyEditResult[];
  changes: readonly number[];
  success: Record<string, unknown>;
}): ToolResult {
  const files: Array<Record<string, unknown>> = [];
  const savedFiles: string[] = [];
  const failedFiles: string[] = [];

  params.commits.forEach((commit, index) => {
    const {
      status,
      path: filePath,
      finalContent: _finalContent,
      decision: _decision,
      writeApprovalResponse: _writeApprovalResponse,
      ...details
    } = commit;
    const changes = params.changes[index] ?? 0;
    const finalHash =
      commit.durability?.status === "durable"
        ? commit.durability.final_content_hash
        : undefined;
    if (status === "accepted" && finalHash) {
      savedFiles.push(filePath);
      files.push({
        path: filePath,
        changes,
        durability: commit.durability,
        post_edit_content_hash: finalHash,
      });
      return;
    }
    failedFiles.push(filePath);
    files.push({
      path: filePath,
      changes,
      status: "error",
      ...details,
      ...(status === "accepted"
        ? {
            error: "Save did not provide durable evidence",
            reason: "missing_durability_evidence",
          }
        : {}),
    });
  });

  if (failedFiles.length === 0) {
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            { ...params.success, save_without_formatting: true, files },
            null,
            2,
          ),
        },
      ],
    };
  }

  const {
    status: _status,
    files: _files,
    files_changed: _filesChanged,
    ...context
  } = params.success;
  return errorResult(
    `Failed to save ${failedFiles.length} of ${params.commits.length} replacement file${params.commits.length !== 1 ? "s" : ""} without formatting`,
    {
      ...context,
      status: savedFiles.length > 0 ? "partial" : "error",
      reason: "save_without_formatting_failed",
      save_without_formatting: true,
      saved_files: savedFiles,
      failed_files: failedFiles,
      files,
      next_steps: [
        "Replacements in saved_files were saved and verified; do not repeat them.",
        "For each failed file, follow its next_steps and re-read it before retrying.",
      ],
    },
  );
}

export function createVscodeMultiFileEditReviewProvider(
  approvalManager: ApprovalManager,
  extensionUri: vscode.Uri,
): MultiFileEditReviewProvider {
  return {
    async reviewAndApply(params: MultiFileEditReviewParams) {
      let previewPanel: FindReplacePreviewPanel | undefined;
      try {
        const fileGroups: FindReplaceFileGroup[] = params.files.map((file) => ({
          path: file.relativePath,
          matches: file.matches,
        }));
        const filesPreview = params.files.map((file) => ({
          path: file.relativePath,
          changes: file.replacements.length,
        }));

        const targets = classifyWriteTargets(
          params.files.map((file) => file.absolutePath),
        );
        let canAutoApprove =
          !!targets &&
          areWriteTargetsAutoApproved(
            targets,
            approvalManager,
            params.sessionId,
          );

        let followUp: string | undefined;
        let acceptedIds: Set<string> | undefined;

        if (
          !canAutoApprove &&
          targets?.some((target) => !target.inWorkspace) &&
          params.prepareOneShotAuthorization
        ) {
          const candidateEdit = new vscode.WorkspaceEdit();
          let candidateMatchesBaseline = true;
          for (const file of params.files) {
            const uri = vscode.Uri.file(file.absolutePath);
            const doc = await vscode.workspace.openTextDocument(uri);
            const baselineContent = doc.getText();
            const staleRegex =
              params.isRegex &&
              hashContent(baselineContent) !== file.regexBaselineHash;
            const matchesById = new Map(
              file.matches.map((match) => [match.id, match.matchText]),
            );
            for (const replacement of file.replacements) {
              const expectedMatch = matchesById.get(replacement.matchId);
              if (
                staleRegex ||
                expectedMatch === undefined ||
                baselineContent.slice(
                  replacement.startOffset,
                  replacement.endOffset,
                ) !== expectedMatch
              ) {
                candidateMatchesBaseline = false;
                break;
              }
              candidateEdit.replace(
                uri,
                new vscode.Range(
                  doc.positionAt(replacement.startOffset),
                  doc.positionAt(replacement.endOffset),
                ),
                replacement.newText,
              );
            }
            if (!candidateMatchesBaseline) break;
          }
          const authorization = candidateMatchesBaseline
            ? await prepareAtomicWorkspaceEditAuthorization(
                candidateEdit,
                params.prepareOneShotAuthorization,
              )
            : undefined;
          if (authorization) {
            const guardianResult = await withFileLocks(
              targets.map((target) => target.absolutePath),
              async () => {
                if (
                  !(await consumeAtomicWorkspaceEditAuthorization(
                    candidateEdit,
                    authorization,
                  ))
                ) {
                  return undefined;
                }
                if (params.saveWithoutFormatting) {
                  return applyWorkspaceEditAndSaveWithoutFormatting({
                    autoApproved: true,
                    edit: candidateEdit,
                    targets: params.files.map((file) => ({
                      absolutePath: file.absolutePath,
                      relativePath: file.relativePath,
                    })),
                    applyFailure: errorResult("Failed to apply replacements", {
                      no_changes_applied: true,
                    }),
                    buildResult: (commits) =>
                      buildExactSaveReplacementResult({
                        commits,
                        changes: params.files.map(
                          (file) => file.replacements.length,
                        ),
                        success: {
                          status: "applied",
                          find: params.find,
                          replace: params.replace,
                          files_changed: filesPreview.length,
                          total_replacements: params.totalMatches,
                          authorization: authorization.authorization,
                        },
                      }),
                  });
                }
                return applyWorkspaceEditAndSave({
                  edit: candidateEdit,
                  affectedPaths: targets.map((target) => target.absolutePath),
                  applyFailure: {
                    content: [
                      {
                        type: "text" as const,
                        text: JSON.stringify({
                          error: "Failed to apply replacements",
                        }),
                      },
                    ],
                  },
                  saveFailure: {
                    content: [
                      {
                        type: "text" as const,
                        text: JSON.stringify({
                          error: "Failed to save replacement changes",
                        }),
                      },
                    ],
                  },
                  buildSuccess: () => ({
                    content: [
                      {
                        type: "text" as const,
                        text: JSON.stringify(
                          {
                            status: "applied",
                            find: params.find,
                            replace: params.replace,
                            files_changed: filesPreview.length,
                            total_replacements: params.totalMatches,
                            files: filesPreview,
                            authorization: authorization.authorization,
                          },
                          null,
                          2,
                        ),
                      },
                    ],
                  }),
                });
              },
            );
            if (guardianResult) return guardianResult;
          }
        }

        if (!canAutoApprove) {
          previewPanel = new FindReplacePreviewPanel(extensionUri);
          const previewData: FindReplacePreviewData = {
            findText: params.find,
            replaceText: params.replace,
            isRegex: params.isRegex,
            fileGroups,
            totalMatches: params.totalMatches,
          };
          previewPanel.show(previewData);

          if (params.onApprovalRequest) {
            const filesDetail = filesPreview
              .map(
                (file) =>
                  `${file.path} (${file.changes} change${file.changes !== 1 ? "s" : ""})`,
              )
              .join("\n");
            const approvalResponse = await params.onApprovalRequest(
              {
                kind: "rename",
                title: `Replace \`${params.find}\` → \`${params.replace}\`?`,
                detail: `${params.totalMatches} match${params.totalMatches !== 1 ? "es" : ""} across ${filesPreview.length} file${filesPreview.length !== 1 ? "s" : ""}:\n${filesDetail}`,
                targetPath: filesPreview[0]?.path,
                choices: [
                  { label: "Accept all", value: "accept", isPrimary: true },
                  { label: "Reject", value: "reject", isDanger: true },
                ],
              },
              params.sessionId,
            );
            const decision =
              typeof approvalResponse === "string"
                ? approvalResponse
                : approvalResponse.decision;
            followUp =
              typeof approvalResponse === "string"
                ? undefined
                : approvalResponse.followUp;
            const rejectionReason =
              typeof approvalResponse === "string"
                ? undefined
                : approvalResponse.rejectionReason;
            if (decision === "reject") {
              return {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      status: "rejected_by_user",
                      find: params.find,
                      replace: params.replace,
                      ...(rejectionReason ? { reason: rejectionReason } : {}),
                      ...(followUp ? { follow_up: followUp } : {}),
                    }),
                  },
                ],
              };
            }
            saveInlineWriteTrustRules({
              response: approvalResponse,
              approvalManager,
              sessionId: params.sessionId,
              absolutePath: params.files[0]?.absolutePath ?? params.find,
              relPath:
                filesPreview.length > 0
                  ? filesPreview[0].path
                  : "find-and-replace",
              inWorkspace: targets?.[0]?.inWorkspace ?? true,
            });
            acceptedIds = previewPanel.getAcceptedMatchIds();
          } else {
            const approvalPanel = params.approvalPanel as ApprovalPanelProvider;
            const { promise } = approvalPanel.enqueueRenameApproval(
              params.find,
              params.replace,
              filesPreview,
              params.totalMatches,
              {
                sessionId: params.sessionId,
                targetPath: filesPreview[0]?.path,
              },
            );

            const response = await promise;
            followUp = response.followUp;

            if (response.decision === "reject") {
              return {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      status: "rejected_by_user",
                      find: params.find,
                      replace: params.replace,
                      reason: response.rejectionReason,
                    }),
                  },
                ],
              };
            }

            acceptedIds = previewPanel.getAcceptedMatchIds();
            saveWriteTrustRules({
              panelResponse: response,
              approvalManager,
              sessionId: params.sessionId,
              absolutePath: params.files[0]?.absolutePath ?? params.find,
              relPath:
                filesPreview.length > 0
                  ? filesPreview[0].path
                  : "find-and-replace",
              inWorkspace: targets?.[0]?.inWorkspace ?? true,
            });
          }
          previewPanel.close();
          previewPanel = undefined;
        }

        // Exact saves verify each file through the shared single-file commit
        // path, which requires the per-file edit locks. Hold them across the
        // stale-match check too, so the verified baseline is the one edited.
        const buildAndApply = async (): Promise<ToolResult> => {
          const edit = new vscode.WorkspaceEdit();
          let appliedCount = 0;
          const appliedFiles: Array<{ path: string; changes: number }> = [];
          const appliedTargets: Array<{
            absolutePath: string;
            relativePath: string;
          }> = [];
          const exactWrites: ExactReplacementWrite[] = [];

          for (const file of params.files) {
            const uri = vscode.Uri.file(file.absolutePath);
            const doc = await vscode.workspace.openTextDocument(uri);
            // Saving a clean copy that has not reloaded a newer disk version
            // raises VS Code's "file is newer" Compare/Overwrite dialog.
            if (doc.uri.scheme === "file" && !doc.isDirty) {
              const diskContent = await fs
                .readFile(file.absolutePath, "utf-8")
                .catch(() => undefined);
              if (
                diskContent !== undefined &&
                !(await waitForDocumentToMatchDisk(
                  doc,
                  file.absolutePath,
                  diskContent,
                ))
              ) {
                return {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        status: "stale_proposal",
                        reason: "editor_out_of_date_with_disk",
                        no_changes_applied: true,
                        path: file.relativePath,
                        message:
                          "VS Code has not reloaded this file since it changed on disk. Retry the replacement shortly, or edit the file with apply_diff or write_file.",
                      }),
                    },
                  ],
                };
              }
            }
            const baselineContent = doc.getText();
            const staleRegex =
              params.isRegex &&
              hashContent(baselineContent) !== file.regexBaselineHash;
            const matchesById = new Map(
              file.matches.map((match) => [match.id, match.matchText]),
            );
            let fileChanges = 0;
            let proposedContent = baselineContent;
            const acceptedReplacements = file.replacements
              .filter(
                (replacement) =>
                  !acceptedIds || acceptedIds.has(replacement.matchId),
              )
              .sort((left, right) => right.startOffset - left.startOffset);
            for (const replacement of acceptedReplacements) {
              proposedContent =
                proposedContent.slice(0, replacement.startOffset) +
                replacement.newText +
                proposedContent.slice(replacement.endOffset);
            }
            for (const replacement of file.replacements) {
              if (!acceptedIds || acceptedIds.has(replacement.matchId)) {
                const expectedMatch = matchesById.get(replacement.matchId);
                if (
                  staleRegex ||
                  expectedMatch === undefined ||
                  baselineContent.slice(
                    replacement.startOffset,
                    replacement.endOffset,
                  ) !== expectedMatch
                ) {
                  return {
                    content: [
                      {
                        type: "text",
                        text: JSON.stringify({
                          status: "stale_proposal",
                          no_changes_applied: true,
                          path: file.relativePath,
                          match_id: replacement.matchId,
                          message:
                            "File content changed after the replacement preview; review a fresh proposal before retrying.",
                        }),
                      },
                    ],
                  };
                }
                edit.replace(
                  uri,
                  new vscode.Range(
                    doc.positionAt(replacement.startOffset),
                    doc.positionAt(replacement.endOffset),
                  ),
                  replacement.newText,
                );
                fileChanges++;
              }
            }
            if (fileChanges > 0) {
              appliedCount += fileChanges;
              appliedFiles.push({
                path: file.relativePath,
                changes: fileChanges,
              });
              appliedTargets.push({
                absolutePath: file.absolutePath,
                relativePath: file.relativePath,
              });
              exactWrites.push({
                absolutePath: file.absolutePath,
                relativePath: file.relativePath,
                document: doc,
                proposedContent,
              });
            }
          }

          if (appliedCount === 0) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    status: "no_changes",
                    find: params.find,
                    replace: params.replace,
                    message: "All matches were excluded by user",
                  }),
                },
              ],
            };
          }

          if (params.saveWithoutFormatting) {
            const buildResult = (
              commits: readonly CommitAndVerifyEditResult[],
            ) =>
              buildExactSaveReplacementResult({
                commits,
                changes: appliedFiles.map((file) => file.changes),
                success: {
                  status: "applied",
                  find: params.find,
                  replace: params.replace,
                  files_changed: appliedFiles.length,
                  total_replacements: appliedCount,
                  ...(acceptedIds && appliedCount < params.totalMatches
                    ? { excluded: params.totalMatches - appliedCount }
                    : {}),
                  ...(followUp ? { follow_up: followUp } : {}),
                },
              });
            const directCommits =
              await commitExactReplacementsToDisk(exactWrites);
            if (directCommits) return buildResult(directCommits);
            return await applyWorkspaceEditAndSaveWithoutFormatting({
              autoApproved: canAutoApprove,
              edit,
              targets: appliedTargets,
              applyFailure: errorResult("Failed to apply replacements", {
                no_changes_applied: true,
              }),
              buildResult,
            });
          }

          return await applyWorkspaceEditAndSave({
            edit,
            affectedPaths: params.files.map((file) => file.absolutePath),
            applyFailure: {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({
                    error: "Failed to apply replacements",
                  }),
                },
              ],
            },
            saveFailure: {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({
                    error: "Failed to save replacement changes",
                  }),
                },
              ],
            },
            buildSuccess: () => {
              const result: Record<string, unknown> = {
                status: "applied",
                find: params.find,
                replace: params.replace,
                files_changed: appliedFiles.length,
                total_replacements: appliedCount,
                files: appliedFiles,
              };
              if (acceptedIds && appliedCount < params.totalMatches) {
                result.excluded = params.totalMatches - appliedCount;
              }
              if (followUp) {
                result.follow_up = followUp;
              }

              return {
                content: [
                  {
                    type: "text" as const,
                    text: JSON.stringify(result, null, 2),
                  },
                ],
              };
            },
          });
        };

        return params.saveWithoutFormatting
          ? await withFileLocks(
              params.files.map((file) => file.absolutePath),
              buildAndApply,
            )
          : await buildAndApply();
      } finally {
        previewPanel?.close();
      }
    },
  };
}

export function createVscodeRenameSymbolProvider(
  approvalManager: ApprovalManager,
): RenameSymbolProvider {
  return {
    async rename(params: RenameSymbolParams) {
      const { absolutePath, inWorkspace } = resolveAndValidatePath(params.path);
      const relPath = getRelativePath(absolutePath);
      if (
        !params.sourceReadAuthorized &&
        !inWorkspace &&
        !approvalManager.isPathTrusted(params.sessionId, absolutePath)
      ) {
        const { approved, reason } = await approveOutsideWorkspaceAccess(
          absolutePath,
          approvalManager,
          params.approvalPanel as ApprovalPanelProvider,
          params.sessionId,
        );
        if (!approved) {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  status: "rejected",
                  path: params.path,
                  reason,
                }),
              },
            ],
          };
        }
      }

      const uri = vscode.Uri.file(absolutePath);
      const document = await vscode.workspace.openTextDocument(uri);
      const position = new vscode.Position(
        Math.max(0, params.line - 1),
        Math.max(0, params.column - 1),
      );

      const wordRange = document.getWordRangeAtPosition(position);
      let oldName: string;
      if (wordRange) {
        oldName = document.getText(wordRange);
      } else {
        const lineText = document.lineAt(position.line).text;
        const before =
          lineText.slice(0, position.character).match(/\w+$/)?.[0] ?? "";
        const after =
          lineText.slice(position.character).match(/^\w+/)?.[0] ?? "";
        oldName = before + after || `symbol at ${params.line}:${params.column}`;
      }

      let edit: vscode.WorkspaceEdit | undefined;
      try {
        edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit>(
          "vscode.executeDocumentRenameProvider",
          uri,
          position,
          params.newName,
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        return renameFailureResult({
          error: `Rename request was rejected by the ${document.languageId || "active"} language service`,
          reason,
          path: relPath,
          line: params.line,
          column: params.column,
          oldName,
          newName: params.newName,
          languageId: document.languageId,
        });
      }

      if (!edit) {
        return renameFailureResult({
          error: `The ${document.languageId || "active"} language service returned no rename edits`,
          reason:
            "The selected element may not support language-aware rename at this position.",
          path: relPath,
          line: params.line,
          column: params.column,
          oldName,
          newName: params.newName,
          languageId: document.languageId,
        });
      }

      const entries = edit.entries();
      if (entries.length === 0) {
        return renameFailureResult({
          error: "Rename produced no changes",
          reason:
            oldName === params.newName
              ? "The requested name is the same as the current symbol name."
              : "The language service accepted the request but returned an empty workspace edit.",
          path: relPath,
          line: params.line,
          column: params.column,
          oldName,
          newName: params.newName,
          languageId: document.languageId,
        });
      }

      const filesPreview: Array<{ path: string; changes: number }> = [];
      let totalChanges = 0;
      for (const [entryUri, edits] of entries) {
        const count = edits.length;
        totalChanges += count;
        filesPreview.push({
          path: getRelativePath(entryUri.fsPath),
          changes: count,
        });
      }

      const targets = classifyWriteTargets(
        entries.map(([entryUri]) => entryUri.fsPath),
      );
      const canAutoApprove =
        !!targets &&
        areWriteTargetsAutoApproved(targets, approvalManager, params.sessionId);
      let renameFollowUp: string | undefined;

      if (!canAutoApprove) {
        if (params.onApprovalRequest) {
          const filesDetail = filesPreview
            .map(
              (file) =>
                `${file.path} (${file.changes} change${file.changes !== 1 ? "s" : ""})`,
            )
            .join("\n");
          const result = await params.onApprovalRequest(
            {
              kind: "rename",
              title: `Rename \`${oldName}\` → \`${params.newName}\`?`,
              detail: `${totalChanges} change${totalChanges !== 1 ? "s" : ""} across ${filesPreview.length} file${filesPreview.length !== 1 ? "s" : ""}:\n${filesDetail}`,
              targetPath: filesPreview[0]?.path,
              choices: [
                { label: "Accept", value: "accept", isPrimary: true },
                { label: "Reject", value: "reject", isDanger: true },
              ],
            },
            params.sessionId,
          );
          const decision =
            typeof result === "string" ? result : result.decision;
          renameFollowUp =
            typeof result === "string" ? undefined : result.followUp;
          const rejectionReason =
            typeof result === "string" ? undefined : result.rejectionReason;
          if (decision === "reject") {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    status: "rejected_by_user",
                    old_name: oldName,
                    new_name: params.newName,
                    ...(rejectionReason ? { reason: rejectionReason } : {}),
                    ...(renameFollowUp ? { follow_up: renameFollowUp } : {}),
                  }),
                },
              ],
            };
          }
          saveInlineWriteTrustRules({
            response: result,
            approvalManager,
            sessionId: params.sessionId,
            absolutePath: entries[0]![0].fsPath,
            relPath,
            inWorkspace: targets?.[0]?.inWorkspace ?? inWorkspace,
          });
        } else {
          const approvalPanel = params.approvalPanel as ApprovalPanelProvider;
          const { promise } = approvalPanel.enqueueRenameApproval(
            oldName,
            params.newName,
            filesPreview,
            totalChanges,
            { sessionId: params.sessionId, targetPath: filesPreview[0]?.path },
          );

          const response = await promise;
          renameFollowUp = response.followUp;

          if (response.decision === "reject") {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    status: "rejected_by_user",
                    old_name: oldName,
                    new_name: params.newName,
                    reason: response.rejectionReason,
                  }),
                },
              ],
            };
          }

          saveWriteTrustRules({
            panelResponse: response,
            approvalManager,
            sessionId: params.sessionId,
            absolutePath: entries[0]![0].fsPath,
            relPath,
            inWorkspace: targets?.[0]?.inWorkspace ?? inWorkspace,
          });
        }
      }

      return await applyWorkspaceEditAndSave({
        edit,
        affectedPaths: entries.map(([entryUri]) => entryUri.fsPath),
        applyFailure: {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: "Failed to apply rename edit",
                path: relPath,
              }),
            },
          ],
        },
        saveFailure: {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({
                error: "Failed to save rename edit",
                path: relPath,
              }),
            },
          ],
        },
        buildSuccess: () => {
          const result: Record<string, unknown> = {
            status: "accepted",
            old_name: oldName,
            new_name: params.newName,
            files_modified: filesPreview,
            total_changes: totalChanges,
          };
          if (renameFollowUp) {
            result.follow_up = renameFollowUp;
          }

          return {
            content: [{ type: "text" as const, text: JSON.stringify(result) }],
          };
        },
      });
    },
  };
}

export function createVscodeWriteApprovalPolicyProvider(
  approvalManager: ApprovalManager,
  getApprovalMode?: (
    sessionId: string,
  ) => import("@agentlink/protocol/terminal").TerminalApprovalModeSnapshot,
): WriteApprovalPolicyProvider {
  const getAuthorization = (query: WriteApprovalQuery) => {
    const masterBypass = getConfiguredMasterBypass();
    const isArchitectPlanFile =
      query.mode === "architect" &&
      query.inWorkspace &&
      query.relativePath.startsWith("plans/");
    const isProtectedMemoryPath = isMemoryProtectedPath(query.absolutePath);

    if (isProtectedMemoryPath) {
      return {
        allowed: false,
        basis: "none" as const,
        reason: "protected_memory_path",
      };
    }
    if (masterBypass) {
      return { allowed: true, basis: "master_bypass" as const };
    }
    if (isArchitectPlanFile) {
      return { allowed: true, basis: "architect_plan" as const };
    }
    const temporaryRoot = !query.inWorkspace
      ? temporaryWriteRoot(query.absolutePath)
      : undefined;
    if (
      temporaryRoot &&
      isApproveForMePolicy(getApprovalMode?.(query.sessionId)) &&
      isTemporaryWriteGuardianEligible(query.absolutePath, temporaryRoot)
    ) {
      return { allowed: true, basis: "approve_for_me_temp" as const };
    }
    const authorization = query.inWorkspace
      ? approvalManager.getAgentWriteAuthorization(
          query.sessionId,
          query.absolutePath,
        )
      : approvalManager.getFileWriteAuthorization(
          query.sessionId,
          query.absolutePath,
        );
    if (authorization.allowed || authorization.reason) return authorization;
    return {
      ...authorization,
      reason: query.inWorkspace
        ? "no_matching_write_authority"
        : "outside_workspace_requires_matching_rule",
    };
  };

  return {
    getAuthorization,
    canAutoApprove(query: WriteApprovalQuery) {
      return getAuthorization(query).allowed;
    },

    recordDecision(params) {
      const scope = decisionToScope(params.decision);
      if (!scope) return;

      saveWriteTrustRules({
        panelResponse: params.writeApprovalResponse as
          | WriteApprovalResponse
          | undefined,
        approvalManager,
        sessionId: params.sessionId,
        scope,
        absolutePath: params.absolutePath,
        relPath: params.relativePath,
        inWorkspace: params.inWorkspace,
      });
    },
  };
}
