import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureDocumentState,
  commitAndVerifyEdit,
  documentChangedSince,
  documentTextMatchesDisk,
} from "./editDurability.js";

import { workHistoryRegistry } from "../agent/WorkHistoryRegistry.js";

describe("documentTextMatchesDisk", () => {
  it("matches identical text and ignores a UTF-8 BOM on disk", () => {
    expect(documentTextMatchesDisk("a\nb", "a\nb")).toBe(true);
    expect(documentTextMatchesDisk("a\nb", "\uFEFFa\nb")).toBe(true);
  });

  it("treats a line-ending-only change on disk as out of date", () => {
    // A copy VS Code has not reloaded after a CRLF to LF conversion would
    // still raise the save conflict dialog.
    expect(documentTextMatchesDisk("a\r\nb\r\n", "a\nb\n")).toBe(false);
    expect(documentTextMatchesDisk("a\nb\n", "a\r\nb\r\n")).toBe(false);
  });

  it("accepts VS Code's normalized copy of a mixed line-ending file", () => {
    expect(documentTextMatchesDisk("a\nb\nc", "a\r\nb\nc")).toBe(true);
    expect(documentTextMatchesDisk("a\nb\nX", "a\r\nb\nc")).toBe(false);
  });
});

describe("documentChangedSince", () => {
  const target = path.join(os.tmpdir(), "agentlink-doc-state.ts");
  const makeDoc = (overrides: Partial<Record<string, unknown>> = {}) => {
    const doc = {
      uri: vscode.Uri.file(target),
      isClosed: false,
      isDirty: false,
      version: 1,
      text: "same",
      getText() {
        return this.text;
      },
      ...overrides,
    };
    return doc;
  };

  it("ignores a version bump that leaves text and dirty state unchanged", () => {
    const doc = makeDoc();
    const snapshot = captureDocumentState(
      doc as unknown as vscode.TextDocument,
    );
    doc.version = 3;
    expect(
      documentChangedSince(
        doc as unknown as vscode.TextDocument,
        target,
        snapshot,
      ),
    ).toBe(false);
  });

  it.each([
    ["text", (doc: ReturnType<typeof makeDoc>) => (doc.text = "edited")],
    ["dirty state", (doc: ReturnType<typeof makeDoc>) => (doc.isDirty = true)],
  ])("reports a version bump that changes %s", (_label, mutate) => {
    const doc = makeDoc();
    const snapshot = captureDocumentState(
      doc as unknown as vscode.TextDocument,
    );
    doc.version = 2;
    mutate(doc);
    expect(
      documentChangedSince(
        doc as unknown as vscode.TextDocument,
        target,
        snapshot,
      ),
    ).toBe(true);
  });

  it("reports a closed document even without a version change", () => {
    const doc = makeDoc();
    const snapshot = captureDocumentState(
      doc as unknown as vscode.TextDocument,
    );
    doc.isClosed = true;
    expect(
      documentChangedSince(
        doc as unknown as vscode.TextDocument,
        target,
        snapshot,
      ),
    ).toBe(true);
  });
});

interface MutableDocument {
  uri: vscode.Uri;
  isDirty: boolean;
  content: string;
  getText(): string;
  positionAt(offset: number): vscode.Position;
  save(): Promise<boolean>;
}

const tempDirs: string[] = [];

async function makeFile(
  name: string,
  content: string,
): Promise<{ absolutePath: string; relativePath: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agentlink-durability-"));
  tempDirs.push(dir);
  const absolutePath = path.join(dir, name);
  await fs.writeFile(absolutePath, content, "utf-8");
  return { absolutePath, relativePath: name };
}

function makeDocument(
  absolutePath: string,
  content: string,
  options?: {
    dirty?: boolean;
    save?: (document: MutableDocument) => Promise<boolean>;
  },
): MutableDocument {
  const document: MutableDocument = {
    uri: vscode.Uri.file(absolutePath),
    isDirty: options?.dirty ?? true,
    content,
    getText() {
      return this.content;
    },
    positionAt(offset) {
      return new vscode.Position(0, offset);
    },
    async save() {
      if (options?.save) return options.save(this);
      await fs.writeFile(absolutePath, this.content, "utf-8");
      this.isDirty = false;
      return true;
    },
  };
  return document;
}

function request(
  document: MutableDocument,
  absolutePath: string,
  relativePath: string,
  baselineContent: string,
) {
  return {
    document: document as unknown as vscode.TextDocument,
    absolutePath,
    relativePath,
    baselineExists: true,
    baselineContent,
    approvedContent: document.content,
    reviewState: "dirty_document_preserved" as const,
  };
}

describe("commitAndVerifyEdit", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(vscode.window, "activeTextEditor", {
      configurable: true,
      value: undefined,
      writable: true,
    });
    vi.spyOn(vscode.workspace, "applyEdit").mockImplementation(async (edit) => {
      const entries = edit.entries();
      const uri = entries[0]?.[0];
      const replacement = entries[0]?.[1][0]?.newText;
      const document = (
        vscode.workspace.textDocuments as unknown as MutableDocument[]
      ).find((candidate) => candidate.uri.fsPath === uri?.fsPath);
      if (!document || replacement === undefined) return false;
      document.content = replacement;
      document.isDirty = true;
      return true;
    });
  });

  afterEach(async () => {
    await Promise.all(
      tempDirs.splice(0).map((dir) =>
        fs.rm(dir, {
          recursive: true,
          force: true,
        }),
      ),
    );
  });

  it("rejects a stale document whose backing path differs from the target", async () => {
    const target = await makeFile("target.ts", "target baseline");
    const stale = await makeFile("stale.ts", "stale baseline");
    const document = makeDocument(stale.absolutePath, "approved", {
      save: async (doc) => {
        await fs.writeFile(stale.absolutePath, doc.content, "utf-8");
        doc.isDirty = false;
        return true;
      },
    });
    const save = vi.spyOn(document, "save");

    const result = await commitAndVerifyEdit(
      request(
        document,
        target.absolutePath,
        target.relativePath,
        "target baseline",
      ),
    );

    expect(save).not.toHaveBeenCalled();
    expect(await fs.readFile(target.absolutePath, "utf-8")).toBe(
      "target baseline",
    );
    expect(result).toMatchObject({
      status: "error",
      reason: "document_target_mismatch",
      durability: {
        status: "failed",
        outcome: "unverifiable",
        disk_changed: false,
      },
    });
  });

  it("rejects a non-file review document even when its fsPath matches", async () => {
    const target = await makeFile("target.ts", "target baseline");
    const document = makeDocument(target.absolutePath, "approved");
    document.uri = {
      ...document.uri,
      scheme: "agentlink-diff",
    } as vscode.Uri;

    const result = await commitAndVerifyEdit(
      request(
        document,
        target.absolutePath,
        target.relativePath,
        "target baseline",
      ),
    );

    expect(result).toMatchObject({
      status: "error",
      reason: "document_target_mismatch",
      durability: { status: "failed", outcome: "unverifiable" },
    });
  });

  it.each([
    [new Error("Formatter unavailable"), "Formatter unavailable"],
    ["Save cancelled by provider", "Save cancelled by provider"],
    [
      new Error(
        "aws_secret_access_key=synthetic-value private_key=synthetic-private",
      ),
      "aws_secret_access_key=[REDACTED] private_key=[REDACTED]",
    ],
    [
      new Error(
        "Cookie: session=synthetic-session; other=synthetic-other\nSet-Cookie: session=synthetic-session; HttpOnly",
      ),
      "Cookie: [REDACTED] Set-Cookie: [REDACTED]",
    ],
    [
      new Error('Authorization: "Bearer synthetic-private-token"'),
      "Authorization: [REDACTED]",
    ],
    [
      new Error("formatter: " + "x".repeat(1000)),
      ("formatter: " + "x".repeat(1000)).slice(0, 500),
    ],
    [
      new Error(
        'password="synthetic private value" api_key=synthetic-key Authorization: Bearer synthetic-token',
      ),
      "password=[REDACTED] api_key=[REDACTED] Authorization: [REDACTED]",
    ],
    [
      new Error(
        "Cannot save https://user:synthetic-password@example.com/path\nTry again",
      ),
      "Cannot save https://[REDACTED]@example.com/path Try again",
    ],
  ])(
    "retains bounded sanitised save exception details",
    async (exception, message) => {
      const target = await makeFile("example.ts", "old");
      const document = makeDocument(target.absolutePath, "new", {
        save: async () => {
          throw exception;
        },
      });
      const result = await commitAndVerifyEdit(
        request(document, target.absolutePath, target.relativePath, "old"),
      );
      expect(result).toMatchObject({
        status: "error",
        reason: "save_failed",
        save_failure: {
          save_outcome: "exception",
          vscode_error_detail: "available",
          vscode_error_message: message,
          document_dirty: true,
          disk_state: "unchanged",
        },
      });
      expect(await fs.readFile(target.absolutePath, "utf-8")).toBe("old");
      expect(document.content).toBe("new");
      expect(result.next_steps?.join(" ")).not.toContain("returned false");
      expect(result).not.toHaveProperty("format_on_save");
      expect(result).not.toHaveProperty("format_on_save_reverted_proposal");
      expect(result).not.toHaveProperty("format_on_save_edits");
    },
  );

  it("distinguishes save false from an exception without inventing details", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new", {
      save: async () => false,
    });
    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );
    expect(result).toMatchObject({
      status: "error",
      reason: "save_failed",
      durability: {
        status: "failed",
        outcome: "diverged",
        disk_changed: false,
        requires_reread: true,
      },
      save_failure: {
        save_outcome: "returned_false",
        vscode_error_detail: "unavailable",
        document_dirty: true,
        disk_state: "unchanged",
        dirty_document_state: "matches_save_attempt",
        retry_target: "editor_save",
      },
    });
    expect(result.save_failure).not.toHaveProperty("vscode_error_message");
    expect(result).not.toHaveProperty("format_on_save");
    expect(result).not.toHaveProperty("format_on_save_reverted_proposal");
    expect(result).not.toHaveProperty("format_on_save_edits");
    expect(result).not.toHaveProperty("hint");
    expect(await fs.readFile(target.absolutePath, "utf-8")).toBe("old");
    expect(document.getText()).toBe("new");
    expect(document.isDirty).toBe(true);
  });

  it("records a thrown non-message value as an exception with unavailable detail", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new", {
      save: async () => {
        throw undefined;
      },
    });
    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );
    expect(result.save_failure).toMatchObject({
      save_outcome: "exception",
      vscode_error_detail: "unavailable",
    });
    expect(result.save_failure).not.toHaveProperty("vscode_error_message");
    expect(result.next_steps?.join(" ")).not.toContain("returned false");
  });

  it("records the saved, formatted content in the running tool call's work history", async () => {
    const target = await makeFile("formatted.ts", "const a=1\n");
    const document = makeDocument(target.absolutePath, "const a=2\n", {
      save: async (doc) => {
        // A format-on-save participant rewrites the approved content.
        doc.content = "const a = 2;\n";
        await fs.writeFile(target.absolutePath, doc.content, "utf-8");
        doc.isDirty = false;
        return true;
      },
    });
    const sessionId = `work-history-${Date.now()}`;
    try {
      await workHistoryRegistry.runWithCapture(
        { sessionId, toolCallId: "call-1", toolName: "apply_diff" },
        () =>
          commitAndVerifyEdit(
            request(
              document,
              target.absolutePath,
              target.relativePath,
              "const a=1\n",
            ),
          ),
      );
      // Saves outside a captured tool call are not attributed to the session.
      const outside = makeDocument(target.absolutePath, "outside\n");
      await commitAndVerifyEdit(
        request(
          outside,
          target.absolutePath,
          target.relativePath,
          "const a = 2;\n",
        ),
      );
      await fs.writeFile(target.absolutePath, "const a = 2;\n", "utf-8");

      const summary = await workHistoryRegistry.freeze(sessionId, {
        id: "summary-1",
      });
      const [file] = summary?.sinceSummary.files ?? [];
      expect(file).toMatchObject({
        path: "formatted.ts",
        operation: "modified",
        editCount: 1,
        diskCheck: "matches",
      });
      expect(file?.segments).toHaveLength(1);
      expect(file?.segments[0]).toMatchObject({
        added: 1,
        removed: 1,
        formatted: true,
      });
      expect(file?.segments[0]?.hunks?.[0]?.lines).toEqual([
        "-const a=1",
        "+const a = 2;",
      ]);
    } finally {
      workHistoryRegistry.dispose(sessionId);
    }
  });

  it("does not record a save that fails verification", async () => {
    const target = await makeFile("failed.ts", "old");
    const document = makeDocument(target.absolutePath, "new", {
      save: async () => false,
    });
    const sessionId = `work-history-failed-${Date.now()}`;
    try {
      const result = await workHistoryRegistry.runWithCapture(
        { sessionId, toolName: "write_file" },
        () =>
          commitAndVerifyEdit(
            request(document, target.absolutePath, target.relativePath, "old"),
          ),
      );
      expect(result.status).toBe("error");
      expect(
        await workHistoryRegistry.freeze(sessionId, { id: "summary" }),
      ).toBeUndefined();
    } finally {
      workHistoryRegistry.dispose(sessionId);
    }
  });

  it("uses the normal document save and verifies exact disk content", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new");
    const save = vi.spyOn(document, "save");

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(save).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      status: "accepted",
      finalContent: "new",
      durability: {
        status: "durable",
        outcome: "exact",
        disk_changed: true,
      },
    });
  });

  it("recovers when format-on-save corrupts valid YAML", async () => {
    const target = await makeFile("workflow.yml", "name: old\n");
    const approved = "name: CI\non:\n  push:\n";
    const corrupted = "name: CI\non:\n  push: [\n";
    const document = makeDocument(target.absolutePath, approved, {
      save: async (doc) => {
        doc.content = corrupted;
        await fs.writeFile(target.absolutePath, corrupted, "utf-8");
        doc.isDirty = false;
        return true;
      },
    });
    (vscode.workspace.textDocuments as unknown as MutableDocument[]).push(
      document,
    );
    vi.spyOn(vscode.workspace, "applyEdit").mockImplementationOnce(async () => {
      document.content = approved;
      document.isDirty = true;
      return true;
    });
    const editor = {
      document: document as unknown as vscode.TextDocument,
      viewColumn: vscode.ViewColumn.One,
    } as vscode.TextEditor;
    vi.spyOn(vscode.window, "showTextDocument").mockImplementation(async () => {
      Object.assign(vscode.window, { activeTextEditor: editor });
      return editor;
    });
    vi.spyOn(vscode.commands, "executeCommand").mockImplementation(
      async (name) => {
        expect(name).toBe("workbench.action.files.saveWithoutFormatting");
        await fs.writeFile(target.absolutePath, document.content, "utf-8");
        document.isDirty = false;
        return undefined;
      },
    );

    const result = await commitAndVerifyEdit(
      request(
        document,
        target.absolutePath,
        target.relativePath,
        "name: old\n",
      ),
    );

    expect(result).toMatchObject({
      status: "accepted",
      finalContent: approved,
      durability: { status: "durable", outcome: "exact" },
    });
    expect(await fs.readFile(target.absolutePath, "utf-8")).toBe(approved);
  });

  it("fails closed when corrupted structured content cannot be restored", async () => {
    const target = await makeFile("workflow.yml", "name: old\n");
    const approved = "name: CI\non:\n  push:\n";
    const corrupted = "name: CI\non:\n  push: [\n";
    const document = makeDocument(target.absolutePath, approved, {
      save: async (doc) => {
        doc.content = corrupted;
        await fs.writeFile(target.absolutePath, corrupted, "utf-8");
        doc.isDirty = false;
        return true;
      },
    });
    (vscode.workspace.textDocuments as unknown as MutableDocument[]).push(
      document,
    );
    vi.spyOn(vscode.workspace, "applyEdit").mockResolvedValueOnce(false);

    const result = await commitAndVerifyEdit(
      request(
        document,
        target.absolutePath,
        target.relativePath,
        "name: old\n",
      ),
    );

    expect(result).toMatchObject({
      status: "error",
      reason: "transformed_content_invalid",
      finalContent: corrupted,
      durability: { status: "failed", outcome: "transformed" },
    });
  });

  it("accepts and reports an ordinary save transformation", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "const value={a:1}", {
      save: async (doc) => {
        doc.content = "const value = { a: 1 };\n";
        await fs.writeFile(target.absolutePath, doc.content, "utf-8");
        doc.isDirty = false;
        return true;
      },
    });

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(result).toMatchObject({
      status: "accepted",
      format_on_save: true,
      durability: { status: "durable", outcome: "transformed" },
    });
    expect(result.format_on_save_edits).toContain("const value = { a: 1 }");
  });

  it("keeps the Markdown proposal when formatting exceeds the edit but not the warning threshold", async () => {
    const baseline = "# Old\n\nBody\n";
    const approved = "# New\n\nBody\n";
    const target = await makeFile("example.md", baseline);
    const document = makeDocument(target.absolutePath, approved, {
      save: async (doc) => {
        doc.content = "New\n===\n\n**Body**\n";
        await fs.writeFile(target.absolutePath, doc.content, "utf-8");
        doc.isDirty = false;
        return true;
      },
    });
    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, baseline),
    );
    expect(result.status).toBe("accepted");
    expect(result.format_on_save_exceeds_proposal).toBeUndefined();
    expect(result.hint).toContain("restore_file=");
    expect(await fs.readFile(result.approved_proposal_file!, "utf-8")).toBe(
      approved,
    );
  });

  it("fails when a save restores the baseline", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new", {
      save: async (doc) => {
        doc.content = "old";
        await fs.writeFile(target.absolutePath, "old", "utf-8");
        doc.isDirty = false;
        return true;
      },
    });

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(result).toMatchObject({
      status: "error",
      reason: "save_reverted_edit",
      durability: { status: "failed", outcome: "reverted" },
      format_on_save: true,
      format_on_save_reverted_proposal: true,
      format_on_save_edits: expect.stringContaining("+old"),
    });
    expect(result.hint).toContain("A save participant restored");
  });

  it("fails when editor and disk diverge after save", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new", {
      save: async (doc) => {
        await fs.writeFile(target.absolutePath, "different", "utf-8");
        doc.isDirty = false;
        return true;
      },
    });

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(result).toMatchObject({
      status: "error",
      reason: "editor_disk_diverged",
      durability: { status: "failed", outcome: "diverged" },
    });
  });

  it("reports a missing post-save file as unverifiable", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new", {
      save: async (doc) => {
        await fs.unlink(target.absolutePath);
        doc.isDirty = false;
        return true;
      },
    });

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(result).toMatchObject({
      status: "error",
      reason: "post_save_file_missing",
      durability: {
        status: "failed",
        outcome: "unverifiable",
        final_exists: false,
        error_code: "ENOENT",
      },
    });
  });

  it("uses requested save-without-formatting for ordinary files", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new");
    const editor = {
      document: document as unknown as vscode.TextDocument,
      viewColumn: vscode.ViewColumn.One,
    } as vscode.TextEditor;
    vi.spyOn(vscode.window, "showTextDocument").mockImplementation(async () => {
      Object.assign(vscode.window, { activeTextEditor: editor });
      return editor;
    });
    const command = vi
      .spyOn(vscode.commands, "executeCommand")
      .mockImplementation(async () => {
        await fs.writeFile(target.absolutePath, document.content, "utf-8");
        document.isDirty = false;
        return undefined;
      });

    const result = await commitAndVerifyEdit({
      ...request(document, target.absolutePath, target.relativePath, "old"),
      saveWithoutFormatting: true,
    });

    expect(command).toHaveBeenCalledWith(
      "workbench.action.files.saveWithoutFormatting",
    );
    expect(result).toMatchObject({
      status: "accepted",
      durability: { status: "durable", policy: "preserve_exact" },
    });
  });

  it.each([
    ["exact", "new", "accepted"],
    ["transformed", "formatted new", "error"],
    ["unchanged", undefined, "error"],
  ] as const)(
    "verifies a preserving save completing during editor restoration (%s)",
    async (_label, savedContent, expectedStatus) => {
      const target = await makeFile("example.ts", "old");
      const document = makeDocument(target.absolutePath, "new");
      const normalSave = vi.spyOn(document, "save");
      const previous = {
        document: makeDocument(
          path.join(path.dirname(target.absolutePath), "other.ts"),
          "other",
        ),
        viewColumn: vscode.ViewColumn.Two,
      } as unknown as vscode.TextEditor;
      const editor = { document } as unknown as vscode.TextEditor;
      Object.assign(vscode.window, { activeTextEditor: previous });
      vi.spyOn(vscode.window, "showTextDocument").mockImplementation(
        async (shownDocument) => {
          const shown =
            (shownDocument as unknown) === document ? editor : previous;
          if (shown === previous && savedContent !== undefined) {
            await fs.writeFile(target.absolutePath, savedContent, "utf-8");
            document.content = savedContent;
            document.isDirty = false;
          }
          Object.assign(vscode.window, { activeTextEditor: shown });
          return shown;
        },
      );
      const command = vi
        .spyOn(vscode.commands, "executeCommand")
        .mockResolvedValue(undefined);

      const result = await commitAndVerifyEdit({
        ...request(document, target.absolutePath, target.relativePath, "old"),
        saveWithoutFormatting: true,
      });

      expect(result.status).toBe(expectedStatus);
      expect(normalSave).not.toHaveBeenCalled();
      expect(command).toHaveBeenCalledExactlyOnceWith(
        "workbench.action.files.saveWithoutFormatting",
      );
      expect(vscode.window.activeTextEditor).toBe(previous);
      expect(await fs.readFile(target.absolutePath, "utf-8")).toBe(
        savedContent ?? "old",
      );
      if (savedContent === "new") {
        expect(result).toMatchObject({
          finalContent: "new",
          durability: { status: "durable", outcome: "exact" },
        });
      } else {
        expect(result.durability?.status).toBe("failed");
      }
    },
  );

  it.each([false, true])(
    "preserves sidebar focus while saving and restoring the previous editor (save fails: %s)",
    async (saveFails) => {
      const target = await makeFile("example.ts", "old");
      const document = makeDocument(target.absolutePath, "new");
      const previous = {
        document: makeDocument(
          path.join(path.dirname(target.absolutePath), "other.ts"),
          "other",
        ),
        viewColumn: vscode.ViewColumn.Two,
      } as unknown as vscode.TextEditor;
      const editor = {
        document,
        viewColumn: vscode.ViewColumn.One,
      } as unknown as vscode.TextEditor;
      Object.assign(vscode.window, { activeTextEditor: previous });
      let keyboardFocus = "chat";
      const show = vi
        .spyOn(vscode.window, "showTextDocument")
        .mockImplementation(async (shownDocument, options) => {
          if (!(options as vscode.TextDocumentShowOptions)?.preserveFocus) {
            keyboardFocus = "editor";
          }
          const shown =
            (shownDocument as unknown) === document ? editor : previous;
          Object.assign(vscode.window, { activeTextEditor: shown });
          return shown;
        });
      vi.spyOn(vscode.commands, "executeCommand").mockImplementation(
        async () => {
          expect(vscode.window.activeTextEditor).toBe(editor);
          expect(keyboardFocus).toBe("chat");
          if (saveFails) throw new Error("save failed");
          await fs.writeFile(target.absolutePath, document.content, "utf-8");
          document.isDirty = false;
        },
      );

      const result = await commitAndVerifyEdit({
        ...request(document, target.absolutePath, target.relativePath, "old"),
        saveWithoutFormatting: true,
      });

      expect(result.status).toBe(saveFails ? "error" : "accepted");
      expect(show).toHaveBeenNthCalledWith(1, document, {
        preview: false,
        preserveFocus: true,
      });
      expect(show).toHaveBeenNthCalledWith(2, previous.document, {
        preview: false,
        preserveFocus: true,
        viewColumn: vscode.ViewColumn.Two,
      });
      expect(vscode.window.activeTextEditor).toBe(previous);
      expect(keyboardFocus).toBe("chat");
    },
  );

  it.each([
    [vscode.ViewColumn.Two, false, true],
    [vscode.ViewColumn.Two, true, false],
    [vscode.ViewColumn.One, false, false],
  ])(
    "keeps saved files out of a non-primary active group (column %s, already open: %s)",
    async (activeColumn, alreadyOpen, expectClose) => {
      const target = await makeFile("example.ts", "old");
      const document = makeDocument(target.absolutePath, "new");
      const targetTab = {
        input: new vscode.TabInputText(document.uri),
        isDirty: false,
      };
      const activeGroup = {
        viewColumn: activeColumn,
        tabs: alreadyOpen ? [targetTab] : [],
      };
      const close = vi.fn(async () => true);
      const originalTabGroups = vscode.window.tabGroups;
      Object.assign(vscode.window, {
        tabGroups: {
          get activeTabGroup() {
            return activeGroup;
          },
          all: [activeGroup],
          close,
        },
      });
      vi.spyOn(vscode.window, "showTextDocument").mockImplementation(
        async () => {
          if (!activeGroup.tabs.includes(targetTab)) {
            activeGroup.tabs.push(targetTab);
          }
          const editor = {
            document,
            viewColumn: activeColumn,
          } as unknown as vscode.TextEditor;
          Object.assign(vscode.window, { activeTextEditor: editor });
          return editor;
        },
      );
      vi.spyOn(vscode.commands, "executeCommand").mockImplementation(
        async () => {
          await fs.writeFile(target.absolutePath, document.content, "utf-8");
          document.isDirty = false;
        },
      );

      try {
        const result = await commitAndVerifyEdit({
          ...request(document, target.absolutePath, target.relativePath, "old"),
          saveWithoutFormatting: true,
        });

        expect(result.status).toBe("accepted");
        if (expectClose) {
          expect(close).toHaveBeenCalledWith(targetTab, true);
        } else {
          expect(close).not.toHaveBeenCalled();
        }
      } finally {
        Object.assign(vscode.window, { tabGroups: originalTabGroups });
      }
    },
  );

  it.each([
    [false, true],
    [true, false],
  ])(
    "closes a tab an auto-approved exact save opened (already open: %s)",
    async (alreadyOpen, expectClose) => {
      const target = await makeFile("example.ts", "old");
      const document = makeDocument(target.absolutePath, "new");
      const targetTab = {
        input: new vscode.TabInputText(document.uri),
        isDirty: false,
      };
      const primaryGroup = {
        viewColumn: vscode.ViewColumn.One,
        tabs: alreadyOpen ? [targetTab] : ([] as (typeof targetTab)[]),
      };
      const close = vi.fn(async () => true);
      const originalTabGroups = vscode.window.tabGroups;
      Object.assign(vscode.window, {
        tabGroups: {
          get activeTabGroup() {
            return primaryGroup;
          },
          all: [primaryGroup],
          close,
        },
      });
      vi.spyOn(vscode.window, "showTextDocument").mockImplementation(
        async () => {
          if (!primaryGroup.tabs.includes(targetTab)) {
            primaryGroup.tabs.push(targetTab);
          }
          const editor = {
            document,
            viewColumn: vscode.ViewColumn.One,
          } as unknown as vscode.TextEditor;
          Object.assign(vscode.window, { activeTextEditor: editor });
          return editor;
        },
      );
      vi.spyOn(vscode.commands, "executeCommand").mockImplementation(
        async () => {
          await fs.writeFile(target.absolutePath, document.content, "utf-8");
          document.isDirty = false;
        },
      );

      try {
        const result = await commitAndVerifyEdit({
          ...request(document, target.absolutePath, target.relativePath, "old"),
          saveWithoutFormatting: true,
          autoApproved: true,
        });

        expect(result.status).toBe("accepted");
        if (expectClose) {
          expect(close).toHaveBeenCalledWith(targetTab, true);
        } else {
          expect(close).not.toHaveBeenCalled();
        }
      } finally {
        Object.assign(vscode.window, { tabGroups: originalTabGroups });
      }
    },
  );

  it("does not save another editor when a focus-preserving open leaves it active", async () => {
    const target = await makeFile("example.ts", "old");
    const document = makeDocument(target.absolutePath, "new");
    vi.spyOn(vscode.window, "showTextDocument").mockResolvedValue({
      document,
    } as unknown as vscode.TextEditor);
    const command = vi.spyOn(vscode.commands, "executeCommand");
    const normalSave = vi.spyOn(document, "save");

    const result = await commitAndVerifyEdit({
      ...request(document, target.absolutePath, target.relativePath, "old"),
      saveWithoutFormatting: true,
    });

    expect(command).not.toHaveBeenCalled();
    expect(normalSave).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: "error",
      reason: "preserving_save_failed",
    });
    expect(await fs.readFile(target.absolutePath, "utf-8")).toBe("old");
  });

  it("uses the active-editor save-without-formatting command for Unity files", async () => {
    const target = await makeFile("Example.meta", "old");
    const document = makeDocument(target.absolutePath, "new");
    const editor = {
      document: document as unknown as vscode.TextDocument,
      viewColumn: vscode.ViewColumn.One,
    } as vscode.TextEditor;
    vi.spyOn(vscode.window, "showTextDocument").mockImplementation(
      async (shownDocument) => {
        expect(shownDocument).toBe(document);
        Object.assign(vscode.window, { activeTextEditor: editor });
        return editor;
      },
    );
    const command = vi
      .spyOn(vscode.commands, "executeCommand")
      .mockImplementation(async (name) => {
        expect(name).toBe("workbench.action.files.saveWithoutFormatting");
        await fs.writeFile(target.absolutePath, document.content, "utf-8");
        document.isDirty = false;
        return undefined;
      });
    const normalSave = vi.spyOn(document, "save");

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(command).toHaveBeenCalledOnce();
    expect(normalSave).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      status: "accepted",
      durability: {
        status: "durable",
        outcome: "exact",
        policy: "preserve_exact",
      },
    });
  });

  it("does not fall back to a normal save when preserving save fails", async () => {
    const target = await makeFile("Example.prefab", "old");
    const document = makeDocument(target.absolutePath, "new");
    const editor = {
      document: document as unknown as vscode.TextDocument,
      viewColumn: vscode.ViewColumn.One,
    } as vscode.TextEditor;
    vi.spyOn(vscode.window, "showTextDocument").mockImplementation(async () => {
      Object.assign(vscode.window, { activeTextEditor: editor });
      return editor;
    });
    vi.spyOn(vscode.commands, "executeCommand").mockRejectedValue(
      new Error("command failed"),
    );
    const normalSave = vi.spyOn(document, "save");

    const result = await commitAndVerifyEdit(
      request(document, target.absolutePath, target.relativePath, "old"),
    );

    expect(normalSave).not.toHaveBeenCalled();
    expect(document.isDirty).toBe(true);
    expect(result).toMatchObject({
      status: "error",
      reason: "preserving_save_failed",
      durability: { status: "failed", outcome: "diverged" },
    });
  });

  it("directly persists a clean stale document that already has approved text", async () => {
    const target = await makeFile("example.ts", "disk baseline");
    const document = makeDocument(target.absolutePath, "approved", {
      dirty: false,
    });
    const save = vi.spyOn(document, "save");

    const result = await commitAndVerifyEdit(
      request(
        document,
        target.absolutePath,
        target.relativePath,
        "disk baseline",
      ),
    );

    expect(save).not.toHaveBeenCalled();
    expect(await fs.readFile(target.absolutePath, "utf-8")).toBe("approved");
    expect(result).toMatchObject({
      status: "accepted",
      durability: { status: "durable", outcome: "exact" },
    });
  });
});
