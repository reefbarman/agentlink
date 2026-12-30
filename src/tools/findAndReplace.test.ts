import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MultiFileEditReviewProvider } from "../core/capabilities/editReview.js";
import { execFileSync } from "child_process";
import { hashContent } from "../indexer/workerLib.js";

const mockWorkspace = vi.hoisted(() => ({
  workspaceFolders: [] as Array<{ uri: { fsPath: string } }>,
  openTextDocument: vi.fn(),
  findFiles: vi.fn(),
}));

vi.mock("vscode", () => {
  class Position {
    constructor(
      public line: number,
      public character: number,
    ) {}
  }

  class RelativePattern {
    constructor(
      public base: string,
      public pattern: string,
    ) {}
  }

  return {
    Position,
    RelativePattern,
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    workspace: mockWorkspace,
  };
});

describe("handleFindAndReplace", () => {
  let tempDir: string;
  let workspaceDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-find-replace-")),
    );
    workspaceDir = path.join(tempDir, "workspace");
    fs.mkdirSync(workspaceDir, { recursive: true });
    mockWorkspace.workspaceFolders = [{ uri: { fsPath: workspaceDir } }];
    mockWorkspace.findFiles.mockReset();
    mockWorkspace.openTextDocument.mockReset();
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  function toolJson(
    result: Awaited<
      ReturnType<typeof import("./findAndReplace.js").handleFindAndReplace>
    >,
  ) {
    const text =
      result.content[0]?.type === "text" ? result.content[0].text : "";
    return JSON.parse(text) as Record<string, unknown>;
  }

  function createDocument(filePath: string, text: string) {
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") lineStarts.push(i + 1);
    }
    return {
      uri: { fsPath: filePath },
      getText: vi.fn(() => text),
      get lineCount() {
        return lineStarts.length;
      },
      positionAt: vi.fn((offset: number) => {
        let line = 0;
        for (let i = 0; i < lineStarts.length; i++) {
          if (lineStarts[i] <= offset) line = i;
        }
        return new vscode.Position(line, offset - lineStarts[line]);
      }),
      lineAt: vi.fn((line: number) => {
        const start = lineStarts[line];
        const end =
          line + 1 < lineStarts.length ? lineStarts[line + 1] - 1 : text.length;
        return { text: text.slice(start, end) };
      }),
    };
  }

  it("reports an unreadable exact path instead of no matches", async () => {
    mockWorkspace.openTextDocument.mockRejectedValueOnce(new Error("missing"));
    const { handleFindAndReplace } = await import("./findAndReplace.js");
    const result = await handleFindAndReplace(
      { path: "missing.ts", find: "old", replace: "new" },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
    );

    expect(toolJson(result)).toMatchObject({
      error: expect.stringContaining("missing.ts"),
      reason: "file_open_failed",
      path: "missing.ts",
    });
    expect(result.isError).toBe(true);
  });

  function reviewProvider() {
    return vi.fn<MultiFileEditReviewProvider["reviewAndApply"]>(async () => ({
      content: [{ type: "text", text: JSON.stringify({ status: "accepted" }) }],
    }));
  }

  it.each([
    { text: "unchanged", status: "no_matches" },
    { text: "old", status: "accepted" },
    { text: "old old", status: "too_many_matches" },
  ])("reports skipped glob opens for $status", async ({ text, status }) => {
    const reviewAndApply = reviewProvider();
    const readable = path.join(workspaceDir, "readable.ts");
    mockWorkspace.findFiles.mockResolvedValue([
      { fsPath: path.join(workspaceDir, "missing.ts") },
      { fsPath: readable },
    ]);
    mockWorkspace.openTextDocument
      .mockRejectedValueOnce(new Error("missing"))
      .mockResolvedValueOnce(createDocument(readable, text));
    const { handleFindAndReplace } = await import("./findAndReplace.js");
    const result = await handleFindAndReplace(
      { glob: "**/*.ts", find: "old", replace: "new", max_replacements: 1 },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: { reviewAndApply } },
    );

    expect(toolJson(result)).toMatchObject({
      status,
      unreadable_files_skipped: 1,
    });
    if (status === "no_matches") {
      expect(toolJson(result)).toMatchObject({ files_searched: 1 });
    }
    expect(reviewAndApply).toHaveBeenCalledTimes(status === "accepted" ? 1 : 0);
  });

  it("returns explicit unavailable after match computation when no multi-file provider exists", async () => {
    const filePath = path.join(workspaceDir, "src", "example.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "old value", "utf-8");
    mockWorkspace.openTextDocument.mockResolvedValue(
      createDocument(filePath, "old value"),
    );
    const approvalManager = {
      isPathTrusted: vi.fn(() => true),
    };

    const { handleFindAndReplace } = await import("./findAndReplace.js");
    const result = await handleFindAndReplace(
      { path: "src/example.ts", find: "old", replace: "new" },
      approvalManager as never,
      {} as never,
      "session-1",
      {} as never,
    );

    expect(toolJson(result)).toMatchObject({
      error: "Multi-file edit review is unavailable in this runtime",
      reason: "edit_review_unavailable",
    });
  });

  it("refuses to compute replacements from a clean editor copy that is out of date with disk", async () => {
    const { autoSaveRecoveryTiming } =
      await import("../integrations/editDurability.js");
    const previousTimeout = autoSaveRecoveryTiming.editorSyncTimeoutMs;
    autoSaveRecoveryTiming.editorSyncTimeoutMs = 0;
    const filePath = path.join(workspaceDir, "src", "example.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "old value changed on disk", "utf-8");
    mockWorkspace.findFiles.mockResolvedValue([
      { scheme: "file", fsPath: filePath },
    ]);
    mockWorkspace.openTextDocument.mockResolvedValue({
      ...createDocument(filePath, "old value"),
      uri: { scheme: "file", fsPath: filePath },
      version: 1,
      isDirty: false,
    });
    const reviewAndApply = vi.fn();
    const { handleFindAndReplace } = await import("./findAndReplace.js");

    try {
      const result = await handleFindAndReplace(
        { glob: "src/*.ts", find: "old", replace: "new" },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(toolJson(result)).toMatchObject({
        reason: "editor_out_of_date_with_disk",
        no_changes_applied: true,
        paths: [expect.stringContaining("example.ts")],
      });
      expect(reviewAndApply).not.toHaveBeenCalled();
    } finally {
      autoSaveRecoveryTiming.editorSyncTimeoutMs = previousTimeout;
    }
  });

  it("skips only the read approval for outside agent instruction artifacts", async () => {
    const instructionPath = path.join(tempDir, "outside", "CLAUDE.md");
    fs.mkdirSync(path.dirname(instructionPath), { recursive: true });
    fs.writeFileSync(instructionPath, "old value", "utf-8");
    mockWorkspace.openTextDocument.mockResolvedValue(
      createDocument(instructionPath, "old value"),
    );
    const approvalManager = { isPathTrusted: vi.fn(() => false) };
    const reviewAndApply = vi.fn(async () => ({
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ status: "review_required" }),
        },
      ],
    }));
    const { handleFindAndReplace } = await import("./findAndReplace.js");

    const result = await handleFindAndReplace(
      { path: instructionPath, find: "old", replace: "new" },
      approvalManager as never,
      {} as never,
      "session-instruction",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: { reviewAndApply } },
    );

    expect(approvalManager.isPathTrusted).not.toHaveBeenCalled();
    expect(reviewAndApply).toHaveBeenCalledOnce();
    expect(toolJson(result)).toMatchObject({ status: "review_required" });
  });

  it("uses VS Code's default ignore behavior for glob searches", async () => {
    mockWorkspace.findFiles.mockResolvedValue([]);
    const { handleFindAndReplace } = await import("./findAndReplace.js");

    await handleFindAndReplace(
      { glob: "**/*.meta", find: "old", replace: "new" },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
    );

    expect(mockWorkspace.findFiles).toHaveBeenCalledWith(
      expect.objectContaining({ base: workspaceDir, pattern: "**/*.meta" }),
      undefined,
      5001,
    );
  });

  describe("git-ignored glob matches", () => {
    // Reported: a glob edited ignored build snapshots instead of the tracked
    // sources it was meant for.
    function setUpRepo() {
      execFileSync("git", ["init", "-q"], { cwd: workspaceDir });
      fs.writeFileSync(path.join(workspaceDir, ".gitignore"), "/build/\n");
      const tracked = path.join(workspaceDir, "src", "gpu.h");
      const ignored = path.join(workspaceDir, "build", "live-1", "gpu.h");
      for (const filePath of [tracked, ignored]) {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, "TRI_GPU", "utf-8");
      }
      mockWorkspace.openTextDocument.mockImplementation(async (uri) =>
        createDocument(uri.fsPath, "TRI_GPU"),
      );
      return { tracked, ignored };
    }

    it("skips ignored files by default and reports how many", async () => {
      const { tracked, ignored } = setUpRepo();
      mockWorkspace.findFiles.mockResolvedValue([
        { fsPath: ignored },
        { fsPath: tracked },
      ]);
      const reviewAndApply = reviewProvider();
      const { handleFindAndReplace } = await import("./findAndReplace.js");

      const result = await handleFindAndReplace(
        { glob: "**/*.h", find: "TRI_GPU", replace: "AGX_GPU" },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(reviewAndApply.mock.calls[0][0].files).toEqual([
        expect.objectContaining({ absolutePath: tracked }),
      ]);
      expect(toolJson(result)).toEqual({
        status: "accepted",
        ignored_files_skipped: 1,
      });
    });

    it("includes ignored files when include_ignored is set", async () => {
      const { tracked, ignored } = setUpRepo();
      mockWorkspace.findFiles.mockResolvedValue([
        { fsPath: ignored },
        { fsPath: tracked },
      ]);
      const reviewAndApply = reviewProvider();
      const { handleFindAndReplace } = await import("./findAndReplace.js");

      const result = await handleFindAndReplace(
        {
          glob: "**/*.h",
          find: "TRI_GPU",
          replace: "AGX_GPU",
          include_ignored: true,
        },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(reviewAndApply.mock.calls[0][0].files).toHaveLength(2);
      expect(toolJson(result)).toEqual({ status: "accepted" });
    });

    it("explains when every match is ignored", async () => {
      const { ignored } = setUpRepo();
      mockWorkspace.findFiles.mockResolvedValue([{ fsPath: ignored }]);
      const reviewAndApply = reviewProvider();
      const { handleFindAndReplace } = await import("./findAndReplace.js");

      const result = await handleFindAndReplace(
        { glob: "build/**/*.h", find: "TRI_GPU", replace: "AGX_GPU" },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(result.isError).toBe(true);
      expect(toolJson(result)).toMatchObject({
        reason: "glob_matched_only_ignored_files",
        ignored_files_skipped: 1,
      });
      expect(mockWorkspace.openTextDocument).not.toHaveBeenCalled();
      expect(reviewAndApply).not.toHaveBeenCalled();
    });

    it("applies the 500-file edit limit after dropping ignored files", async () => {
      const { tracked } = setUpRepo();
      const ignoredCopies = Array.from({ length: 600 }, (_, index) => ({
        fsPath: path.join(workspaceDir, "build", `copy-${index}`, "gpu.h"),
      }));
      mockWorkspace.findFiles.mockResolvedValue([
        ...ignoredCopies,
        { fsPath: tracked },
      ]);
      const reviewAndApply = reviewProvider();
      const { handleFindAndReplace } = await import("./findAndReplace.js");

      const result = await handleFindAndReplace(
        { glob: "**/*.h", find: "TRI_GPU", replace: "AGX_GPU" },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(reviewAndApply.mock.calls[0][0].files).toEqual([
        expect.objectContaining({ absolutePath: tracked }),
      ]);
      expect(toolJson(result)).toMatchObject({ ignored_files_skipped: 600 });
    });
  });

  it.each([0, 500])(
    "rejects an incomplete glob scan with a match at index %s before opening documents or requesting review",
    async (matchingIndex) => {
      const uris = Array.from({ length: 501 }, (_, index) => ({
        fsPath: path.join(workspaceDir, `${index}.ts`),
      }));
      mockWorkspace.findFiles.mockImplementation(
        async (_include, _exclude, limit) => uris.slice(0, limit),
      );
      mockWorkspace.openTextDocument.mockImplementation(async (uri) =>
        createDocument(
          uri.fsPath,
          uri === uris[matchingIndex] ? "old" : "unchanged",
        ),
      );
      const reviewAndApply = vi.fn<
        MultiFileEditReviewProvider["reviewAndApply"]
      >(async () => ({ content: [] }));
      const { handleFindAndReplace } = await import("./findAndReplace.js");

      const result = await handleFindAndReplace(
        { glob: "**/*.ts", find: "old", replace: "new", max_replacements: 1 },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(result.isError).toBe(true);
      expect(toolJson(result)).toMatchObject({
        reason: "glob_file_limit_exceeded",
        glob: "**/*.ts",
        file_limit: 500,
        error: expect.stringContaining("Narrow the glob"),
      });
      expect(mockWorkspace.openTextDocument).not.toHaveBeenCalled();
      expect(reviewAndApply).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "searches all 500 files at the glob limit (matching last file: %s)",
    async (matchingLastFile) => {
      const uris = Array.from({ length: 500 }, (_, index) => ({
        fsPath: path.join(workspaceDir, `${index}.ts`),
      }));
      mockWorkspace.findFiles.mockResolvedValue(uris);
      mockWorkspace.openTextDocument.mockImplementation(async (uri) =>
        createDocument(
          uri.fsPath,
          matchingLastFile && uri === uris[499] ? "old" : "unchanged",
        ),
      );
      const reviewAndApply = vi.fn<
        MultiFileEditReviewProvider["reviewAndApply"]
      >(async () => ({ content: [] }));
      const { handleFindAndReplace } = await import("./findAndReplace.js");

      const result = await handleFindAndReplace(
        { glob: "**/*.ts", find: "old", replace: "new" },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );

      expect(mockWorkspace.openTextDocument).toHaveBeenCalledTimes(500);
      if (matchingLastFile) {
        expect(reviewAndApply).toHaveBeenCalledOnce();
        expect(reviewAndApply.mock.calls[0][0]).toMatchObject({
          totalMatches: 1,
          files: [{ absolutePath: uris[499].fsPath }],
        });
      } else {
        expect(toolJson(result)).toMatchObject({
          status: "no_matches",
          files_searched: 500,
        });
        expect(reviewAndApply).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    { find: "old", replace: "values ($1, $9)", expected: "values ($1, $9)" },
    { find: "(old)", replace: "$$1/$1/$$/$0/$9", expected: "$1/old/$/$0/$9" },
    { find: "(old)(missing)?", replace: "$1:$2:$3", expected: "old::$3" },
    { find: "(old)", replace: "$12/$123/$01", expected: "old2/old23/old" },
    { find: "(o)(l)(d)()()()()()()()()()", replace: "$12:$3", expected: ":d" },
    { find: "old", replace: "$&/$`/$'/$$", expected: "$&/$`/$'/$" },
    {
      find: "(old)",
      replace: "$$1/$1",
      expected: "$$1/$1",
      regex: false,
      text: "(old)",
    },
    { find: "(.+)", replace: "$1", expected: "$&$$1", text: "$&$$1" },
    {
      find: "(?<=prefix )(old)$",
      replace: "$1/$2",
      expected: "old/$2",
      text: "prefix old",
    },
    {
      find: "hashtextextended\\(\\$1, [146895]\\)",
      replace: "hashtextextended($1, 0)",
      expected: "hashtextextended($1, 0)",
      text: "hashtextextended($1, 6)",
    },
  ])(
    "preserves replacement semantics for $replace ($find)",
    async ({ find, replace, expected, regex = true, text = "old" }) => {
      const filePath = path.join(workspaceDir, "example.ts");
      mockWorkspace.openTextDocument.mockResolvedValue(
        createDocument(filePath, text),
      );
      const reviewAndApply = vi.fn<
        MultiFileEditReviewProvider["reviewAndApply"]
      >(async () => ({ content: [] }));
      const { handleFindAndReplace } = await import("./findAndReplace.js");
      await handleFindAndReplace(
        { path: "example.ts", find, replace, regex },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );
      expect(reviewAndApply).toHaveBeenCalledOnce();
      const file = reviewAndApply.mock.calls[0][0].files[0];
      expect(file.replacements[0].newText).toBe(expected);
      expect(file.matches[0].replaceText).toBe(expected);
    },
  );

  it("rejects unescaped ${digits} before opening files or requesting review", async () => {
    mockWorkspace.findFiles.mockResolvedValue([
      { fsPath: path.join(workspaceDir, "a.yaml") },
      { fsPath: path.join(workspaceDir, "b.yaml") },
    ]);
    const reviewAndApply = vi.fn<MultiFileEditReviewProvider["reviewAndApply"]>(
      async () => ({ content: [] }),
    );
    const { handleFindAndReplace } = await import("./findAndReplace.js");

    const result = await handleFindAndReplace(
      {
        glob: "**/*.yaml",
        find: "(scale: )0\\.5(, idle)",
        replace: "${1}0.64$2",
        regex: true,
      },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: { reviewAndApply } },
    );

    expect(result.isError).toBe(true);
    expect(toolJson(result)).toMatchObject({
      error: expect.stringContaining("'${1}'"),
      reason: "unsupported_replacement_reference",
    });
    expect(mockWorkspace.findFiles).not.toHaveBeenCalled();
    expect(mockWorkspace.openTextDocument).not.toHaveBeenCalled();
    expect(reviewAndApply).not.toHaveBeenCalled();
  });

  it.each([
    { find: "(old)", replace: "$${1}/$1", expected: "${1}/old" },
    { find: "old", replace: "${1}", expected: "${1}", regex: false },
    { find: "(.+)", replace: "$1", expected: "${1}", text: "${1}" },
  ])(
    "still proposes literal brace text for $replace",
    async ({ find, replace, expected, regex = true, text = "old" }) => {
      const filePath = path.join(workspaceDir, "example.ts");
      mockWorkspace.openTextDocument.mockResolvedValue(
        createDocument(filePath, text),
      );
      const reviewAndApply = vi.fn<
        MultiFileEditReviewProvider["reviewAndApply"]
      >(async () => ({ content: [] }));
      const { handleFindAndReplace } = await import("./findAndReplace.js");
      await handleFindAndReplace(
        { path: "example.ts", find, replace, regex },
        { isPathTrusted: vi.fn(() => true) } as never,
        {} as never,
        "session-1",
        {} as never,
        undefined,
        { multiFileEditReviewProvider: { reviewAndApply } },
      );
      expect(reviewAndApply).toHaveBeenCalledOnce();
      const file = reviewAndApply.mock.calls[0][0].files[0];
      expect(file.replacements[0].newText).toBe(expected);
    },
  );

  it("matches regex line anchors on every line", async () => {
    const filePath = path.join(workspaceDir, "src", "example.meta");
    const text = "first  \nsecond\t\n";
    mockWorkspace.openTextDocument.mockResolvedValue(
      createDocument(filePath, text),
    );
    const provider: MultiFileEditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({ status: "applied" }),
          },
        ],
      })),
    };
    const { handleFindAndReplace } = await import("./findAndReplace.js");

    await handleFindAndReplace(
      { path: "src/example.meta", find: "[\\t ]+$", replace: "", regex: true },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: provider },
    );

    expect(provider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({
        totalMatches: 2,
        files: [
          expect.objectContaining({ regexBaselineHash: hashContent(text) }),
        ],
      }),
    );
  });

  it("terminates after zero-width multiline anchor matches", async () => {
    const filePath = path.join(workspaceDir, "src", "example.meta");
    mockWorkspace.openTextDocument.mockResolvedValue(
      createDocument(filePath, "first\nsecond\n"),
    );
    const provider: MultiFileEditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({ status: "applied" }),
          },
        ],
      })),
    };
    const { handleFindAndReplace } = await import("./findAndReplace.js");

    await handleFindAndReplace(
      { path: "src/example.meta", find: "^", replace: "", regex: true },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: provider },
    );

    expect(provider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({ totalMatches: 3 }),
    );
  });

  it("delegates computed matches and replacement offsets to the multi-file provider", async () => {
    const filePath = path.join(workspaceDir, "src", "example.ts");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "before old after", "utf-8");
    mockWorkspace.openTextDocument.mockResolvedValue(
      createDocument(filePath, "before old after"),
    );
    const provider: MultiFileEditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({
        content: [
          {
            type: "text" as const,
            text: JSON.stringify({ status: "applied" }),
          },
        ],
      })),
    };

    const { handleFindAndReplace } = await import("./findAndReplace.js");
    const result = await handleFindAndReplace(
      { path: "src/example.ts", find: "old", replace: "new" },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: provider },
    );

    expect(toolJson(result)).toEqual({ status: "applied" });
    expect(
      vi.mocked(provider.reviewAndApply).mock.calls[0]?.[0]
        .saveWithoutFormatting,
    ).toBeUndefined();
    expect(provider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({
        find: "old",
        replace: "new",
        isRegex: false,
        totalMatches: 1,
        sessionId: "session-1",
        files: [
          expect.objectContaining({
            absolutePath: filePath,
            relativePath: "src/example.ts",
            replacements: [
              {
                startOffset: 7,
                endOffset: 10,
                newText: "new",
                matchId: "0:0",
              },
            ],
            matches: [
              expect.objectContaining({
                id: "0:0",
                line: 1,
                columnStart: 7,
                columnEnd: 10,
                matchText: "old",
                replaceText: "new",
              }),
            ],
          }),
        ],
      }),
    );
  });

  it.each([
    { outside: false, flag: true, expected: true },
    { outside: true, flag: undefined, expected: true },
    { outside: true, flag: false, expected: false },
  ])("selects the save policy for %o", async ({ outside, flag, expected }) => {
    const filePath = path.join(
      outside ? tempDir : workspaceDir,
      "src",
      "exact.ts",
    );
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "keep old", "utf-8");
    mockWorkspace.openTextDocument.mockResolvedValue(
      createDocument(filePath, "keep old"),
    );
    const provider: MultiFileEditReviewProvider = {
      reviewAndApply: vi.fn(async () => ({ content: [] })),
    };

    const { handleFindAndReplace } = await import("./findAndReplace.js");
    await handleFindAndReplace(
      {
        path: outside ? filePath : "src/exact.ts",
        find: "old",
        replace: "new",
        save_without_formatting: flag,
      },
      { isPathTrusted: vi.fn(() => true) } as never,
      {} as never,
      "session-1",
      {} as never,
      undefined,
      { multiFileEditReviewProvider: provider },
    );

    expect(provider.reviewAndApply).toHaveBeenCalledWith(
      expect.objectContaining({
        saveWithoutFormatting: expected,
        files: [expect.objectContaining({ absolutePath: filePath })],
      }),
    );
  });
});

describe("expandReplacement", () => {
  async function expand(pattern: string, input: string, replacement: string) {
    const { expandReplacement } = await import("./findAndReplace.js");
    const match = new RegExp(pattern).exec(input);
    if (!match) throw new Error("fixture did not match");
    return expandReplacement(replacement, match);
  }

  it("interprets \\t, \\n and \\\\ like VS Code regex replace", async () => {
    await expect(
      expand(
        "\\t\\tif !walk\\(js\\.(\\w+)",
        "\t\tif !walk(js.If",
        "\\t\\tif js.$1 != nil",
      ),
    ).resolves.toBe("\t\tif js.If != nil");
    await expect(expand("a", "a", "x\\ny")).resolves.toBe("x\ny");
    await expect(expand("a", "a", "C:\\\\path")).resolves.toBe("C:\\path");
  });

  it("keeps other backslash sequences and dollar rules unchanged", async () => {
    await expect(expand("(a)", "a", "\\d+ $1 $$ $0 $9")).resolves.toBe(
      "\\d+ a $ $0 $9",
    );
    await expect(expand("(a)", "a", "$12")).resolves.toBe("a2");
  });

  it("does not reinterpret escapes inside captured text", async () => {
    await expect(expand("(.+)", "\\t", "[$1]")).resolves.toBe("[\\t]");
  });
});
