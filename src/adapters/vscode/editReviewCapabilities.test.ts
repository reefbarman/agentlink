import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashContent } from "../../indexer/workerLib.js";
import {
  createVscodeEditReviewProvider,
  createVscodeEditorRevealProvider,
  createVscodeMultiFileEditReviewProvider,
  createVscodeRenameSymbolProvider,
  createVscodeWriteApprovalPolicyProvider,
} from "./editReviewCapabilities.js";

import { DiffViewProvider } from "../../integrations/DiffViewProvider.js";
import {
  clearAgentProposalBuffers,
  recordAgentProposalBuffer,
} from "../../integrations/agentProposalBuffers.js";
import {
  autoSaveRecoveryTiming,
  type CommitAndVerifyEditResult,
} from "../../integrations/editDurability.js";
import type { MultiFileEditFile } from "../../core/capabilities/editReview.js";
import { withFileLock } from "../../util/fileLock.js";
import { applyWorkspaceEditAndSaveWithoutFormatting } from "./workspaceEditOrchestration.js";

const openTextDocument = vi.hoisted(() => vi.fn());
const showTextDocument = vi.hoisted(() => vi.fn());
const windowState = vi.hoisted(() => ({
  activeTextEditor: undefined as unknown,
  tabGroups: undefined as unknown,
}));
const getConfiguration = vi.hoisted(() => vi.fn());
const applyEdit = vi.hoisted(() => vi.fn(async () => true));
const settleBaseline = vi.hoisted(() => vi.fn(async (_delay: number) => {}));
const executeCommand = vi.hoisted(() => vi.fn());
const stat = vi.hoisted(() => vi.fn());
const afterDiskRead = vi.hoisted(() => vi.fn());
/** Disk content overrides for fake paths, consulted before the real fs. */
const fakeDiskFiles = vi.hoisted(() => new Map<string, string>());
const resolveAndValidatePath = vi.hoisted(() =>
  vi.fn((inputPath: string) => ({
    absolutePath: inputPath,
    inWorkspace: !inputPath.startsWith("/outside/"),
  })),
);
const canonicalizePath = vi.hoisted(() =>
  vi.fn((absolutePath: string) => path.resolve(absolutePath)),
);
const acceptedMatchIds = vi.hoisted(() => new Set<string>(["0:0"]));
const textDocuments = vi.hoisted(
  () =>
    [] as Array<{
      uri: { fsPath: string };
      isDirty?: boolean;
      save?: ReturnType<typeof vi.fn>;
    }>,
);
const workspaceEditInstances = vi.hoisted(
  () =>
    [] as Array<{
      replace: ReturnType<typeof vi.fn>;
      entries: () => Array<
        readonly [
          { fsPath: string },
          Array<{ range: unknown; newText: string }>,
        ]
      >;
    }>,
);

vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  const readFile = (async (target: unknown, ...rest: unknown[]) => {
    const fake =
      typeof target === "string" ? fakeDiskFiles.get(target) : undefined;
    if (fake !== undefined) return fake;
    const content = await (
      actual.readFile as (...args: unknown[]) => Promise<unknown>
    )(target, ...rest);
    afterDiskRead(target, content);
    return content;
  }) as typeof actual.readFile;
  return {
    ...actual,
    default: { ...actual, stat, readFile },
    stat,
    readFile,
  };
});

vi.mock("vscode", () => {
  class Position {
    constructor(
      public line: number,
      public character: number,
    ) {}
  }

  class Range {
    constructor(
      public start: Position,
      public end: Position,
    ) {}
  }

  class Selection extends Range {}

  class TabInputText {
    constructor(public uri: { fsPath: string; scheme?: string }) {}
  }

  class WorkspaceEdit {
    private readonly edits = new Map<
      string,
      Array<{ range: unknown; newText: string }>
    >();
    replace = vi.fn(
      (uri: { fsPath: string }, range: unknown, newText: string) => {
        const edits = this.edits.get(uri.fsPath) ?? [];
        edits.push({ range, newText });
        this.edits.set(uri.fsPath, edits);
      },
    );
    entries = () =>
      [...this.edits.entries()].map(
        ([fsPath, edits]) => [{ fsPath }, edits] as const,
      );

    constructor() {
      workspaceEditInstances.push(this);
    }
  }

  return {
    Position,
    Range,
    Selection,
    WorkspaceEdit,
    TabInputText,
    TextEditorRevealType: { InCenterIfOutsideViewport: "center" },
    ViewColumn: { One: 1 },
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    workspace: {
      openTextDocument,
      getConfiguration,
      applyEdit,
      textDocuments,
      decode: async (bytes: Buffer, { encoding }: { encoding: string }) => {
        expect(encoding).toBe("windows1252");
        return bytes.toString("latin1");
      },
    },
    window: {
      showTextDocument,
      get activeTextEditor() {
        return windowState.activeTextEditor;
      },
      get tabGroups() {
        return windowState.tabGroups;
      },
    },
    commands: { executeCommand },
  };
});

vi.mock("../../integrations/DiffViewProvider.js", () => ({
  DiffViewProvider: vi.fn(),
  createFormatOnSaveReport: vi.fn(() => undefined),
  diagnoseEditApplyFailure: vi.fn(async () => ({
    apply_failure: {
      document_dirty: false,
      document_state: "matches_baseline",
      disk_state: "changed",
      concurrent_change: true,
      retryable: true,
    },
    next_steps: [
      "The file changed on disk after the proposal baseline was captured; re-read it before retrying.",
    ],
  })),
  diagnoseEditSaveFailure: vi.fn(
    async (params: { documentDirty: boolean; reviewState: string }) => ({
      save_failure: {
        document_dirty: params.documentDirty,
        disk_state: "unchanged",
        concurrent_change: false,
        review_state: params.reviewState,
        dirty_document_state: "unavailable",
        vscode_error_detail: "unavailable",
        retryable: true,
        retry_target: "editor_save",
      },
      next_steps: [
        "The dirty editor is preserved. Inspect the file/editor state before retrying.",
        "The file still matches the pre-edit disk baseline; VS Code returned false without exposing an underlying save exception.",
      ],
    }),
  ),
  snapshotDiagnostics: vi.fn(() => ({
    settleBaseline,
    beginPostChangeObservation: vi.fn(),
    recordPostChangeDocumentVersion: vi.fn(),
    collectNewErrors: vi.fn(async () => undefined),
    dispose: vi.fn(),
  })),
}));

vi.mock("../../util/paths.js", () => ({
  canonicalizePath,
  getRelativePath: vi.fn((absolutePath: string) =>
    absolutePath.replace("/workspace/", ""),
  ),
  resolveAndValidatePath,
}));

vi.mock("./workspaceEditOrchestration.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./workspaceEditOrchestration.js")>();
  return {
    ...actual,
    applyWorkspaceEditAndSaveWithoutFormatting: vi.fn(
      actual.applyWorkspaceEditAndSaveWithoutFormatting,
    ),
  };
});

vi.mock("../../findReplace/FindReplacePreviewPanel.js", () => ({
  FindReplacePreviewPanel: vi.fn(function FindReplacePreviewPanel() {
    return {
      show: vi.fn(),
      getAcceptedMatchIds: vi.fn(() => new Set(acceptedMatchIds)),
      close: vi.fn(),
    };
  }),
}));

describe("createVscodeEditorRevealProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    stat.mockResolvedValue({ isDirectory: () => false });
    openTextDocument.mockResolvedValue({
      uri: { fsPath: "/workspace/src/file.ts" },
    });
    showTextDocument.mockResolvedValue({
      selection: undefined,
      revealRange: vi.fn(),
    });
  });

  it("opens a file and returns the legacy open_file response shape", async () => {
    const provider = createVscodeEditorRevealProvider();

    const result = await provider.reveal({
      absolutePath: "/workspace/src/file.ts",
    });

    expect(openTextDocument).toHaveBeenCalledWith("/workspace/src/file.ts");
    expect(showTextDocument).toHaveBeenCalledWith(
      { uri: { fsPath: "/workspace/src/file.ts" } },
      { preview: false, viewColumn: 1 },
    );
    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toEqual({
      status: "opened",
      path: "src/file.ts",
    });
  });

  it("reveals directories in Explorer instead of opening an editor", async () => {
    stat.mockResolvedValue({ isDirectory: () => true });
    const provider = createVscodeEditorRevealProvider();

    const result = await provider.reveal({
      absolutePath: "/workspace/src/agent",
    });

    expect(openTextDocument).not.toHaveBeenCalled();
    expect(showTextDocument).not.toHaveBeenCalled();
    expect(executeCommand).toHaveBeenCalledWith("revealInExplorer", {
      fsPath: "/workspace/src/agent",
    });
    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toEqual({
      status: "revealed",
      path: "src/agent",
    });
  });

  it("sets a range selection when end_line is provided", async () => {
    const editor = { selection: undefined, revealRange: vi.fn() };
    showTextDocument.mockResolvedValue(editor);
    const provider = createVscodeEditorRevealProvider();

    const result = await provider.reveal({
      absolutePath: "/workspace/src/file.ts",
      line: 2,
      column: 3,
      end_line: 4,
      end_column: 5,
    });

    expect(editor.selection).toMatchObject({
      start: { line: 1, character: 2 },
      end: { line: 3, character: 4 },
    });
    expect(editor.revealRange).toHaveBeenCalledWith(
      expect.objectContaining({
        start: expect.objectContaining({ line: 1, character: 2 }),
        end: expect.objectContaining({ line: 3, character: 4 }),
      }),
      "center",
    );
    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toEqual({
      status: "opened",
      path: "src/file.ts",
      line: 2,
      column: 3,
      end_line: 4,
      end_column: 5,
    });
  });
});

describe("createVscodeEditReviewProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    applyEdit.mockResolvedValue(true);
    showTextDocument.mockResolvedValue(undefined);
    windowState.activeTextEditor = undefined;
    windowState.tabGroups = undefined;
    textDocuments.length = 0;
    workspaceEditInstances.length = 0;
    autoSaveRecoveryTiming.lateSaveGraceMs = 0;
    autoSaveRecoveryTiming.documentReloadTimeoutMs = 0;
    autoSaveRecoveryTiming.editorSyncTimeoutMs = 0;
  });

  it.each(["auto", "interactive"] as const)(
    "preserves a concurrent buffer edit during diagnostic preparation (%s)",
    async (mode) => {
      const tempDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
      );
      const filePath = path.join(tempDir, "file.ts");
      fs.writeFileSync(filePath, "old", "utf-8");
      let buffer = "old";
      const doc = {
        version: 1,
        getText: () => buffer,
        uri: { scheme: "file", fsPath: filePath },
        isDirty: false,
        save: vi.fn(async () => true),
      };
      openTextDocument.mockResolvedValue(doc);
      settleBaseline.mockImplementationOnce(async (delay) => {
        expect(delay).toBe(42);
        expect(openTextDocument).toHaveBeenCalled();
        expect(applyEdit).not.toHaveBeenCalled();
        buffer = "user edit";
        doc.version++;
        doc.isDirty = true;
      });
      try {
        const result = await createVscodeEditReviewProvider().reviewAndApply({
          mode,
          absolutePath: filePath,
          relativePath: "file.ts",
          content: "proposal",
          outsideWorkspace: mode === "interactive",
          diagnosticDelay: 42,
          sessionId: "diagnostic-preparation",
          prepareOneShotAuthorization: async () => ({
            authorization: { allowed: true, basis: "guardian" },
            consume: () => true,
          }),
        });
        expect(result).toMatchObject({ reason: "apply_edit_failed" });
        expect(settleBaseline).toHaveBeenCalledOnce();
        expect(applyEdit).not.toHaveBeenCalled();
        expect(doc.save).not.toHaveBeenCalled();
        expect(buffer).toBe("user edit");
        expect(fs.readFileSync(filePath, "utf-8")).toBe("old");
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  it("continues when the buffer reloads to the disk baseline during diagnostic preparation", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "old", "utf-8");
    // VS Code's copy still lags a previous back-to-back write, then reloads.
    let buffer = "previous";
    const doc = {
      version: 1,
      getText: () => buffer,
      positionAt: (offset: number) => ({ line: 0, character: offset }),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);
    settleBaseline.mockImplementationOnce(async () => {
      buffer = "old";
      doc.version++;
    });
    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposal",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "diagnostic-preparation-reload",
      });
      expect(result).not.toMatchObject({
        error: "Edit document changed while preparing diagnostics",
      });
      expect(settleBaseline).toHaveBeenCalledOnce();
      expect(applyEdit).toHaveBeenCalled();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("returns actionable recovery diagnostics when auto-save returns false", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "old", "utf-8");
    let dirty = false;
    const doc = {
      getText: vi.fn(() => (dirty ? "new" : "old")),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => false),
    };
    applyEdit.mockImplementationOnce(async () => {
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "new",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      expect(result).toMatchObject({
        error: "File save failed",
        path: "file.ts",
        reason: "save_failed",
        save_failure: {
          document_dirty: true,
          disk_state: "unchanged",
          concurrent_change: false,
          review_state: "dirty_document_preserved",
          vscode_error_detail: "unavailable",
          save_outcome: "returned_false",
          retryable: true,
        },
        next_steps: [
          expect.stringContaining("Inspect and reconcile it in VS Code"),
          expect.stringContaining("pre-edit disk baseline"),
        ],
      });
      expect(settleBaseline).toHaveBeenCalledWith(0, {
        reuseSettledOpenDocument: true,
      });
      expect(settleBaseline.mock.invocationCallOrder[0]).toBeLessThan(
        applyEdit.mock.invocationCallOrder[0]!,
      );
      // One automatic retry; the revert could not activate an editor here.
      expect(doc.save).toHaveBeenCalledTimes(2);
      expect(result).not.toHaveProperty("auto_recovery");
      expect(fs.readFileSync(filePath, "utf-8")).toBe("old");
      expect(doc.isDirty).toBe(true);
      expect(doc.getText()).toBe("new");
      expect(result).not.toHaveProperty("format_on_save");
      expect(result).not.toHaveProperty("format_on_save_reverted_proposal");
      expect(result).not.toHaveProperty("format_on_save_edits");
      expect(result.save_failure).not.toHaveProperty("vscode_error_message");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("reports observed disk drift when VS Code rejects an auto-approved edit", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "old", "utf-8");
    const doc = {
      getText: vi.fn(() => "old"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: false,
      save: vi.fn(async () => true),
    };
    applyEdit.mockResolvedValue(false);
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "new",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      expect(result).toMatchObject({
        error: "File edit failed",
        path: "file.ts",
        reason: "apply_edit_failed",
        apply_failure: {
          disk_state: "changed",
          concurrent_change: true,
        },
        next_steps: [expect.stringContaining("re-read")],
      });
      expect(doc.save).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("writes an auto-approved edit to disk directly when a clean editor document stays out of date", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    const doc = {
      version: 3,
      encoding: "utf8",
      getText: vi.fn(() => "stale clean editor content"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      // Saving the out-of-date copy would make VS Code show a "file is
      // newer" Compare/Overwrite dialog, so it is never edited or saved.
      expect(result).toMatchObject({
        status: "accepted",
        path: "file.ts",
        finalContent: "proposed content",
        commit_path: "direct_write_stale_editor",
        warnings: [
          expect.stringContaining("VS Code had not reloaded"),
          expect.stringContaining("without format-on-save"),
        ],
      });
      expect(applyEdit).not.toHaveBeenCalled();
      expect(doc.save).not.toHaveBeenCalled();
      expect(showTextDocument).not.toHaveBeenCalled();
      expect(executeCommand).not.toHaveBeenCalled();
      expect(fs.readFileSync(filePath, "utf-8")).toBe("proposed content");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("saves through VS Code once an out-of-date clean editor document catches up with disk", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    let documentContent = "stale clean editor content";
    let dirty = false;
    const doc = {
      version: 1,
      encoding: "utf8",
      getText: vi.fn(() => documentContent),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => {
        fs.writeFileSync(filePath, documentContent, "utf-8");
        dirty = false;
        return true;
      }),
    };
    const changeListeners: Array<(event: { document: unknown }) => void> = [];
    const vscodeWorkspace = (await import("vscode")).workspace as unknown as {
      onDidChangeTextDocument?: unknown;
    };
    vscodeWorkspace.onDidChangeTextDocument = (
      listener: (event: { document: unknown }) => void,
    ) => {
      changeListeners.push(listener);
      // VS Code's file watcher reports the newer disk version shortly after.
      setTimeout(() => {
        documentContent = "disk baseline";
        doc.version++;
        for (const notify of changeListeners) notify({ document: doc });
      }, 0);
      return { dispose: vi.fn() };
    };
    autoSaveRecoveryTiming.editorSyncTimeoutMs = 1_000;
    applyEdit.mockImplementationOnce(async () => {
      documentContent = "proposed content";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      expect(result).toMatchObject({
        status: "accepted",
        finalContent: "proposed content",
        commit_path: "editor_save",
      });
      const step = expect.any(Number);
      expect(result.timing).toEqual({
        lockWaitMs: step,
        prepareMs: step,
        baselineDiagnosticsMs: step,
        editorSyncMs: step,
        commitMs: step,
        newDiagnosticsMs: step,
        totalMs: step,
      });
      const { totalMs, ...steps } = result.timing!;
      expect(
        Object.values(steps).reduce((sum, ms) => sum + ms, 0),
      ).toBeLessThanOrEqual(totalMs);
      expect(result).not.toHaveProperty("warnings");
      expect(applyEdit).toHaveBeenCalledOnce();
      expect(doc.save).toHaveBeenCalledOnce();
      expect(fs.readFileSync(filePath, "utf-8")).toBe("proposed content");
    } finally {
      delete vscodeWorkspace.onDidChangeTextDocument;
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("persists proposed content when a clean stale editor already contains it", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    const doc = {
      getText: vi.fn(() => "proposed content"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      expect(result).toMatchObject({
        status: "accepted",
        path: "file.ts",
        finalContent: "proposed content",
      });
      expect(applyEdit).not.toHaveBeenCalled();
      expect(doc.save).not.toHaveBeenCalled();
      expect(fs.readFileSync(filePath, "utf-8")).toBe("proposed content");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("preserves a dirty editor buffer instead of overwriting it during an auto-approved write", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    const doc = {
      getText: vi.fn(() => "unsaved editor content"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: true,
      save: vi.fn(async () => true),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      expect(result).toEqual({
        error: "File has unsaved editor changes",
        path: "file.ts",
        reason: "dirty_document_conflict",
        document_dirty: true,
        document_state: "differs_from_baseline",
        pending_buffer_matches_proposal: false,
        next_steps: [
          "The unsaved editor buffer differs from the proposed content. Use get_editor_state to compare it with disk. Save the existing buffer with save_editor only if it is correct; otherwise reconcile it in VS Code.",
        ],
      });
      expect(applyEdit).not.toHaveBeenCalled();
      expect(doc.save).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("recovers when an interrupted proposal is already in the dirty buffer", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    let dirty = true;
    const doc = {
      getText: vi.fn(() => "proposed content"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => {
        fs.writeFileSync(filePath, "proposed content", "utf-8");
        dirty = false;
        return true;
      }),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
      });

      expect(result).toMatchObject({
        status: "accepted",
        path: "file.ts",
        recovered_dirty_buffer: "buffer_matched_proposal",
        finalContent: "proposed content",
      });
      expect(applyEdit).not.toHaveBeenCalled();
      expect(doc.save).toHaveBeenCalledOnce();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("recovers when the dirty buffer byte-matches disk", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    let documentContent = "disk baseline";
    let dirty = true;
    const doc = {
      getText: vi.fn(() => documentContent),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => {
        fs.writeFileSync(filePath, documentContent, "utf-8");
        dirty = false;
        return true;
      }),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);
    applyEdit.mockImplementationOnce(async () => {
      documentContent = "proposed content";
      dirty = true;
      return true;
    });

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
      });

      expect(result).toMatchObject({
        status: "accepted",
        path: "file.ts",
        recovered_dirty_buffer: "buffer_matched_disk",
        finalContent: "proposed content",
      });
      expect(applyEdit).toHaveBeenCalledOnce();
      expect(doc.save).toHaveBeenCalledOnce();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: "replaces an orphaned failed agent proposal over unchanged disk",
      buffer: "<<<<<<< malformed agent proposal",
      disk: "disk baseline",
      expectRecovered: true,
    },
    {
      name: "keeps a conflict once the user edited the orphaned proposal",
      buffer: "<<<<<<< malformed agent proposal + user typing",
      disk: "disk baseline",
      expectRecovered: false,
    },
    {
      name: "keeps a conflict once disk changed under the orphaned proposal",
      buffer: "<<<<<<< malformed agent proposal",
      disk: "disk changed elsewhere",
      expectRecovered: false,
    },
  ])("$name", async ({ buffer, disk, expectRecovered }) => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, disk, "utf-8");
    // An earlier edit wrote this proposal into the buffer, then failed.
    recordAgentProposalBuffer(
      filePath,
      "<<<<<<< malformed agent proposal",
      "disk baseline",
    );
    let documentContent = buffer;
    let dirty = true;
    const doc = {
      getText: vi.fn(() => documentContent),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => {
        fs.writeFileSync(filePath, documentContent, "utf-8");
        dirty = false;
        return true;
      }),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);
    if (expectRecovered) {
      applyEdit.mockImplementationOnce(async () => {
        documentContent = "corrected content";
        return true;
      });
    }

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "corrected content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
      });

      if (expectRecovered) {
        expect(result).toMatchObject({
          status: "accepted",
          recovered_dirty_buffer: "buffer_replaced_failed_proposal",
          finalContent: "corrected content",
        });
        expect(applyEdit).toHaveBeenCalledOnce();
      } else {
        expect(result).toMatchObject({ reason: "dirty_document_conflict" });
        expect(applyEdit).not.toHaveBeenCalled();
        expect(doc.save).not.toHaveBeenCalled();
        expect(fs.readFileSync(filePath, "utf-8")).toBe(disk);
      }
    } finally {
      clearAgentProposalBuffers();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("does not recover a normalized-only dirty buffer match", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "baseline\r\n", "utf-8");
    const doc = {
      getText: vi.fn(() => "baseline\n"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: true,
      save: vi.fn(async () => true),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
      });

      expect(result).toMatchObject({
        reason: "dirty_document_conflict",
        document_state: "matches_baseline",
      });
      expect(result).not.toHaveProperty("recovered_dirty_buffer");
      expect(applyEdit).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("stops interactive review before saving pre-existing editor changes", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "disk baseline", "utf-8");
    const doc = {
      getText: vi.fn(() => "unsaved editor content"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: true,
      save: vi.fn(async () => false),
    };
    openTextDocument.mockResolvedValue(doc);

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "interactive",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "proposed content",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        operation: "modified",
      });

      expect(result).toMatchObject({
        error: "File has unsaved editor changes",
        path: "file.ts",
        reason: "dirty_document_conflict",
        document_dirty: true,
        document_state: "differs_from_baseline",
      });
      expect(doc.save).not.toHaveBeenCalled();
      expect(DiffViewProvider).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("consumes an exact one-shot outside-write authorization under the file lock", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "unchanged", "utf-8");
    const doc = {
      getText: vi.fn(() => "unchanged"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);
    const consume = vi.fn(() => true);
    const prepareOneShotAuthorization = vi.fn(async () => ({
      authorization: {
        allowed: true as const,
        basis: "guardian" as const,
        reason: "Reviewed exact proposal",
      },
      consume,
    }));

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "interactive",
        absolutePath: filePath,
        relativePath: filePath,
        content: "unchanged",
        outsideWorkspace: true,
        diagnosticDelay: 0,
        sessionId: "session-1",
        prepareOneShotAuthorization,
        operation: "modified",
      });

      expect(result).toMatchObject({
        status: "accepted",
        path: filePath,
        operation: "modified",
        authorization: { allowed: true, basis: "guardian" },
      });
      expect(prepareOneShotAuthorization).toHaveBeenCalledWith({
        absolutePath: filePath,
        baselineExists: true,
        baselineContent: "unchanged",
        proposedContent: "unchanged",
      });
      expect(consume).toHaveBeenCalledOnce();
      expect(DiffViewProvider).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("runs prepareContent inside the provider before auto-approved writes", async () => {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, "old", "utf-8");
    let documentContent = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => documentContent),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => {
        fs.writeFileSync(filePath, documentContent, "utf-8");
        dirty = false;
        return true;
      }),
    };
    applyEdit.mockImplementationOnce(async () => {
      documentContent = "prepared";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);
    const prepareContent = vi.fn(() => ({
      status: "continue" as const,
      content: "prepared",
    }));

    try {
      const provider = createVscodeEditReviewProvider();
      const result = await provider.reviewAndApply({
        mode: "auto",
        absolutePath: filePath,
        relativePath: "file.ts",
        content: "initial",
        outsideWorkspace: false,
        diagnosticDelay: 0,
        sessionId: "session-1",
        prepareContent,
        operation: "modified",
      });

      expect(result).toMatchObject({
        status: "accepted",
        path: "file.ts",
        operation: "modified",
        finalContent: "prepared",
      });
      expect(prepareContent).toHaveBeenCalledWith("old");
      // Auto-approved edits save the hidden document; no tab is opened.
      expect(showTextDocument).not.toHaveBeenCalled();
      expect(workspaceEditInstances).toHaveLength(1);
      const editInstance = workspaceEditInstances[0];
      expect(editInstance?.replace).toHaveBeenCalledWith(
        doc.uri,
        expect.anything(),
        "prepared",
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function makeAutoTempFile(content: string) {
    const tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-edit-review-")),
    );
    const filePath = path.join(tempDir, "file.ts");
    fs.writeFileSync(filePath, content, "utf-8");
    return {
      filePath,
      cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }),
    };
  }

  function autoParams(filePath: string, extra: Record<string, unknown> = {}) {
    return {
      mode: "auto" as const,
      absolutePath: filePath,
      relativePath: "file.ts",
      content: "new",
      outsideWorkspace: false,
      diagnosticDelay: 0,
      sessionId: "session-1",
      ...extra,
    };
  }

  it("retries a failed auto-approved save once without human recovery", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    let content = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => content),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockImplementationOnce(async () => {
          fs.writeFileSync(filePath, content, "utf-8");
          dirty = false;
          return true;
        }),
    };
    applyEdit.mockImplementationOnce(async () => {
      content = "new";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath),
      );
      expect(result).toMatchObject({
        status: "accepted",
        auto_recovery: "save_retried",
        finalContent: "new",
      });
      expect(result).not.toHaveProperty("save_failure");
      expect(doc.save).toHaveBeenCalledTimes(2);
      expect(showTextDocument).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it("reverts an agent-only buffer to disk when the retried save also fails", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    let content = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => content),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => false),
    };
    applyEdit.mockImplementationOnce(async () => {
      content = "new";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);
    showTextDocument.mockImplementation(async (shown) => {
      const editor = { document: shown };
      windowState.activeTextEditor = editor;
      return editor;
    });
    executeCommand.mockImplementation(async (command: string) => {
      expect(command).toBe("workbench.action.files.revert");
      content = fs.readFileSync(filePath, "utf-8");
      dirty = false;
    });

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath),
      );
      expect(result).toMatchObject({
        status: "error",
        reason: "save_failed",
        auto_recovery: "buffer_reverted_to_disk",
        next_steps: [
          expect.stringContaining("no unsaved changes remain"),
          expect.stringContaining("Retry the same edit once"),
        ],
      });
      expect(result).not.toHaveProperty("save_failure");
      expect(doc.save).toHaveBeenCalledTimes(2);
      expect(executeCommand).toHaveBeenCalledOnce();
      expect(doc.isDirty).toBe(false);
      expect(fs.readFileSync(filePath, "utf-8")).toBe("old");
    } finally {
      cleanup();
    }
  });

  it("skips the retry and reverts when the failed save conflicts with a newer file on disk", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    let content = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => content),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      // Another writer changed the file, so VS Code reports "file is newer".
      save: vi.fn(async () => {
        fs.writeFileSync(filePath, "changed by another writer", "utf-8");
        return false;
      }),
    };
    applyEdit.mockImplementationOnce(async () => {
      content = "new";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);
    showTextDocument.mockImplementation(async (shown) => {
      const editor = { document: shown };
      windowState.activeTextEditor = editor;
      return editor;
    });
    executeCommand.mockImplementation(async (command: string) => {
      expect(command).toBe("workbench.action.files.revert");
      content = fs.readFileSync(filePath, "utf-8");
      dirty = false;
    });

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath),
      );
      expect(result).toMatchObject({
        status: "error",
        auto_recovery: "buffer_reverted_to_disk",
        next_steps: [
          expect.stringContaining("no unsaved changes remain"),
          expect.stringContaining("re-read it"),
        ],
      });
      // A retry would raise VS Code's Compare/Overwrite dialog again.
      expect(doc.save).toHaveBeenCalledOnce();
      expect(executeCommand).toHaveBeenCalledOnce();
      expect(doc.isDirty).toBe(false);
      expect(fs.readFileSync(filePath, "utf-8")).toBe(
        "changed by another writer",
      );
    } finally {
      cleanup();
    }
  });

  it("does not revert a failed auto-approved save while a tab shows the file", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    let content = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => content),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => false),
    };
    applyEdit.mockImplementationOnce(async () => {
      content = "new";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);
    const { TabInputText } = await import("vscode");
    windowState.tabGroups = {
      all: [
        {
          viewColumn: 1,
          tabs: [
            {
              input: new TabInputText(
                doc.uri as unknown as import("vscode").Uri,
              ),
            },
          ],
        },
      ],
    };

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath),
      );
      expect(result).toMatchObject({ reason: "save_failed" });
      expect(result).toHaveProperty("save_failure");
      expect(result).not.toHaveProperty("auto_recovery");
      expect(doc.save).toHaveBeenCalledTimes(2);
      expect(executeCommand).not.toHaveBeenCalled();
      expect(content).toBe("new");
    } finally {
      cleanup();
    }
  });

  it("leaves a buffer the user changed during a failed save for manual recovery", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    let content = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => content),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => {
        content = "new + user typing";
        return false;
      }),
    };
    applyEdit.mockImplementationOnce(async () => {
      content = "new";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath),
      );
      expect(result).toMatchObject({ reason: "save_failed" });
      expect(result).toHaveProperty("save_failure");
      expect(result).not.toHaveProperty("auto_recovery");
      expect(doc.save).toHaveBeenCalledOnce();
      expect(executeCommand).not.toHaveBeenCalled();
      expect(content).toBe("new + user typing");
    } finally {
      cleanup();
    }
  });

  it("writes exact auto-approved saves straight to disk without an editor", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old\r\n");
    // A clean VS Code document mirrors disk once its file watcher reloads it.
    const doc = {
      getText: vi.fn(() => fs.readFileSync(filePath, "utf-8")),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      encoding: "utf8",
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath, {
          content: "exact\n  bytes\n",
          saveWithoutFormatting: true,
        }),
      );
      expect(result).toMatchObject({
        status: "accepted",
        finalContent: "exact\n  bytes\n",
        durability: { status: "durable", outcome: "exact" },
      });
      expect(result).not.toHaveProperty("warnings");
      expect(fs.readFileSync(filePath, "utf-8")).toBe("exact\n  bytes\n");
      expect(applyEdit).not.toHaveBeenCalled();
      expect(doc.save).not.toHaveBeenCalled();
      expect(showTextDocument).not.toHaveBeenCalled();
      expect(executeCommand).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });

  it.each([false, true])(
    "verifies an exact disk write with a clean baseline buffer (transient reload notification: %s)",
    async (notified) => {
      const { filePath, cleanup } = makeAutoTempFile("old");
      let buffer = "old";
      const doc = {
        getText: vi.fn(() => buffer),
        positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
        uri: { scheme: "file", fsPath: filePath },
        encoding: "utf8",
        isDirty: false,
        save: vi.fn(async () => true),
      };
      const vscodeWorkspace = (await import("vscode")).workspace as unknown as {
        onDidChangeTextDocument?: (
          listener: (event: { document: typeof doc }) => void,
        ) => { dispose(): void };
      };
      if (notified) {
        vscodeWorkspace.onDidChangeTextDocument = (listener) => {
          // The wait sees the new text momentarily, but the clean baseline
          // is still what VS Code reports when the direct write is verified.
          buffer = "new";
          listener({ document: doc });
          buffer = "old";
          return { dispose: vi.fn() };
        };
      }
      openTextDocument.mockResolvedValue(doc);

      try {
        const result = await createVscodeEditReviewProvider().reviewAndApply(
          autoParams(filePath, { saveWithoutFormatting: true }),
        );
        expect(result).toMatchObject({
          status: "accepted",
          commit_path: "direct_write",
          finalContent: "new",
          durability: {
            status: "durable",
            outcome: "exact",
            requires_reread: false,
          },
          warnings: [expect.stringContaining("had not reloaded")],
        });
        expect(result.durability?.final_content_hash).toBe(
          result.durability?.approved_content_hash,
        );
        expect(fs.readFileSync(filePath, "utf-8")).toBe("new");
        expect(showTextDocument).not.toHaveBeenCalled();
        expect(executeCommand).not.toHaveBeenCalled();
        expect(doc.save).not.toHaveBeenCalled();
      } finally {
        if (notified) delete vscodeWorkspace.onDidChangeTextDocument;
        cleanup();
      }
    },
  );

  it.each([false, true])(
    "reports editor divergence that appears during post-write verification (dirty: %s)",
    async (dirty) => {
      const { filePath, cleanup } = makeAutoTempFile("old");
      let buffer = "old";
      const doc = {
        getText: () => buffer,
        uri: { scheme: "file", fsPath: filePath },
        encoding: "utf8",
        isDirty: false,
        save: vi.fn(async () => true),
      };
      openTextDocument.mockResolvedValue(doc);
      afterDiskRead.mockImplementation((target, content) => {
        if (target !== filePath || String(content) !== "new") return;
        buffer = "concurrent editor change";
        doc.isDirty = dirty;
      });

      try {
        const result = await createVscodeEditReviewProvider().reviewAndApply(
          autoParams(filePath, { saveWithoutFormatting: true }),
        );
        expect(result).toMatchObject({
          status: "error",
          commit_path: "direct_write",
          reason: "editor_disk_diverged",
          durability: {
            status: "failed",
            outcome: "diverged",
            requires_reread: true,
          },
        });
        expect(result).not.toHaveProperty("warnings");
        expect(buffer).toBe("concurrent editor change");
        expect(doc.save).not.toHaveBeenCalled();
        expect(fs.readFileSync(filePath, "utf-8")).toBe("new");
      } finally {
        afterDiskRead.mockReset();
        cleanup();
      }
    },
  );

  it("does not overwrite a file another process changed before the exact write", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    const doc = {
      getText: vi.fn(() => "old"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      encoding: "utf8",
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);
    settleBaseline.mockImplementationOnce(async () => {
      fs.writeFileSync(filePath, "external change", "utf-8");
    });

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath, { saveWithoutFormatting: true }),
      );
      expect(result).toMatchObject({
        reason: "apply_edit_failed",
        next_steps: [expect.stringContaining("was not overwritten")],
      });
      expect(fs.readFileSync(filePath, "utf-8")).toBe("external change");
    } finally {
      cleanup();
    }
  });

  it("reports divergence when the buffer turns dirty during the reload wait", async () => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    const written = () => fs.readFileSync(filePath, "utf-8") !== "old";
    const doc = {
      getText: vi.fn(() => (written() ? "user typing" : "old")),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      encoding: "utf8",
      get isDirty() {
        return written();
      },
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath, { saveWithoutFormatting: true }),
      );
      expect(result).toMatchObject({
        status: "error",
        reason: "editor_disk_diverged",
      });
      expect(result).not.toHaveProperty("warnings");
    } finally {
      cleanup();
    }
  });

  const exactCases = [
    { saveWithoutFormatting: true },
    { outsideWorkspace: true },
  ];
  it.each(exactCases)("saves non-UTF-8 exactly: %o", async (options) => {
    const { filePath, cleanup } = makeAutoTempFile("old");
    let content = "old";
    let dirty = false;
    const doc = {
      getText: vi.fn(() => content),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      uri: { scheme: "file", fsPath: filePath },
      encoding: "windows1252",
      get isDirty() {
        return dirty;
      },
      save: vi.fn(async () => true),
    };
    applyEdit.mockImplementationOnce(async () => {
      content = "café";
      dirty = true;
      return true;
    });
    openTextDocument.mockResolvedValue(doc);
    showTextDocument.mockImplementation(async (shown) => {
      const editor = { document: shown };
      windowState.activeTextEditor = editor;
      return editor;
    });
    executeCommand.mockImplementation(async (command: string) => {
      expect(command).toBe("workbench.action.files.saveWithoutFormatting");
      fs.writeFileSync(filePath, content, "latin1");
      dirty = false;
    });

    try {
      const result = await createVscodeEditReviewProvider().reviewAndApply(
        autoParams(filePath, { ...options, content: "café" }),
      );
      expect(result).toMatchObject({
        status: "accepted",
        finalContent: "café",
      });
      expect(applyEdit).toHaveBeenCalledOnce();
      expect(executeCommand).toHaveBeenCalledWith(
        "workbench.action.files.saveWithoutFormatting",
      );
    } finally {
      cleanup();
    }
  });
});

describe("createVscodeMultiFileEditReviewProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    applyEdit.mockResolvedValue(true);
    workspaceEditInstances.length = 0;
    textDocuments.length = 0;
    // Fake paths are not on disk unless a test says otherwise.
    fakeDiskFiles.clear();
    autoSaveRecoveryTiming.editorSyncTimeoutMs = 0;
    acceptedMatchIds.clear();
    acceptedMatchIds.add("0:0");
  });

  it("auto-applies multi-file replacements through WorkspaceEdit and saves dirty documents", async () => {
    const filePath = "/workspace/src/example.ts";
    const doc = {
      uri: { scheme: "file", fsPath: filePath },
      getText: vi.fn(() => "xoldy"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      isDirty: true,
      save: vi.fn(async () => true),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);
    fakeDiskFiles.set(filePath, "xoldy");
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? true : fallback,
      ),
    });
    const provider = createVscodeMultiFileEditReviewProvider(
      { isAgentWriteApproved: vi.fn(() => false) } as never,
      {} as never,
    );

    const result = await provider.reviewAndApply({
      find: "old",
      replace: "new",
      isRegex: false,
      sessionId: "session-1",
      totalMatches: 1,
      files: [
        {
          absolutePath: filePath,
          relativePath: "src/example.ts",
          replacements: [
            { startOffset: 1, endOffset: 4, newText: "new", matchId: "0:0" },
          ],
          matches: [
            {
              id: "0:0",
              line: 1,
              columnStart: 1,
              columnEnd: 4,
              matchText: "old",
              replaceText: "new",
              contextBefore: [],
              matchLine: { lineNumber: 1, text: "xoldy" },
              contextAfter: [],
            },
          ],
        },
      ],
    });

    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toMatchObject({
      status: "applied",
      find: "old",
      replace: "new",
      files_changed: 1,
      total_replacements: 1,
      files: [{ path: "src/example.ts", changes: 1 }],
    });
    expect(workspaceEditInstances).toHaveLength(1);
    expect(workspaceEditInstances[0]?.replace).toHaveBeenCalledWith(
      { fsPath: filePath },
      expect.anything(),
      "new",
    );
    expect(applyEdit).toHaveBeenCalledWith(workspaceEditInstances[0]);
    expect(doc.save).toHaveBeenCalled();
    expect(applyWorkspaceEditAndSaveWithoutFormatting).not.toHaveBeenCalled();
    expect(JSON.parse(text)).not.toHaveProperty("save_without_formatting");
  });

  it("consumes an exact atomic Guardian proposal for an outside replacement", async () => {
    const filePath = "/outside/project/example.ts";
    const text = "xoldy";
    const doc = {
      uri: { scheme: "file", fsPath: filePath },
      getText: vi.fn(() => text),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      offsetAt: vi.fn((position: { character: number }) => position.character),
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);
    const consume = vi.fn(() => true);
    const prepareOneShotAuthorization = vi.fn(async () => ({
      authorization: {
        allowed: true as const,
        basis: "guardian" as const,
        reason: "Reviewed complete affected set",
      },
      consume,
    }));
    const onApprovalRequest = vi.fn(async () => "accept");
    const approvalManager = {
      isAgentWriteApproved: vi.fn(() => true),
      isFileWriteApproved: vi.fn(() => false),
    };
    const provider = createVscodeMultiFileEditReviewProvider(
      approvalManager as never,
      {} as never,
    );

    const result = await provider.reviewAndApply({
      find: "old",
      replace: "new",
      isRegex: false,
      sessionId: "session-1",
      totalMatches: 1,
      onApprovalRequest,
      prepareOneShotAuthorization,
      files: [
        {
          absolutePath: filePath,
          relativePath: filePath,
          replacements: [
            { startOffset: 1, endOffset: 4, newText: "new", matchId: "0:0" },
          ],
          matches: [
            {
              id: "0:0",
              line: 1,
              columnStart: 1,
              columnEnd: 4,
              matchText: "old",
              replaceText: "new",
              contextBefore: [],
              matchLine: { lineNumber: 1, text },
              contextAfter: [],
            },
          ],
        },
      ],
    });

    expect(approvalManager.isAgentWriteApproved).not.toHaveBeenCalled();
    expect(approvalManager.isFileWriteApproved).toHaveBeenCalledWith(
      "session-1",
      filePath,
    );
    expect(prepareOneShotAuthorization).toHaveBeenCalledWith([
      {
        absolutePath: filePath,
        baselineExists: true,
        baselineContent: text,
        proposedContent: "xnewy",
      },
    ]);
    expect(consume).toHaveBeenCalledWith([
      {
        absolutePath: filePath,
        baselineExists: true,
        baselineContent: text,
        proposedContent: "xnewy",
      },
    ]);
    expect(onApprovalRequest).not.toHaveBeenCalled();
    expect(
      JSON.parse((result.content[0] as { text: string }).text),
    ).toMatchObject({
      status: "applied",
      authorization: { allowed: true, basis: "guardian" },
    });
  });

  it.each([false, true])("reviews stale edits (regex: %s)", async (isRegex) => {
    const filePath = "/outside/project/example.ts";
    const doc = {
      uri: { scheme: "file", fsPath: filePath },
      getText: vi.fn(() => (isRegex ? "zoldy" : "xother")),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      offsetAt: vi.fn((position: { character: number }) => position.character),
      isDirty: false,
      save: vi.fn(async () => true),
    };
    openTextDocument.mockResolvedValue(doc);
    const prepareOneShotAuthorization = vi.fn();
    const onApprovalRequest = vi.fn(async () => "accept");
    const provider = createVscodeMultiFileEditReviewProvider(
      {
        isAgentWriteApproved: vi.fn(() => true),
        isFileWriteApproved: vi.fn(() => false),
      } as never,
      {} as never,
    );

    await provider.reviewAndApply({
      find: isRegex ? "(?<=x)old" : "old",
      replace: "new",
      isRegex,
      sessionId: "session-1",
      totalMatches: 1,
      onApprovalRequest,
      prepareOneShotAuthorization,
      files: [
        {
          regexBaselineHash: isRegex ? hashContent("xoldy") : undefined,
          absolutePath: filePath,
          relativePath: filePath,
          replacements: [
            { startOffset: 1, endOffset: 4, newText: "new", matchId: "0:0" },
          ],
          matches: [
            {
              id: "0:0",
              line: 1,
              columnStart: 1,
              columnEnd: 4,
              matchText: "old",
              replaceText: "new",
              contextBefore: [],
              matchLine: { lineNumber: 1, text: "xoldy" },
              contextAfter: [],
            },
          ],
        },
      ],
    });

    expect(prepareOneShotAuthorization).not.toHaveBeenCalled();
    expect(onApprovalRequest).toHaveBeenCalled();
  });

  it("falls back to human review when an outside replacement document is dirty", async () => {
    const filePath = "/outside/project/example.ts";
    const doc = {
      uri: { scheme: "file", fsPath: filePath },
      getText: vi.fn(() => "xoldy"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      offsetAt: vi.fn((position: { character: number }) => position.character),
      isDirty: true,
      save: vi.fn(async () => true),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);
    const prepareOneShotAuthorization = vi.fn();
    const onApprovalRequest = vi.fn(async () => "accept");
    const provider = createVscodeMultiFileEditReviewProvider(
      {
        isAgentWriteApproved: vi.fn(() => true),
        isFileWriteApproved: vi.fn(() => false),
      } as never,
      {} as never,
    );

    await provider.reviewAndApply({
      find: "old",
      replace: "new",
      isRegex: false,
      sessionId: "session-1",
      totalMatches: 1,
      onApprovalRequest,
      prepareOneShotAuthorization,
      files: [
        {
          absolutePath: filePath,
          relativePath: filePath,
          replacements: [
            { startOffset: 1, endOffset: 4, newText: "new", matchId: "0:0" },
          ],
          matches: [],
        },
      ],
    });

    expect(prepareOneShotAuthorization).not.toHaveBeenCalled();
    expect(onApprovalRequest).toHaveBeenCalled();
  });

  it("applies only accepted interactive preview matches and reports exclusions", async () => {
    const filePath = "/workspace/src/example.ts";
    const doc = {
      uri: { scheme: "file", fsPath: filePath },
      getText: vi.fn(() => "xoldxxxxold"),
      positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
      isDirty: false,
      save: vi.fn(async () => true),
    };
    textDocuments.push(doc);
    openTextDocument.mockResolvedValue(doc);
    const onApprovalRequest = vi.fn(async () => "accept");
    const provider = createVscodeMultiFileEditReviewProvider(
      { isAgentWriteApproved: vi.fn(() => false) } as never,
      {} as never,
    );

    const result = await provider.reviewAndApply({
      find: "old",
      replace: "new",
      isRegex: false,
      sessionId: "session-1",
      totalMatches: 2,
      onApprovalRequest,
      files: [
        {
          absolutePath: filePath,
          relativePath: "src/example.ts",
          replacements: [
            { startOffset: 1, endOffset: 4, newText: "new", matchId: "0:0" },
            { startOffset: 8, endOffset: 11, newText: "new", matchId: "0:1" },
          ],
          matches: [
            {
              id: "0:0",
              line: 1,
              columnStart: 1,
              columnEnd: 4,
              matchText: "old",
              replaceText: "new",
              contextBefore: [],
              matchLine: { lineNumber: 1, text: "old old" },
              contextAfter: [],
            },
            {
              id: "0:1",
              line: 1,
              columnStart: 8,
              columnEnd: 11,
              matchText: "old",
              replaceText: "new",
              contextBefore: [],
              matchLine: { lineNumber: 1, text: "old old" },
              contextAfter: [],
            },
          ],
        },
      ],
    });

    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toMatchObject({
      status: "applied",
      total_replacements: 1,
      excluded: 1,
    });
    expect(onApprovalRequest).toHaveBeenCalled();
    expect(workspaceEditInstances[0]?.replace).toHaveBeenCalledTimes(1);
    expect(workspaceEditInstances[0]?.replace).toHaveBeenCalledWith(
      { fsPath: filePath },
      expect.anything(),
      "new",
    );
  });

  describe("save_without_formatting", () => {
    const exactSave = vi.mocked(applyWorkspaceEditAndSaveWithoutFormatting);

    beforeEach(() => {
      // Fake paths are not on disk, so these cases exercise the editor save
      // path; the direct disk path is covered with a real file below.
      fakeDiskFiles.clear();
      autoSaveRecoveryTiming.documentReloadTimeoutMs = 0;
    });

    it("rejects a regex replacement when only its word boundary changed", async () => {
      const tempDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-find-replace-")),
      );
      try {
        const filePath = path.join(tempDir, "example.ts");
        const file = {
          ...replacementFile(filePath, "example.ts", [["0:0", 2]]),
          regexBaselineHash: hashContent("a old"),
        };
        fs.writeFileSync(filePath, "axold");
        const doc = { ...textDocument(filePath, "axold"), encoding: "utf8" };
        openTextDocument.mockResolvedValue(doc);
        enableMasterBypass();
        const provider = createVscodeMultiFileEditReviewProvider(
          { isAgentWriteApproved: vi.fn(() => false) } as never,
          {} as never,
        );
        const result = await provider.reviewAndApply({
          find: "\\bold\\b",
          replace: "new",
          isRegex: true,
          sessionId: "session-1",
          totalMatches: 1,
          saveWithoutFormatting: true,
          files: [file],
        });

        expect(fs.readFileSync(filePath, "utf-8")).toBe("axold");
        expect(payload(result)).toMatchObject({
          status: "stale_proposal",
          no_changes_applied: true,
        });
        expect(applyEdit).not.toHaveBeenCalled();
        expect(doc.save).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it.each([false, true])("writes directly (regex: %s)", async (isRegex) => {
      const tempDir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-find-replace-")),
      );
      const filePath = path.join(tempDir, "example.ts");
      fs.writeFileSync(filePath, "xoldy", "utf-8");
      const doc = { ...textDocument(filePath, "xoldy"), encoding: "utf8" };
      openTextDocument.mockResolvedValue(doc);
      enableMasterBypass();
      const provider = createVscodeMultiFileEditReviewProvider(
        { isAgentWriteApproved: vi.fn(() => false) } as never,
        {} as never,
      );

      try {
        const file = replacementFile(filePath, "example.ts", [["0:0", 1]]);
        if (isRegex) file.regexBaselineHash = hashContent("xoldy");
        const result = await provider.reviewAndApply({
          find: "old",
          replace: "new",
          isRegex,
          sessionId: "session-1",
          totalMatches: 1,
          saveWithoutFormatting: true,
          files: [file],
        });

        expect(result.isError).toBeUndefined();
        expect(payload(result)).toMatchObject({
          status: "applied",
          files_changed: 1,
          files: [
            {
              path: "example.ts",
              durability: { status: "durable", outcome: "exact" },
            },
          ],
        });
        expect(fs.readFileSync(filePath, "utf-8")).toBe("xnewy");
        expect(exactSave).not.toHaveBeenCalled();
        expect(applyEdit).not.toHaveBeenCalled();
        expect(doc.save).not.toHaveBeenCalled();
        expect(showTextDocument).not.toHaveBeenCalled();
        expect(executeCommand).not.toHaveBeenCalled();
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    function textDocument(filePath: string, text: string) {
      return {
        uri: { scheme: "file", fsPath: filePath },
        getText: vi.fn(() => text),
        positionAt: vi.fn((offset: number) => ({ line: 0, character: offset })),
        offsetAt: vi.fn(
          (position: { character: number }) => position.character,
        ),
        isDirty: false,
        save: vi.fn(async () => true),
      };
    }

    function replacementFile(
      absolutePath: string,
      relativePath: string,
      matches: Array<[id: string, start: number]>,
    ): MultiFileEditFile {
      return {
        absolutePath,
        relativePath,
        replacements: matches.map(([matchId, start]) => ({
          startOffset: start,
          endOffset: start + 3,
          newText: "new",
          matchId,
        })),
        matches: matches.map(([id, start]) => ({
          id,
          line: 1,
          columnStart: start,
          columnEnd: start + 3,
          matchText: "old",
          replaceText: "new",
          contextBefore: [],
          matchLine: { lineNumber: 1, text: "" },
          contextAfter: [],
        })),
      };
    }

    function durableCommit(
      relativePath: string,
      hash: string,
    ): CommitAndVerifyEditResult {
      return {
        status: "accepted",
        path: relativePath,
        durability: {
          status: "durable",
          outcome: "exact",
          policy: "preserve_exact",
          baseline_exists: true,
          final_exists: true,
          disk_changed: true,
          baseline_content_hash: "baseline",
          approved_content_hash: hash,
          expected_disk_content_hash: hash,
          editor_content_hash: hash,
          final_content_hash: hash,
          requires_reread: false,
        },
        finalContent: "FINAL CONTENT MUST NOT LEAK",
      };
    }

    type ExactSaveParams = Parameters<
      typeof applyWorkspaceEditAndSaveWithoutFormatting<unknown, unknown>
    >[0];

    function resolveExactSave(
      commits: CommitAndVerifyEditResult[],
      during?: (params: ExactSaveParams) => Promise<void>,
    ) {
      exactSave.mockImplementationOnce((async (params: ExactSaveParams) => {
        await during?.(params);
        return params.buildResult(commits);
      }) as never);
    }

    function payload(result: { content: unknown[] }) {
      return JSON.parse(
        (result.content[0] as { type: "text"; text: string }).text,
      ) as Record<string, any>;
    }

    function enableMasterBypass() {
      getConfiguration.mockReturnValue({
        get: vi.fn((key: string, fallback?: unknown) =>
          key === "masterBypass" ? true : fallback,
        ),
      });
    }

    it("saves auto-approved replacements without formatting under file locks and reports per-file durability", async () => {
      const filePath = "/workspace/src/example.ts";
      const doc = textDocument(filePath, "xoldy");
      openTextDocument.mockResolvedValue(doc);
      enableMasterBypass();
      const events: string[] = [];
      let competingEdit: Promise<unknown> | undefined;
      resolveExactSave(
        [durableCommit("src/example.ts", "final-hash")],
        async () => {
          competingEdit = withFileLock(filePath, async () => {
            events.push("competing edit");
          });
          await new Promise((resolve) => setTimeout(resolve, 5));
          events.push("exact save");
        },
      );
      const provider = createVscodeMultiFileEditReviewProvider(
        { isAgentWriteApproved: vi.fn(() => false) } as never,
        {} as never,
      );

      const result = await provider.reviewAndApply({
        find: "old",
        replace: "new",
        isRegex: false,
        sessionId: "session-1",
        totalMatches: 1,
        saveWithoutFormatting: true,
        files: [replacementFile(filePath, "src/example.ts", [["0:0", 1]])],
      });
      await competingEdit;

      expect(events).toEqual(["exact save", "competing edit"]);
      expect(exactSave).toHaveBeenCalledWith(
        expect.objectContaining({
          edit: workspaceEditInstances[0],
          targets: [{ absolutePath: filePath, relativePath: "src/example.ts" }],
        }),
      );
      expect(doc.save).not.toHaveBeenCalled();
      expect(result.isError).toBeUndefined();
      expect(payload(result)).toEqual({
        status: "applied",
        find: "old",
        replace: "new",
        files_changed: 1,
        total_replacements: 1,
        save_without_formatting: true,
        files: [
          {
            path: "src/example.ts",
            changes: 1,
            durability: expect.objectContaining({
              status: "durable",
              outcome: "exact",
              policy: "preserve_exact",
              final_content_hash: "final-hash",
            }),
            post_edit_content_hash: "final-hash",
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain("FINAL CONTENT");
    });

    it("exact-saves only files with accepted preview matches", async () => {
      const first = "/workspace/src/first.ts";
      const second = "/workspace/src/second.ts";
      const docs = new Map([
        [first, textDocument(first, "xoldxxxxold")],
        [second, textDocument(second, "old")],
      ]);
      openTextDocument.mockImplementation(async (uri: { fsPath: string }) =>
        docs.get(uri.fsPath),
      );
      acceptedMatchIds.clear();
      acceptedMatchIds.add("0:0");
      const onApprovalRequest = vi.fn(async () => ({
        decision: "accept",
        followUp: "keep going",
      }));
      resolveExactSave([durableCommit("src/first.ts", "first-hash")]);
      const provider = createVscodeMultiFileEditReviewProvider(
        { isAgentWriteApproved: vi.fn(() => false) } as never,
        {} as never,
      );

      const result = await provider.reviewAndApply({
        find: "old",
        replace: "new",
        isRegex: false,
        sessionId: "session-1",
        totalMatches: 3,
        onApprovalRequest: onApprovalRequest as never,
        saveWithoutFormatting: true,
        files: [
          replacementFile(first, "src/first.ts", [
            ["0:0", 1],
            ["0:1", 8],
          ]),
          replacementFile(second, "src/second.ts", [["1:0", 0]]),
        ],
      });

      expect(onApprovalRequest).toHaveBeenCalled();
      expect(workspaceEditInstances[0]?.replace).toHaveBeenCalledTimes(1);
      expect(exactSave).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: [{ absolutePath: first, relativePath: "src/first.ts" }],
        }),
      );
      expect(payload(result)).toMatchObject({
        status: "applied",
        files_changed: 1,
        total_replacements: 1,
        excluded: 2,
        follow_up: "keep going",
        save_without_formatting: true,
        files: [
          {
            path: "src/first.ts",
            changes: 1,
            post_edit_content_hash: "first-hash",
          },
        ],
      });
    });

    it("keeps the stale-proposal guard before any exact save", async () => {
      const filePath = "/workspace/src/example.ts";
      openTextDocument.mockResolvedValue(textDocument(filePath, "xnewy"));
      enableMasterBypass();
      const provider = createVscodeMultiFileEditReviewProvider(
        { isAgentWriteApproved: vi.fn(() => false) } as never,
        {} as never,
      );

      const result = await provider.reviewAndApply({
        find: "old",
        replace: "new",
        isRegex: false,
        sessionId: "session-1",
        totalMatches: 1,
        saveWithoutFormatting: true,
        files: [replacementFile(filePath, "src/example.ts", [["0:0", 1]])],
      });

      expect(payload(result)).toMatchObject({
        status: "stale_proposal",
        no_changes_applied: true,
      });
      expect(exactSave).not.toHaveBeenCalled();
      expect(applyEdit).not.toHaveBeenCalled();
    });

    it("exact-saves a consumed one-shot Guardian proposal", async () => {
      const filePath = "/outside/project/example.ts";
      const doc = textDocument(filePath, "xoldy");
      openTextDocument.mockResolvedValue(doc);
      const consume = vi.fn(() => true);
      const prepareOneShotAuthorization = vi.fn(async () => ({
        authorization: {
          allowed: true as const,
          basis: "guardian" as const,
          reason: "Reviewed complete affected set",
        },
        consume,
      }));
      const onApprovalRequest = vi.fn(async () => "accept");
      resolveExactSave([durableCommit(filePath, "guardian-hash")]);
      const provider = createVscodeMultiFileEditReviewProvider(
        {
          isAgentWriteApproved: vi.fn(() => true),
          isFileWriteApproved: vi.fn(() => false),
        } as never,
        {} as never,
      );

      const result = await provider.reviewAndApply({
        find: "old",
        replace: "new",
        isRegex: false,
        sessionId: "session-1",
        totalMatches: 1,
        onApprovalRequest,
        prepareOneShotAuthorization,
        saveWithoutFormatting: true,
        files: [replacementFile(filePath, filePath, [["0:0", 1]])],
      });

      expect(consume).toHaveBeenCalledOnce();
      expect(onApprovalRequest).not.toHaveBeenCalled();
      expect(applyEdit).not.toHaveBeenCalled();
      expect(doc.save).not.toHaveBeenCalled();
      expect(exactSave).toHaveBeenCalledWith(
        expect.objectContaining({
          targets: [{ absolutePath: filePath, relativePath: filePath }],
        }),
      );
      expect(payload(result)).toMatchObject({
        status: "applied",
        authorization: { allowed: true, basis: "guardian" },
        save_without_formatting: true,
        files: [
          {
            path: filePath,
            changes: 1,
            durability: { status: "durable", outcome: "exact" },
            post_edit_content_hash: "guardian-hash",
          },
        ],
      });
    });

    it("reports partial failure naming files that were not saved and verified", async () => {
      const paths = [
        "/workspace/src/saved.ts",
        "/workspace/src/failed.ts",
        "/workspace/src/unverified.ts",
      ];
      openTextDocument.mockImplementation(async (uri: { fsPath: string }) =>
        textDocument(uri.fsPath, "old"),
      );
      enableMasterBypass();
      resolveExactSave([
        durableCommit("src/saved.ts", "saved-hash"),
        {
          status: "error",
          path: "src/failed.ts",
          error: "File could not be saved without formatting",
          reason: "preserving_save_failed",
          save_failure: {
            document_dirty: true,
            disk_state: "unchanged",
            concurrent_change: false,
            review_state: "dirty_document_preserved",
            dirty_document_state: "matches_save_attempt",
            vscode_error_detail: "unavailable",
            retryable: true,
            retry_target: "editor_save",
          },
          next_steps: ["Inspect the dirty editor."],
          finalContent: "FINAL CONTENT MUST NOT LEAK",
        },
        { status: "accepted", path: "src/unverified.ts" },
      ]);
      const provider = createVscodeMultiFileEditReviewProvider(
        { isAgentWriteApproved: vi.fn(() => false) } as never,
        {} as never,
      );

      const result = await provider.reviewAndApply({
        find: "old",
        replace: "new",
        isRegex: false,
        sessionId: "session-1",
        totalMatches: 3,
        saveWithoutFormatting: true,
        files: paths.map((filePath, index) =>
          replacementFile(filePath, filePath.replace("/workspace/", ""), [
            [`${index}:0`, 0],
          ]),
        ),
      });

      expect(result.isError).toBe(true);
      expect(payload(result)).toMatchObject({
        error: "Failed to save 2 of 3 replacement files without formatting",
        status: "partial",
        reason: "save_without_formatting_failed",
        save_without_formatting: true,
        find: "old",
        replace: "new",
        total_replacements: 3,
        saved_files: ["src/saved.ts"],
        failed_files: ["src/failed.ts", "src/unverified.ts"],
        files: [
          { path: "src/saved.ts", post_edit_content_hash: "saved-hash" },
          {
            path: "src/failed.ts",
            status: "error",
            reason: "preserving_save_failed",
            save_failure: { retry_target: "editor_save" },
            next_steps: ["Inspect the dirty editor."],
          },
          {
            path: "src/unverified.ts",
            status: "error",
            reason: "missing_durability_evidence",
          },
        ],
      });
      expect(payload(result)).not.toHaveProperty("files_changed");
      expect(JSON.stringify(result)).not.toContain("FINAL CONTENT");
    });

    it("reports an error status when no file could be saved", async () => {
      const filePath = "/workspace/src/example.ts";
      openTextDocument.mockResolvedValue(textDocument(filePath, "xoldy"));
      enableMasterBypass();
      resolveExactSave([
        {
          status: "error",
          path: "src/example.ts",
          error: "Save changed a file that requires exact preservation",
          reason: "exact_preservation_failed",
        },
      ]);
      const provider = createVscodeMultiFileEditReviewProvider(
        { isAgentWriteApproved: vi.fn(() => false) } as never,
        {} as never,
      );

      const result = await provider.reviewAndApply({
        find: "old",
        replace: "new",
        isRegex: false,
        sessionId: "session-1",
        totalMatches: 1,
        saveWithoutFormatting: true,
        files: [replacementFile(filePath, "src/example.ts", [["0:0", 1]])],
      });

      expect(result.isError).toBe(true);
      expect(payload(result)).toMatchObject({
        error: "Failed to save 1 of 1 replacement file without formatting",
        status: "error",
        saved_files: [],
        failed_files: ["src/example.ts"],
      });
    });
  });
});

describe("createVscodeRenameSymbolProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? true : fallback,
      ),
    });
    applyEdit.mockResolvedValue(true);
    executeCommand.mockReset();
    textDocuments.length = 0;
  });

  it("computes rename edits through VS Code, applies them, saves dirty documents, and returns the legacy result", async () => {
    const filePath = "/workspace/src/example.ts";
    const doc = {
      uri: { scheme: "file", fsPath: filePath },
      getWordRangeAtPosition: vi.fn(() => ({ start: 0, end: 3 })),
      getText: vi.fn(() => "oldName"),
      lineAt: vi.fn(() => ({ text: "const oldName = 1;" })),
    };
    const dirtyDoc = {
      uri: { scheme: "file", fsPath: filePath },
      isDirty: true,
      save: vi.fn(async () => true),
      getText: () => "const newName = 1;",
    };
    textDocuments.push(dirtyDoc);
    fakeDiskFiles.set(filePath, "const newName = 1;");
    openTextDocument.mockResolvedValue(doc);
    const renameEdit = {
      entries: vi.fn(() => [[{ fsPath: filePath }, [{}, {}]]]),
    };
    executeCommand.mockResolvedValue(renameEdit);
    const provider = createVscodeRenameSymbolProvider({
      isAgentWriteApproved: vi.fn(() => false),
    } as never);

    const result = await provider.rename({
      path: filePath,
      line: 1,
      column: 7,
      newName: "newName",
      sessionId: "session-1",
      approvalPanel: {} as never,
    });

    expect(executeCommand).toHaveBeenCalledWith(
      "vscode.executeDocumentRenameProvider",
      { fsPath: filePath },
      expect.objectContaining({ line: 0, character: 6 }),
      "newName",
    );
    expect(applyEdit).toHaveBeenCalledWith(renameEdit);
    expect(dirtyDoc.save).toHaveBeenCalled();
    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toEqual({
      status: "accepted",
      old_name: "oldName",
      new_name: "newName",
      files_modified: [{ path: "src/example.ts", changes: 2 }],
      total_changes: 2,
    });
  });

  it("requests inline approval and persists trust decisions when rename is not auto-approved", async () => {
    const filePath = "/workspace/src/example.ts";
    openTextDocument.mockResolvedValue({
      uri: { scheme: "file", fsPath: filePath },
      getWordRangeAtPosition: vi.fn(() => undefined),
      getText: vi.fn(() => ""),
      lineAt: vi.fn(() => ({ text: "const oldName = 1;" })),
    });
    const renameEdit = {
      entries: vi.fn(() => [[{ fsPath: filePath }, [{}]]]),
    };
    executeCommand.mockResolvedValue(renameEdit);
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    const approvalManager = {
      isPathTrusted: vi.fn(() => true),
      isAgentWriteApproved: vi.fn(() => false),
      setAgentWriteApproval: vi.fn(() => true),
    };
    const onApprovalRequest = vi.fn(async () => ({
      decision: "accept-session",
      trustScope: "all-files",
      followUp: "continue",
    }));
    const provider = createVscodeRenameSymbolProvider(approvalManager as never);

    const result = await provider.rename({
      path: filePath,
      line: 1,
      column: 7,
      newName: "newName",
      sessionId: "session-1",
      approvalPanel: {} as never,
      onApprovalRequest,
    });

    expect(onApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "rename",
        title: "Rename `oldName` → `newName`?",
      }),
      "session-1",
    );
    expect(approvalManager.setAgentWriteApproval).toHaveBeenCalledWith(
      "session-1",
      "session",
      filePath,
    );
    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toMatchObject({
      status: "accepted",
      follow_up: "continue",
    });
  });

  it("does not auto-approve protected memory paths even with masterBypass", async () => {
    const filePath = "/workspace/CLAUDE.md";
    openTextDocument.mockResolvedValue({
      uri: { scheme: "file", fsPath: filePath },
      getWordRangeAtPosition: vi.fn(() => ({ start: 0, end: 3 })),
      getText: vi.fn(() => "oldName"),
      lineAt: vi.fn(() => ({ text: "oldName" })),
    });
    const renameEdit = {
      entries: vi.fn(() => [[{ fsPath: filePath }, [{}]]]),
    };
    executeCommand.mockResolvedValue(renameEdit);
    const onApprovalRequest = vi.fn(async () => "accept");
    const provider = createVscodeRenameSymbolProvider({
      isPathTrusted: vi.fn(() => true),
      isAgentWriteApproved: vi.fn(() => true),
    } as never);

    await provider.rename({
      path: filePath,
      line: 1,
      column: 1,
      newName: "newName",
      sessionId: "session-1",
      approvalPanel: {} as never,
      onApprovalRequest,
    });

    expect(onApprovalRequest).toHaveBeenCalled();
    expect(applyEdit).toHaveBeenCalledWith(renameEdit);
  });

  it("does not let blanket write approval authorize an outside rename target", async () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
    const sourcePath = "/workspace/src/example.ts";
    const outsidePath = "/outside/project/example.ts";
    openTextDocument.mockResolvedValue({
      uri: { fsPath: sourcePath },
      getWordRangeAtPosition: vi.fn(() => ({ start: 0, end: 3 })),
      getText: vi.fn(() => "oldName"),
      lineAt: vi.fn(() => ({ text: "const oldName = 1;" })),
    });
    const renameEdit = {
      entries: vi.fn(() => [[{ fsPath: outsidePath }, [{}]]]),
    };
    executeCommand.mockResolvedValue(renameEdit);
    const onApprovalRequest = vi.fn(async () => "accept");
    const approvalManager = {
      isAgentWriteApproved: vi.fn(() => true),
      isFileWriteApproved: vi.fn(() => false),
    };
    const provider = createVscodeRenameSymbolProvider(approvalManager as never);

    await provider.rename({
      path: sourcePath,
      line: 1,
      column: 7,
      newName: "newName",
      sessionId: "session-1",
      approvalPanel: {} as never,
      onApprovalRequest,
    });

    expect(approvalManager.isAgentWriteApproved).not.toHaveBeenCalled();
    expect(approvalManager.isFileWriteApproved).toHaveBeenCalledWith(
      "session-1",
      outsidePath,
    );
    expect(onApprovalRequest).toHaveBeenCalled();
  });

  it("returns actionable context when the language service rejects the rename", async () => {
    const filePath =
      "/workspace/Assets/Scripts/Presentation/CartridgeVisual.cs";
    openTextDocument.mockResolvedValue({
      uri: { scheme: "file", fsPath: filePath },
      languageId: "csharp",
      getWordRangeAtPosition: vi.fn(() => ({ start: 0, end: 3 })),
      getText: vi.fn(() => "Overrides"),
      lineAt: vi.fn(() => ({ text: "Overrides.Clear();" })),
    });
    executeCommand.mockRejectedValue(
      new Error("The element can't be renamed."),
    );
    const provider = createVscodeRenameSymbolProvider({
      isPathTrusted: vi.fn(() => true),
      isAgentWriteApproved: vi.fn(() => true),
    } as never);

    const result = await provider.rename({
      path: filePath,
      line: 75,
      column: 21,
      newName: "ClearOverrides",
      sessionId: "session-1",
      approvalPanel: {} as never,
    });

    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(JSON.parse(text)).toEqual({
      error: "Rename request was rejected by the csharp language service",
      reason: "The element can't be renamed.",
      path: "Assets/Scripts/Presentation/CartridgeVisual.cs",
      line: 75,
      column: 21,
      old_name: "Overrides",
      new_name: "ClearOverrides",
      language_id: "csharp",
      next_steps: [
        "Verify that line and column point to the intended symbol; both are 1-indexed.",
        "If the position is correct, inspect the symbol with get_hover or go_to_definition. When the language service cannot rename this element, use get_references and reviewed edits as a fallback.",
      ],
    });
    expect(result.isError).toBe(true);
  });

  it.each([
    {
      name: "cannot rename",
      edit: undefined,
      applyResult: true,
      expected: {
        error: "The active language service returned no rename edits",
        reason:
          "The selected element may not support language-aware rename at this position.",
        path: "src/example.ts",
        line: 1,
        column: 7,
        old_name: "oldName",
        new_name: "newName",
        next_steps: expect.any(Array),
      },
    },
    {
      name: "no changes",
      edit: { entries: vi.fn(() => []) },
      applyResult: true,
      expected: {
        error: "Rename produced no changes",
        reason:
          "The language service accepted the request but returned an empty workspace edit.",
        path: "src/example.ts",
        line: 1,
        column: 7,
        old_name: "oldName",
        new_name: "newName",
        next_steps: expect.any(Array),
      },
    },
    {
      name: "apply failure",
      edit: {
        entries: vi.fn(() => [[{ fsPath: "/workspace/src/example.ts" }, [{}]]]),
      },
      applyResult: false,
      expected: {
        error: "Failed to apply rename edit",
        path: "src/example.ts",
      },
    },
  ])(
    "returns the structured $name error shape",
    async ({ edit, applyResult, expected }) => {
      const filePath = "/workspace/src/example.ts";
      openTextDocument.mockResolvedValue({
        uri: { scheme: "file", fsPath: filePath },
        getWordRangeAtPosition: vi.fn(() => ({ start: 0, end: 3 })),
        getText: vi.fn(() => "oldName"),
        lineAt: vi.fn(() => ({ text: "oldName" })),
      });
      executeCommand.mockResolvedValue(edit);
      applyEdit.mockResolvedValue(applyResult);
      const provider = createVscodeRenameSymbolProvider({
        isPathTrusted: vi.fn(() => true),
        isAgentWriteApproved: vi.fn(() => true),
      } as never);

      const result = await provider.rename({
        path: filePath,
        line: 1,
        column: 7,
        newName: "newName",
        sessionId: "session-1",
        approvalPanel: {} as never,
      });

      const text = (result.content[0] as { type: "text"; text: string }).text;
      expect(JSON.parse(text)).toEqual(expected);
    },
  );
});

describe("createVscodeWriteApprovalPolicyProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getConfiguration.mockReturnValue({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
    });
  });

  it("auto-approves architect plan files without consulting stored write rules", () => {
    const approvalManager = {
      isAgentWriteApproved: vi.fn(() => false),
      isFileWriteApproved: vi.fn(() => false),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
    );

    expect(
      provider.canAutoApprove({
        sessionId: "session-1",
        absolutePath: "/workspace/plans/example.md",
        relativePath: "plans/example.md",
        inWorkspace: true,
        mode: "architect",
      }),
    ).toBe(true);
    expect(approvalManager.isAgentWriteApproved).not.toHaveBeenCalled();
    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: "/workspace/plans/example.md",
        relativePath: "plans/example.md",
        inWorkspace: true,
        mode: "architect",
      }),
    ).toEqual({ allowed: true, basis: "architect_plan" });
  });

  it("treats Code-mode plan files as ordinary in-workspace writes", () => {
    const decision = {
      allowed: true as const,
      basis: "blanket_approval" as const,
      scope: "session" as const,
    };
    const approvalManager = {
      getAgentWriteAuthorization: vi.fn(() => decision),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
    );
    const request = {
      sessionId: "session-1",
      absolutePath: "/workspace/plans/example.md",
      relativePath: "plans/example.md",
      inWorkspace: true,
      mode: "code",
    } as const;

    expect(provider.getAuthorization?.(request)).toEqual(decision);
    expect(approvalManager.getAgentWriteAuthorization).toHaveBeenCalledWith(
      "session-1",
      "/workspace/plans/example.md",
    );
  });

  it("preserves the matching write rule in authorization evidence", () => {
    const decision = {
      allowed: true as const,
      basis: "write_rule" as const,
      scope: "project" as const,
      rule: { pattern: "src/**", mode: "glob" as const },
    };
    const approvalManager = {
      getAgentWriteAuthorization: vi.fn(() => decision),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
    );

    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: "/workspace/src/example.ts",
        relativePath: "src/example.ts",
        inWorkspace: true,
        mode: "code",
      }),
    ).toEqual(decision);
  });

  it("explains ordinary and outside-workspace write prompt reasons", () => {
    const denied = { allowed: false as const, basis: "none" as const };
    const approvalManager = {
      getAgentWriteAuthorization: vi.fn(() => denied),
      getFileWriteAuthorization: vi.fn(() => denied),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
    );

    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: "/workspace/src/example.ts",
        relativePath: "src/example.ts",
        inWorkspace: true,
        mode: "code",
      }),
    ).toEqual({
      ...denied,
      reason: "no_matching_write_authority",
    });
    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: "/outside/example.ts",
        relativePath: "/outside/example.ts",
        inWorkspace: false,
        mode: "code",
      }),
    ).toEqual({
      ...denied,
      reason: "outside_workspace_requires_matching_rule",
    });
    expect(approvalManager.getAgentWriteAuthorization).toHaveBeenCalledOnce();
    expect(approvalManager.getFileWriteAuthorization).toHaveBeenCalledOnce();
  });

  it("auto-approves safe temporary files only under the complete Approve for Me policy", () => {
    const denied = { allowed: false as const, basis: "none" as const };
    const approvalManager = {
      getFileWriteAuthorization: vi.fn(() => denied),
    };
    const approveForMe = vi.fn(() => ({
      commandApprovalPolicy: "approve-for-me" as const,
      approvalPolicy: "on-request" as const,
      approvalReviewer: "auto-review" as const,
      executionPreset: "workspace-write" as const,
    }));
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
      approveForMe,
    );
    const temporaryPath = path.join(os.tmpdir(), "agentlink", "result.txt");

    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: temporaryPath,
        relativePath: temporaryPath,
        inWorkspace: false,
        mode: "code",
      }),
    ).toEqual({ allowed: true, basis: "approve_for_me_temp" });
    expect(approveForMe).toHaveBeenCalledWith("session-1");
    expect(approvalManager.getFileWriteAuthorization).not.toHaveBeenCalled();
  });

  it("keeps symlink escapes from a temporary root prompting", () => {
    const denied = { allowed: false as const, basis: "none" as const };
    const approvalManager = {
      getFileWriteAuthorization: vi.fn(() => denied),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
      () => ({
        commandApprovalPolicy: "approve-for-me",
        approvalPolicy: "on-request",
        approvalReviewer: "auto-review",
        executionPreset: "workspace-write",
      }),
    );
    const temporaryPath = path.join(
      os.tmpdir(),
      "agentlink-link",
      "result.txt",
    );
    canonicalizePath.withImplementation(
      (absolutePath: string) =>
        absolutePath === temporaryPath
          ? "/outside/symlink-target/result.txt"
          : path.resolve(absolutePath),
      () => {
        expect(
          provider.getAuthorization?.({
            sessionId: "session-1",
            absolutePath: temporaryPath,
            relativePath: temporaryPath,
            inWorkspace: false,
            mode: "code",
          }),
        ).toEqual({
          ...denied,
          reason: "outside_workspace_requires_matching_rule",
        });
      },
    );
  });

  it("keeps temporary writes prompting outside Approve for Me", () => {
    const denied = { allowed: false as const, basis: "none" as const };
    const approvalManager = {
      getFileWriteAuthorization: vi.fn(() => denied),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
      () => ({
        commandApprovalPolicy: "safe",
        approvalPolicy: "on-request",
        approvalReviewer: "user",
        executionPreset: "native-manual",
      }),
    );
    const temporaryPath = path.join(os.tmpdir(), "agentlink", "result.txt");

    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: temporaryPath,
        relativePath: temporaryPath,
        inWorkspace: false,
        mode: "code",
      }),
    ).toEqual({
      ...denied,
      reason: "outside_workspace_requires_matching_rule",
    });
    expect(approvalManager.getFileWriteAuthorization).toHaveBeenCalledOnce();
  });

  it.each([
    ["environment file", ["agentlink", ".env.local"]],
    ["credential store", ["agentlink", ".ssh", "config"]],
    ["authenticated CLI config", ["agentlink", ".config", "gh", "hosts.yml"]],
  ])("does not auto-approve a temporary %s", (_label, segments) => {
    const denied = { allowed: false as const, basis: "none" as const };
    const approvalManager = {
      getFileWriteAuthorization: vi.fn(() => denied),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
      () => ({
        commandApprovalPolicy: "approve-for-me",
        approvalPolicy: "on-request",
        approvalReviewer: "auto-review",
        executionPreset: "workspace-write",
      }),
    );
    const temporaryPath = path.join(os.tmpdir(), ...segments);

    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: temporaryPath,
        relativePath: temporaryPath,
        inWorkspace: false,
        mode: "code",
      }),
    ).toEqual({
      ...denied,
      reason: "outside_workspace_requires_matching_rule",
    });
  });

  it("does not auto-approve protected memory paths even with masterBypass", () => {
    getConfiguration.mockReturnValue({
      get: vi.fn((key: string, fallback?: unknown) =>
        key === "masterBypass" ? true : fallback,
      ),
    });
    const approvalManager = {
      isAgentWriteApproved: vi.fn(() => true),
      isFileWriteApproved: vi.fn(() => true),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
    );

    expect(
      provider.canAutoApprove({
        sessionId: "session-1",
        absolutePath: "/workspace/CLAUDE.md",
        relativePath: "CLAUDE.md",
        inWorkspace: true,
        mode: "code",
      }),
    ).toBe(false);
    expect(
      provider.getAuthorization?.({
        sessionId: "session-1",
        absolutePath: "/workspace/CLAUDE.md",
        relativePath: "CLAUDE.md",
        inWorkspace: true,
        mode: "code",
      }),
    ).toEqual({
      allowed: false,
      basis: "none",
      reason: "protected_memory_path",
    });
  });

  it("records accept-session decisions through the approval manager", () => {
    const approvalManager = {
      setAgentWriteApproval: vi.fn(() => true),
      addWriteRule: vi.fn(() => true),
      addPathRule: vi.fn(() => true),
    };
    const provider = createVscodeWriteApprovalPolicyProvider(
      approvalManager as never,
    );

    provider.recordDecision({
      decision: "accept-session",
      sessionId: "session-1",
      absolutePath: "/workspace/project-b/src/file.ts",
      relativePath: "src/file.ts",
      inWorkspace: true,
    });

    expect(approvalManager.setAgentWriteApproval).toHaveBeenCalledWith(
      "session-1",
      "session",
      "/workspace/project-b/src/file.ts",
    );
  });
});
