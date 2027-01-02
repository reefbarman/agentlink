import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import {
  DiffViewProvider,
  createFormatOnSaveReport,
  createUserEditsPatch,
  diagnoseEditApplyFailure,
  diagnoseEditSaveFailure,
  interactiveDiffEditorOptions,
  interactiveFallbackEditorOptions,
  isIgnorableTabCloseError,
  resolveCurrentDiff,
  revealPendingDiff,
  snapshotDiagnostics,
} from "./DiffViewProvider.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { diffSnapshotHub } from "../browser-gateway/DiffSnapshotHub.js";
import { withFileLock } from "../util/fileLock.js";

// Each test uses a unique path to avoid interference from the shared
// module-level pathLocks Map.
let pathCounter = 0;
function uniquePath(): string {
  return `/test/lock-${++pathCounter}-${Date.now()}`;
}

describe("isIgnorableTabCloseError", () => {
  it("returns true for invalid-tab race message", () => {
    expect(
      isIgnorableTabCloseError(new Error("Tab close: Invalid tab not found!")),
    ).toBe(true);
  });

  it("returns false for unrelated errors", () => {
    expect(
      isIgnorableTabCloseError(
        new Error("Permission denied while closing tab"),
      ),
    ).toBe(false);
  });
});

describe("createFormatOnSaveReport", () => {
  it("returns undefined when saved content matches expected content", () => {
    expect(
      createFormatOnSaveReport(
        "src/example.ts",
        "const x = 1;\n",
        "const x = 1;\n",
      ),
    ).toBeUndefined();
  });

  it("returns a bounded patch when format-on-save changes content", () => {
    const report = createFormatOnSaveReport(
      "src/example.ts",
      "const value={a:1}\n",
      "const value = { a: 1 };\n",
    );

    expect(report).toMatchObject({ format_on_save: true });
    expect(report?.format_on_save_edits).toContain("Index: src/example.ts");
    expect(report?.format_on_save_edits).toContain(
      "--- src/example.ts\tproposed",
    );
    expect(report?.format_on_save_edits).toContain("+++ src/example.ts\tsaved");
    expect(report?.format_on_save_edits).toContain("-const value={a:1}");
    expect(report?.format_on_save_edits).toContain("+const value = { a: 1 };");
  });

  it("reports when format-on-save restores the pre-edit content", () => {
    const report = createFormatOnSaveReport(
      "src/example.ts",
      "const changed = true;\n",
      "const unchanged = true;\n",
      "const unchanged = true;\n",
    );

    expect(report).toMatchObject({
      format_on_save: true,
      format_on_save_reverted_proposal: true,
    });
    expect(report?.hint).toContain("not durable");
  });

  it("preserves the rollback warning when its format patch is capped", () => {
    const original = `${"unchanged\n".repeat(1_000)}`;
    const report = createFormatOnSaveReport(
      "src/large.ts",
      `${"changed\n".repeat(1_000)}`,
      original,
      original,
    );

    expect(report).toMatchObject({
      format_on_save_reverted_proposal: true,
      format_on_save_edits_omitted: "size_cap",
    });
    expect(report?.hint).toContain("not durable");
  });

  it("omits oversized format patches with a structured fallback", () => {
    const expected = Array.from({ length: 300 }, (_, i) => `x${i}=1`).join(
      "\n",
    );
    const final = Array.from({ length: 300 }, (_, i) => `x${i} = 1;`).join(
      "\n",
    );

    const report = createFormatOnSaveReport("src/large.ts", expected, final);

    expect(report).toMatchObject({
      format_on_save: true,
      format_on_save_edits_omitted: "size_cap",
    });
    expect(report?.format_on_save_edits).toBeUndefined();
    expect(report?.hint).toContain("re-read");
  });

  it("reports EOL-only changes as metadata", () => {
    const report = createFormatOnSaveReport(
      "src/example.ts",
      "a\r\nb\r\n",
      "a\nb\n",
    );

    expect(report).toEqual({
      format_on_save: true,
      eol_changed: true,
    });
  });

  it.each(["Assets/Example.meta", "Assets/Example.prefab"])(
    "warns when format-on-save changes a Unity serialization file (%s)",
    (relPath) => {
      const report = createFormatOnSaveReport(
        relPath,
        "guid: abc",
        "guid: abc\nlabels: []",
      );

      expect(report).toMatchObject({
        format_on_save: true,
        warnings: [expect.stringContaining("Unity serialization")],
      });
    },
  );

  it("does not add a Unity warning for ordinary YAML files", () => {
    const report = createFormatOnSaveReport(
      "config/example.yaml",
      "value:one",
      "value: one",
    );

    expect(report).toMatchObject({ format_on_save: true });
    expect(report?.warnings).toBeUndefined();
  });
});

describe("interactive review editor options", () => {
  it("reveals automatic diffs without taking keyboard focus", () => {
    expect(interactiveDiffEditorOptions()).toEqual({
      preview: true,
      preserveFocus: true,
      viewColumn: 1,
    });
  });

  it("focuses the diff when explicitly requested", () => {
    expect(interactiveDiffEditorOptions(false)).toEqual({
      preview: true,
      preserveFocus: false,
      viewColumn: 1,
    });
  });

  it("reveals the fallback file without taking keyboard focus", () => {
    expect(interactiveFallbackEditorOptions()).toEqual({
      preserveFocus: true,
      viewColumn: 1,
    });
  });
});

describe("pending diffs", () => {
  it("reveals by request id and accepts only the active diff from the toolbar", async () => {
    const originalTabGroups = vscode.window.tabGroups;
    const activeTabGroup = { activeTab: { input: {} } };
    Object.assign(vscode.window, {
      tabGroups: {
        ...originalTabGroups,
        activeTabGroup,
        onDidChangeTabs: vi.fn(() => ({ dispose: vi.fn() })),
      },
    });

    let resolveFirst!: (decision: string) => void;
    let resolveSecond!: (decision: string) => void;
    const firstApproval = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const secondApproval = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const firstReveal = vi.fn().mockResolvedValue(undefined);
    const secondReveal = vi.fn().mockResolvedValue(undefined);
    const first = new DiffViewProvider(0, "diff-request-1");
    const second = new DiffViewProvider(0, "diff-request-2");
    Object.assign(first, {
      absolutePath: "/workspace/first.ts",
      relPath: "first.ts",
      originalContent: "",
      newContent: "first",
      editType: "modify",
      revealDiff: firstReveal,
    });
    Object.assign(second, {
      absolutePath: "/workspace/second.ts",
      relPath: "second.ts",
      originalContent: "",
      newContent: "second",
      editType: "modify",
      revealDiff: secondReveal,
    });

    const firstDecision = first.waitForUserDecision({} as never, firstApproval);
    const secondDecision = second.waitForUserDecision(
      {} as never,
      secondApproval,
    );
    try {
      await vi.waitFor(() => {
        expect(firstApproval).toHaveBeenCalledOnce();
        expect(secondApproval).toHaveBeenCalledOnce();
      });

      const activateDiff = (filePath: string) => {
        const original = vscode.Uri.file("/workspace/original.ts");
        const modified = vscode.Uri.file(filePath);
        activeTabGroup.activeTab.input = Object.assign(
          new vscode.TabInputTextDiff(original, modified),
          { original, modified },
        );
      };

      expect(resolveCurrentDiff("accept")).toBe(false);
      activateDiff("/workspace/unrelated.ts");
      expect(resolveCurrentDiff("accept")).toBe(false);
      await expect(revealPendingDiff("missing-request")).resolves.toBe(false);
      await expect(revealPendingDiff("diff-request-2")).resolves.toBe(true);
      expect(firstReveal).not.toHaveBeenCalled();
      expect(secondReveal).toHaveBeenCalledOnce();
      await expect(revealPendingDiff("diff-request-1")).resolves.toBe(true);

      activateDiff("/workspace/second.ts");
      expect(resolveCurrentDiff("accept")).toBe(true);
      await expect(revealPendingDiff("diff-request-1")).resolves.toBe(true);
      await expect(revealPendingDiff("diff-request-2")).resolves.toBe(false);
      await expect(secondDecision).resolves.toBe("accept");

      resolveFirst("reject");
      await expect(firstDecision).resolves.toBe("reject");
      await expect(revealPendingDiff("diff-request-1")).resolves.toBe(false);
    } finally {
      Object.assign(vscode.window, { tabGroups: originalTabGroups });
      resolveFirst?.("reject");
      resolveSecond?.("reject");
      await Promise.allSettled([firstDecision, secondDecision]);
    }
  });
});

describe("createUserEditsPatch", () => {
  it("returns undefined when edited content matches proposed content", () => {
    expect(
      createUserEditsPatch(
        "src/example.ts",
        "const value = 1;\n",
        "const value = 1;\n",
      ),
    ).toBeUndefined();
  });

  it("returns a patch from proposed to user-edited content", () => {
    const patch = createUserEditsPatch(
      "src/example.ts",
      "const value = 1;\n",
      "const value = 2;\n",
    );

    expect(patch).toContain("Index: src/example.ts");
    expect(patch).toContain("--- src/example.ts\tproposed");
    expect(patch).toContain("+++ src/example.ts\tuser-edited");
    expect(patch).toContain("-const value = 1;");
    expect(patch).toContain("+const value = 2;");
  });
});

describe("diagnoseEditSaveFailure", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
    tempDirs.length = 0;
  });

  async function makeFile(content: string): Promise<string> {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-save-failure-"),
    );
    tempDirs.push(dir);
    const filePath = path.join(dir, "file.ts");
    await fs.writeFile(filePath, content, "utf-8");
    return filePath;
  }

  it("reports an unchanged disk baseline and preserved diff snapshot", async () => {
    const filePath = await makeFile("old");

    await expect(
      diagnoseEditSaveFailure({
        absolutePath: filePath,
        baselineContent: "old",
        documentDirty: true,
        reviewState: "diff_snapshot_preserved",
      }),
    ).resolves.toEqual({
      save_failure: {
        document_dirty: true,
        disk_state: "unchanged",
        concurrent_change: false,
        review_state: "diff_snapshot_preserved",
        dirty_document_state: "unavailable",
        vscode_error_detail: "unavailable",
        retryable: true,
        retry_target: "editor_save",
      },
      next_steps: [
        expect.stringContaining("review snapshot"),
        expect.stringContaining("pre-edit disk baseline"),
      ],
    });
  });

  it("reports whether the dirty editor changed during a failed save", async () => {
    const filePath = await makeFile("old");

    await expect(
      diagnoseEditSaveFailure({
        absolutePath: filePath,
        baselineContent: "old",
        documentDirty: true,
        saveAttemptContent: "proposed content",
        currentDocumentContent: "save participant mutation",
        reviewState: "dirty_document_preserved",
      }),
    ).resolves.toMatchObject({
      save_failure: {
        dirty_document_state: "changed_after_save_attempt",
        retry_target: "editor_save",
      },
      next_steps: [
        expect.stringContaining("changed during the failed save"),
        expect.stringContaining("pre-edit disk baseline"),
      ],
    });
  });

  it("detects a concurrent disk change", async () => {
    const filePath = await makeFile("changed elsewhere");

    await expect(
      diagnoseEditSaveFailure({
        absolutePath: filePath,
        baselineContent: "old",
        documentDirty: true,
        reviewState: "dirty_document_preserved",
      }),
    ).resolves.toMatchObject({
      save_failure: {
        disk_state: "changed",
        concurrent_change: true,
        review_state: "dirty_document_preserved",
      },
      next_steps: [expect.any(String), expect.stringContaining("re-read")],
    });
  });

  it("reports a missing disk target without guessing concurrency", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-save-failure-"),
    );
    tempDirs.push(dir);

    await expect(
      diagnoseEditSaveFailure({
        absolutePath: path.join(dir, "missing.ts"),
        baselineContent: "old",
        documentDirty: true,
        reviewState: "dirty_document_preserved",
      }),
    ).resolves.toMatchObject({
      save_failure: {
        disk_state: "missing",
        concurrent_change: "unknown",
        disk_error_code: "ENOENT",
      },
    });
  });
});

describe("diagnoseEditApplyFailure", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(
      tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
    tempDirs.length = 0;
  });

  async function makeFile(content: string): Promise<string> {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-apply-failure-"),
    );
    tempDirs.push(dir);
    const filePath = path.join(dir, "file.ts");
    await fs.writeFile(filePath, content, "utf-8");
    return filePath;
  }

  it("reports an unchanged disk and matching document baseline", async () => {
    const filePath = await makeFile("baseline");

    await expect(
      diagnoseEditApplyFailure({
        absolutePath: filePath,
        baselineContent: "baseline",
        document: { getText: () => "baseline", isDirty: false },
      }),
    ).resolves.toEqual({
      apply_failure: {
        document_dirty: false,
        document_state: "matches_baseline",
        disk_state: "unchanged",
        concurrent_change: false,
        retryable: true,
      },
      next_steps: [expect.stringContaining("rejected the editor apply")],
    });
  });

  it("treats BOM and EOL-normalized editor content as matching the baseline", async () => {
    const filePath = await makeFile("\uFEFFbaseline\r\n");

    await expect(
      diagnoseEditApplyFailure({
        absolutePath: filePath,
        baselineContent: "\uFEFFbaseline\r\n",
        document: { getText: () => "baseline\n", isDirty: false },
      }),
    ).resolves.toMatchObject({
      apply_failure: {
        document_dirty: false,
        document_state: "matches_baseline",
        disk_state: "unchanged",
        concurrent_change: false,
      },
    });
  });

  it("reports concurrent disk drift and a divergent dirty document", async () => {
    const filePath = await makeFile("changed elsewhere");

    await expect(
      diagnoseEditApplyFailure({
        absolutePath: filePath,
        baselineContent: "baseline",
        document: { getText: () => "unsaved editor content", isDirty: true },
      }),
    ).resolves.toEqual({
      apply_failure: {
        document_dirty: true,
        document_state: "differs_from_baseline",
        disk_state: "changed",
        concurrent_change: true,
        retryable: true,
      },
      next_steps: [expect.stringContaining("changed on disk")],
    });
  });

  it("reports a missing file without guessing document state", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-apply-failure-"),
    );
    tempDirs.push(dir);

    await expect(
      diagnoseEditApplyFailure({
        absolutePath: path.join(dir, "missing.ts"),
        baselineContent: "baseline",
      }),
    ).resolves.toEqual({
      apply_failure: {
        document_dirty: "unavailable",
        document_state: "unavailable",
        disk_state: "missing",
        concurrent_change: "unknown",
        retryable: true,
      },
      next_steps: [expect.stringContaining("rejected the editor apply")],
    });
  });
});

describe("DiffViewProvider rollback", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    (vscode.workspace.textDocuments as unknown[]).length = 0;
  });

  it("does not save the proposed buffer when rollback application fails", async () => {
    const save = vi.fn(async () => true);
    const document = {
      uri: { scheme: "file", fsPath: "/workspace/file.ts" },
      isDirty: true,
      lineCount: 1,
      save,
    };
    (vscode.workspace.textDocuments as unknown[]).push(document);
    vi.spyOn(vscode.workspace, "applyEdit").mockResolvedValue(false);
    const provider = new DiffViewProvider(0, "failed-revert");
    Object.assign(provider, {
      absolutePath: "/workspace/file.ts",
      relPath: "file.ts",
      originalContent: "original",
      editType: "modify",
    });

    await expect(provider.revertChanges("Rejected")).resolves.toEqual({
      status: "rejected",
      path: "file.ts",
      reason: "revert_apply_failed",
      next_steps: [expect.stringContaining("preserved")],
    });
    expect(save).not.toHaveBeenCalled();
  });
});

describe("snapshotDiagnostics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    (vscode.workspace.textDocuments as unknown[]).length = 0;
  });

  function diagnosticTarget(
    cached?: vscode.Diagnostic[],
    unrelated: [vscode.Uri, vscode.Diagnostic[]][] = [],
  ) {
    const uri = vscode.Uri.file("/workspace/fresh.yaml");
    let text = "before\nuntouched";
    let version = 1;
    let errors = cached ?? [];
    const listeners = new Set<(event: vscode.DiagnosticChangeEvent) => void>();
    const document = {
      uri,
      getText: () => text,
      get version() {
        return version;
      },
    } as vscode.TextDocument;
    (vscode.workspace.textDocuments as vscode.TextDocument[]).push(document);
    vi.spyOn(vscode.languages, "getDiagnostics").mockImplementation(((
      target?: vscode.Uri,
    ) =>
      target
        ? errors
        : cached || errors.length
          ? [[uri, errors]]
          : unrelated) as typeof vscode.languages.getDiagnostics);
    vi.spyOn(vscode.languages, "onDidChangeDiagnostics").mockImplementation(
      (listener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    );
    return {
      snapshot: snapshotDiagnostics(uri.fsPath),
      expectReads(target: number, workspace: number) {
        const calls = vi.mocked(vscode.languages.getDiagnostics).mock.calls;
        expect(calls.filter((args) => !args.length)).toHaveLength(workspace);
        expect(calls.filter((args) => args.length)).toEqual(
          Array.from({ length: target }, () => [
            expect.objectContaining({ scheme: uri.scheme, fsPath: uri.fsPath }),
          ]),
        );
      },
      setText(value: string) {
        text = value;
      },
      setVersion(value: number) {
        version = value;
      },
      cache(
        entries: Array<{ line: number; message: string }>,
        severity = vscode.DiagnosticSeverity.Error,
      ) {
        errors = entries.map(
          ({ line, message }) =>
            ({
              range: { start: { line } },
              message,
              severity,
            }) as vscode.Diagnostic,
        );
      },
      diagnose(entries: Array<{ line: number; message: string }>) {
        errors = entries.map(
          ({ line, message }) =>
            ({
              range: { start: { line } },
              message,
              severity: vscode.DiagnosticSeverity.Error,
            }) as vscode.Diagnostic,
        );
        for (const listener of listeners) listener({ uris: [uri] });
      },
      listeners,
    };
  }

  it("reuses a quiet, already open document's diagnostics without waiting", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    target.cache([{ line: 1, message: "pre-existing error" }]);
    let settled = false;
    const settling = target.snapshot
      .settleBaseline(500, { reuseSettledOpenDocument: true })
      .then(() => {
        settled = true;
      });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await settling;
    target.expectReads(2, 1);
    target.snapshot.beginPostChangeObservation();
    target.setText("after\nuntouched");
    target.diagnose([
      { line: 0, message: "genuine new error" },
      { line: 1, message: "pre-existing error" },
    ]);
    const collecting = target.snapshot.collectNewErrors(500);
    await vi.advanceTimersByTimeAsync(500);
    const result = await collecting;
    expect(result).toContain("genuine new error");
    expect(result).not.toContain("pre-existing error");
  });

  it.each([
    [
      "a diagnostics event arrived",
      (target: ReturnType<typeof diagnosticTarget>) =>
        target.diagnose([{ line: 0, message: "in flight" }]),
    ],
    [
      "the document changed",
      (target: ReturnType<typeof diagnosticTarget>) => target.setVersion(2),
    ],
  ])(
    "still waits for the baseline to settle when %s since the snapshot",
    async (_label, disturb) => {
      vi.useFakeTimers();
      const target = diagnosticTarget();
      disturb(target);
      let settled = false;
      const settling = target.snapshot
        .settleBaseline(500, { reuseSettledOpenDocument: true })
        .then(() => {
          settled = true;
        });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      await settling;
      expect(settled).toBe(true);
      target.snapshot.dispose();
    },
  );

  it("captures delayed pre-edit diagnostics before replacing a newly opened file", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    target.diagnose([{ line: 0, message: "pre-existing template error" }]);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.setText("after\nuntouched");
    target.diagnose([
      { line: 0, message: "pre-existing template error" },
      { line: 0, message: "genuine new error" },
    ]);
    const collecting = target.snapshot.collectNewErrors(500);
    await vi.advanceTimersByTimeAsync(500);
    const result = await collecting;
    expect(result).toContain("genuine new error");
    expect(result).not.toContain("pre-existing template error");
    expect(result).toContain("Observed language-service error sample");
    expect(target.listeners.size).toBe(0);
  });

  it.each([false, true])(
    "settles an early partial publish before trusting the baseline (initial errors: %s)",
    async (withInitialErrors) => {
      vi.useFakeTimers();
      const target = diagnosticTarget();
      target.diagnose(
        withInitialErrors ? [{ line: 0, message: "early syntax error" }] : [],
      );
      let settled = false;
      const settling = target.snapshot.settleBaseline(500).then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(false);
      target.diagnose([{ line: 1, message: "pre-existing semantic error" }]);
      await vi.advanceTimersByTimeAsync(300);
      await settling;
      target.setText("after\nuntouched");
      target.diagnose([
        { line: 0, message: "genuine new error" },
        { line: 1, message: "pre-existing semantic error" },
      ]);
      const collecting = target.snapshot.collectNewErrors(500);
      await vi.advanceTimersByTimeAsync(500);
      expect(await collecting).toContain(
        "Observed language-service error sample",
      );
      expect(await collecting).toContain("Line 1: genuine new error");
    },
  );

  it("does not treat an open but undiagnosed document as a clean baseline", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.expectReads(3, 3);
    target.setText("after\nuntouched");
    target.diagnose([
      { line: 0, message: "error on edited line" },
      { line: 1, message: "old untouched error" },
    ]);
    const collecting = target.snapshot.collectNewErrors(25);
    await vi.advanceTimersByTimeAsync(25);
    const result = await collecting;
    expect(result).toContain("error on edited line");
    expect(result).toContain("not confirmed as introduced");
    expect(result).toContain(
      "1 error diagnostic outside the edited lines not reported",
    );
    expect(result).not.toContain("old untouched error");
  });

  it("recognizes an empty pre-edit diagnostics event as a clean baseline", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    target.diagnose([]);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.expectReads(3, 2);
    target.setText("after\nuntouched");
    target.diagnose([{ line: 1, message: "new downstream error" }]);
    const collecting = target.snapshot.collectNewErrors(500);
    await vi.advanceTimersByTimeAsync(500);
    expect(await collecting).toContain(
      "Observed language-service error sample",
    );
    expect(await collecting).toContain("Line 2: new downstream error");
  });

  it("reuses a cached clean entry without a pre-edit event", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget([]);
    await target.snapshot.settleBaseline(500, {
      reuseSettledOpenDocument: true,
    });
    target.expectReads(2, 1);
    target.snapshot.beginPostChangeObservation();
    target.setText("after\nuntouched");
    target.diagnose([{ line: 1, message: "new downstream error" }]);
    const collecting = target.snapshot.collectNewErrors(500);
    await vi.advanceTimersByTimeAsync(500);
    const result = await collecting;
    expect(result).toContain("Observed language-service error sample");
    expect(result).toContain("Line 2: new downstream error");
    expect(result).not.toContain("outside the edited lines not reported");
  });

  it.each([false, true])(
    "reuses the immediate observation but refreshes after settling (event: %s)",
    async (publish) => {
      vi.useFakeTimers();
      const target = diagnosticTarget(
        undefined,
        Array.from({ length: 5000 }, (_, i) => [
          vscode.Uri.file(`/other/${i}`),
          [],
        ]),
      );
      const settling = target.snapshot.settleBaseline(25, { immediate: true });
      target.expectReads(1, 1);
      const errors = [{ line: 0, message: "existing error" }];
      if (publish) target.diagnose(errors);
      await vi.advanceTimersByTimeAsync(25);
      await settling;
      target.expectReads(2, publish ? 1 : 2);
      target.setText("after\nuntouched");
      target.diagnose(errors);
      const collecting = target.snapshot.collectNewErrors(25);
      await vi.advanceTimersByTimeAsync(25);
      if (publish) expect(await collecting).not.toBeDefined();
      else expect(await collecting).toContain("existing error");
    },
  );

  it("checks workspace membership once while settling a cached clean target", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget([]);
    const settling = target.snapshot.settleBaseline(500);
    await vi.advanceTimersByTimeAsync(500);
    await settling;
    target.expectReads(3, 1);
    target.snapshot.dispose();
  });

  it.each([true, false])(
    "skips workspace reads for cached diagnostics (reuse: %s)",
    async (reuseSettledOpenDocument) => {
      vi.useFakeTimers();
      const target = diagnosticTarget([
        {
          range: { start: { line: 1 } },
          message: "existing warning",
          severity: vscode.DiagnosticSeverity.Warning,
        } as vscode.Diagnostic,
      ]);
      const settling = target.snapshot.settleBaseline(500, {
        reuseSettledOpenDocument,
      });
      await vi.advanceTimersByTimeAsync(500);
      await settling;
      target.expectReads(reuseSettledOpenDocument ? 2 : 3, 0);
      target.snapshot.dispose();
    },
  );

  it("treats cached warnings as evidence the target was diagnosed", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    target.cache(
      [{ line: 1, message: "now an error" }],
      vscode.DiagnosticSeverity.Warning,
    );
    await target.snapshot.settleBaseline(500, {
      reuseSettledOpenDocument: true,
    });
    target.setText("after\nuntouched");
    target.diagnose([{ line: 1, message: "now an error" }]);
    const collecting = target.snapshot.collectNewErrors(500);
    await vi.advanceTimersByTimeAsync(500);
    expect(await collecting).toContain("Line 2: now an error");
  });

  it("qualifies samples after a save-time document version change", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.snapshot.beginPostChangeObservation();
    target.setText("after\nuntouched");
    target.setVersion(2);
    target.snapshot.recordPostChangeDocumentVersion();
    target.diagnose([{ line: 0, message: "sample before save transform" }]);
    const collecting = target.snapshot.collectNewErrors(500);
    await vi.advanceTimersByTimeAsync(100);
    target.setVersion(3);
    await vi.advanceTimersByTimeAsync(400);
    const result = await collecting;
    expect(result).toContain("source version is unconfirmed");
    expect(result).toContain("sample before save transform");
    target.snapshot.dispose();
  });

  it("uses the final empty sample when an error update clears during debounce", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.snapshot.beginPostChangeObservation();
    target.setText("after\nuntouched");
    target.diagnose([{ line: 0, message: "intermediate error" }]);
    const collecting = target.snapshot.collectNewErrors(100);
    await vi.advanceTimersByTimeAsync(50);
    target.diagnose([]);
    await vi.advanceTimersByTimeAsync(100);
    expect(await collecting).toBeUndefined();
    target.snapshot.dispose();
  });

  it("keeps a clean edit quiet when no post-change diagnostic event arrives", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.snapshot.beginPostChangeObservation();
    target.setText("after\nuntouched");
    const collecting = target.snapshot.collectNewErrors(
      500,
      "before\nuntouched",
    );
    await vi.advanceTimersByTimeAsync(500);
    expect(await collecting).toBeUndefined();
    target.snapshot.dispose();
    expect(target.listeners.size).toBe(0);
  });

  it("qualifies cached errors when no post-change diagnostic event arrives", async () => {
    vi.useFakeTimers();
    const target = diagnosticTarget();
    const settling = target.snapshot.settleBaseline(25);
    await vi.advanceTimersByTimeAsync(25);
    await settling;
    target.snapshot.beginPostChangeObservation();
    target.setText("after\nuntouched");
    target.cache([{ line: 0, message: "cached old error" }]);
    const collecting = target.snapshot.collectNewErrors(
      25,
      "before\nuntouched",
    );
    await vi.advanceTimersByTimeAsync(25);
    const result = await collecting;
    expect(result).toContain("source version is unconfirmed");
    expect(result).toContain("cached old error");
    expect(result).toContain("not confirmed as introduced");
    target.snapshot.dispose();
    expect(target.listeners.size).toBe(0);
  });

  it("reports introduced target errors but excludes unrelated workspace and external errors", async () => {
    const targetPath = "/workspace/target.ts";
    const targetUri = vscode.Uri.file(targetPath);
    const workspaceUri = vscode.Uri.file("/workspace/other.ts");
    const externalUri = vscode.Uri.file("/external/other.ts");
    let targetText = "before\nuntouched";
    const document = {
      uri: targetUri,
      getText: () => targetText,
    } as vscode.TextDocument;
    (vscode.workspace.textDocuments as vscode.TextDocument[]).push(document);

    const diagnostic = (line: number, message: string) =>
      ({
        range: { start: { line } },
        message,
        severity: vscode.DiagnosticSeverity.Error,
      }) as vscode.Diagnostic;
    const targetErrors = [diagnostic(0, "introduced target error")];
    const workspaceErrors = [diagnostic(0, "unrelated workspace error")];
    const externalErrors = [diagnostic(0, "unrelated external error")];
    let changed = false;
    vi.spyOn(vscode.languages, "getDiagnostics").mockImplementation(((
      uri?: vscode.Uri,
    ) => {
      if (!uri) {
        return [
          [targetUri, changed ? targetErrors : []],
          [workspaceUri, changed ? workspaceErrors : []],
          [externalUri, changed ? externalErrors : []],
        ];
      }
      if (uri.toString() === targetUri.toString()) {
        return changed ? targetErrors : [];
      }
      if (uri.toString() === workspaceUri.toString()) {
        return workspaceErrors;
      }
      if (uri.toString() === externalUri.toString()) {
        return externalErrors;
      }
      return [];
    }) as typeof vscode.languages.getDiagnostics);

    const snapshot = snapshotDiagnostics(targetPath);
    targetText = "after\nuntouched";
    changed = true;
    const result = await snapshot.collectNewErrors(1, "before\nuntouched");

    expect(result).toContain("Line 1: introduced target error");
    expect(result).not.toContain("unrelated workspace error");
    expect(result).not.toContain("unrelated external error");
  });
});

describe("DiffViewProvider durable save lifecycle", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(
      tempDirs
        .splice(0)
        .map((dir) => fs.rm(dir, { recursive: true, force: true })),
    );
  });

  async function makeProvider(params: {
    requestId: string;
    save: () => Promise<boolean>;
    dirtyAfterSave: () => boolean;
  }): Promise<{ provider: DiffViewProvider; filePath: string }> {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-diff-save-"),
    );
    tempDirs.push(dir);
    const filePath = path.join(dir, "file.ts");
    await fs.writeFile(filePath, "old", "utf-8");
    const document = {
      uri: { scheme: "file", fsPath: filePath },
      getText: () => "approved",
      get isDirty() {
        return params.dirtyAfterSave();
      },
      save: params.save,
    };
    const provider = new DiffViewProvider(0, params.requestId);
    Object.assign(provider, {
      absolutePath: filePath,
      relPath: "file.ts",
      originalContent: "old",
      newContent: "approved",
      editType: "modify",
      activeDiffEditor: { document },
    });
    diffSnapshotHub.upsert({
      requestId: params.requestId,
      filePath: "file.ts",
      operation: "modify",
      originalContent: "old",
      proposedContent: "approved",
      outsideWorkspace: false,
      createdAt: Date.now(),
    });
    vi.spyOn(vscode.window, "showTextDocument").mockResolvedValue({} as never);
    return { provider, filePath };
  }

  it("does not apply a proposal to a non-file diff editor", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-diff-open-"),
    );
    tempDirs.push(dir);
    const filePath = path.join(dir, "file.ts");
    await fs.writeFile(filePath, "old", "utf-8");
    const provider = new DiffViewProvider(0, "non-file-diff-editor");
    vi.spyOn(vscode.Uri, "parse").mockReturnValue({
      with: () => vscode.Uri.file(filePath),
    } as unknown as vscode.Uri);
    vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined);
    Object.defineProperty(vscode.window, "visibleTextEditors", {
      configurable: true,
      value: [],
    });
    vi.spyOn(vscode.window, "showTextDocument").mockResolvedValue({
      document: {
        uri: { scheme: "agentlink-diff", fsPath: filePath },
        lineCount: 1,
      },
    } as vscode.TextEditor);
    const applyEdit = vi.spyOn(vscode.workspace, "applyEdit");

    await expect(
      provider.open(filePath, "file.ts", "proposed"),
    ).rejects.toThrow("Review editor does not match the target file");
    expect(applyEdit).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath, "utf-8")).toBe("old");
  });

  it("preserves a newly created file when its review buffer changes during diagnostic preparation", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-diff-open-"),
    );
    tempDirs.push(dir);
    const filePath = path.join(dir, "new.ts");
    let text = "";
    const document = {
      uri: vscode.Uri.file(filePath),
      version: 1,
      lineCount: 1,
      getText: () => text,
    };
    const provider = new DiffViewProvider(1, "concurrent-review-edit");
    vi.spyOn(vscode.Uri, "parse").mockReturnValue({
      with: () => vscode.Uri.file(filePath),
    } as unknown as vscode.Uri);
    vi.spyOn(vscode.commands, "executeCommand").mockResolvedValue(undefined);
    Object.defineProperty(vscode.window, "visibleTextEditors", {
      configurable: true,
      value: [{ document }],
    });
    vi.spyOn(vscode.languages, "getDiagnostics").mockReturnValue([]);
    vi.spyOn(vscode.languages, "onDidChangeDiagnostics").mockImplementation(
      () => {
        document.version++;
        text = "user edit";
        return { dispose: vi.fn() };
      },
    );
    const applyEdit = vi.spyOn(vscode.workspace, "applyEdit");

    await expect(provider.open(filePath, "new.ts", "proposal")).rejects.toThrow(
      "Review document changed while preparing diagnostics",
    );
    // open() needs only the initial workspace scan and the final refresh.
    const reads = vi.mocked(vscode.languages.getDiagnostics).mock.calls;
    expect(reads.filter((args) => !args.length)).toHaveLength(2);
    expect(applyEdit).not.toHaveBeenCalled();
    expect(document.getText()).toBe("user edit");
    expect(await fs.readFile(filePath, "utf-8")).toBe("");
  });

  it("forwards disproportionate save warnings and line counts through the review provider", async () => {
    const baseline = Array.from({ length: 30 }, (_, i) => `value${i}\n`).join(
      "",
    );
    const approved = baseline.replace("value0\n", "changed0\n");
    const formatted = approved.replace(/\n/g, ";\n");
    let text = approved;
    let dirty = true;
    let filePath = "";
    const { provider, filePath: target } = await makeProvider({
      requestId: "disproportionate-formatting",
      save: async () => {
        text = formatted;
        await fs.writeFile(filePath, formatted, "utf-8");
        dirty = false;
        return true;
      },
      dirtyAfterSave: () => dirty,
    });
    filePath = target;
    await fs.writeFile(filePath, baseline, "utf-8");
    Object.assign(provider, {
      originalContent: baseline,
      newContent: approved,
    });
    const editor = (
      provider as unknown as { activeDiffEditor: vscode.TextEditor }
    ).activeDiffEditor;
    Object.assign(editor.document, { getText: () => text });

    const result = await provider.saveChanges();

    expect(result).toMatchObject({
      status: "accepted",
      reviewed_changed_lines: { added: 1, removed: 1 },
      format_on_save_changed_lines: { added: 30, removed: 30 },
      format_on_save_exceeds_proposal: true,
      durability: {
        status: "durable",
        outcome: "transformed",
        requires_reread: true,
      },
    });
    expect(result.warnings?.join(" ")).toContain("more than 10 times");
    expect(await fs.readFile(filePath, "utf-8")).toBe(formatted);
    expect(diffSnapshotHub.get("disproportionate-formatting")).toBeUndefined();

    // The approved pre-transform text is restorable through write_file.
    expect(result.approved_proposal_file).toEqual(expect.any(String));
    expect(result.hint).toContain(
      `restore_file=${JSON.stringify(result.approved_proposal_file)}`,
    );
    expect(result.hint).toContain(
      `expected_content_hash=${result.durability?.final_content_hash}`,
    );
    const { readApprovedProposal } =
      await import("../util/approvedProposalArtifacts.js");
    await expect(
      readApprovedProposal(result.approved_proposal_file!, filePath),
    ).resolves.toEqual({ ok: true, content: approved });
  });

  it("does not save a closed review document", async () => {
    const requestId = "closed-review-document";
    const save = vi.fn(async () => true);
    const { provider, filePath } = await makeProvider({
      requestId,
      save,
      dirtyAfterSave: () => true,
    });
    const editor = (
      provider as unknown as { activeDiffEditor: vscode.TextEditor }
    ).activeDiffEditor;
    Object.assign(editor.document, { isClosed: true });

    const result = await provider.saveChanges();

    expect(result).toMatchObject({
      status: "error",
      reason: "document_target_mismatch",
    });
    expect(save).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath, "utf-8")).toBe("old");
    expect(diffSnapshotHub.get(requestId)).toBeDefined();
    diffSnapshotHub.remove(requestId);
  });

  it("retains the pending diff snapshot when the editor save fails", async () => {
    let dirty = true;
    const requestId = "save-failed-snapshot";
    const { provider } = await makeProvider({
      requestId,
      save: async () => false,
      dirtyAfterSave: () => dirty,
    });

    const result = await provider.saveChanges();

    expect(result).toMatchObject({ status: "error", reason: "save_failed" });
    expect(dirty).toBe(true);
    expect(diffSnapshotHub.get(requestId)).toBeDefined();
    diffSnapshotHub.remove(requestId);
  });

  it("clears the pending snapshot after save when disk verification fails", async () => {
    let dirty = true;
    const requestId = "verification-failed-snapshot";
    let filePath = "";
    const created = await makeProvider({
      requestId,
      save: async () => {
        await fs.writeFile(filePath, "different disk content", "utf-8");
        dirty = false;
        return true;
      },
      dirtyAfterSave: () => dirty,
    });
    filePath = created.filePath;

    const result = await created.provider.saveChanges();

    expect(result).toMatchObject({
      status: "error",
      reason: "editor_disk_diverged",
      durability: { status: "failed", outcome: "diverged" },
    });
    expect(diffSnapshotHub.get(requestId)).toBeUndefined();
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(
      expect.objectContaining({ fsPath: filePath }),
      expect.objectContaining({ preview: false, preserveFocus: true }),
    );
  });
});

describe("withFileLock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("acquires lock, runs fn, and returns its value", async () => {
    const result = await withFileLock(uniquePath(), async () => "hello");
    expect(result).toBe("hello");
  });

  it("forwards non-string return types", async () => {
    const result = await withFileLock(uniquePath(), async () => 42);
    expect(result).toBe(42);
  });

  it("serializes concurrent locks on the same path", async () => {
    const path = uniquePath();
    const order: number[] = [];

    const p1 = withFileLock(path, async () => {
      await new Promise((r) => setTimeout(r, 50));
      order.push(1);
    });
    const p2 = withFileLock(path, async () => {
      order.push(2);
    });

    await Promise.all([p1, p2]);
    expect(order).toEqual([1, 2]);
  });

  it("does not block different paths", async () => {
    const order: number[] = [];

    const p1 = withFileLock(uniquePath(), async () => {
      await new Promise((r) => setTimeout(r, 50));
      order.push(1);
    });
    const p2 = withFileLock(uniquePath(), async () => {
      order.push(2);
    });

    await Promise.all([p1, p2]);
    // p2 should complete before p1 since they're on different paths
    expect(order).toEqual([2, 1]);
  });

  it("releases lock after fn throws", async () => {
    const path = uniquePath();

    // First call throws
    await expect(
      withFileLock(path, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    // Second call should succeed (not deadlocked)
    const result = await withFileLock(path, async () => "recovered");
    expect(result).toBe("recovered");
  });

  it("does not let a timed-out waiter unblock later callers", async () => {
    vi.useFakeTimers();
    const path = uniquePath();
    let resolveA!: () => void;
    let enteredC = false;
    const lockA = withFileLock(
      path,
      () =>
        new Promise<void>((resolve) => {
          resolveA = resolve;
        }),
    );
    const lockB = withFileLock(path, async () => "B");
    const expectB = expect(lockB).rejects.toThrow("Lock timeout");

    await vi.advanceTimersByTimeAsync(30_000);
    const lockC = withFileLock(path, async () => {
      enteredC = true;
      return "C";
    });

    await vi.advanceTimersByTimeAsync(31_000);
    await expectB;
    expect(enteredC).toBe(false);

    resolveA();
    await vi.advanceTimersByTimeAsync(1);
    await expect(lockA).resolves.toBeUndefined();
    await expect(lockC).resolves.toBe("C");
  });
});
