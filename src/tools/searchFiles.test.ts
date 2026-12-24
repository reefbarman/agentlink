import * as fs from "node:fs/promises";
import * as os from "os";
import * as path from "path";

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  expandSimpleBraceGlob,
  getEscapingHint,
  handleSearchFiles,
  needsMultiline,
  resolveFilePatternAsPath,
  sanitizeRegex,
} from "./searchFiles.js";

const {
  execRipgrepSearch,
  getRipgrepBinPath,
  resolveAndValidatePath,
  getRelativePath,
  tryGetFirstWorkspaceRoot,
  approveOutsideWorkspaceAccess,
} = vi.hoisted(() => ({
  execRipgrepSearch: vi.fn(),
  getRipgrepBinPath: vi.fn(),
  resolveAndValidatePath: vi.fn(),
  getRelativePath: vi.fn(),
  tryGetFirstWorkspaceRoot: vi.fn(),
  approveOutsideWorkspaceAccess: vi.fn(),
}));

vi.mock("../util/ripgrep.js", async () => {
  const actual =
    await vi.importActual<typeof import("../util/ripgrep.js")>(
      "../util/ripgrep.js",
    );
  return {
    ...actual,
    execRipgrepSearch,
    getRipgrepBinPath,
  };
});

vi.mock("../util/paths.js", () => ({
  resolveAndValidatePath,
  getRelativePath,
  tryGetFirstWorkspaceRoot,
}));

vi.mock("./pathAccessUI.js", () => ({
  approveOutsideWorkspaceAccess,
}));

vi.mock("vscode", () => ({
  env: { appRoot: path.resolve(".") },
  workspace: { workspaceFolders: [] },
}));

describe("handleSearchFiles ripgrep args", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getRipgrepBinPath.mockResolvedValue("rg");
    execRipgrepSearch.mockResolvedValue("");

    const resolvedPath = path.resolve(".");
    resolveAndValidatePath.mockReturnValue({
      absolutePath: resolvedPath,
      inWorkspace: true,
    });
    getRelativePath.mockImplementation((filePath: string) =>
      path.relative(resolvedPath, filePath).replaceAll(path.sep, "/"),
    );
    tryGetFirstWorkspaceRoot.mockReturnValue(resolvedPath);
  });

  it("reads a rewritten external file on each identical regex search", async ({
    skip,
  }) => {
    const ripgrep =
      await vi.importActual<typeof import("../util/ripgrep.js")>(
        "../util/ripgrep.js",
      );
    let rgPath: string;
    try {
      rgPath = await ripgrep.getRipgrepBinPath();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith("Could not find a usable ripgrep binary")
      ) {
        skip();
        return;
      }
      throw error;
    }
    getRipgrepBinPath.mockResolvedValue(rgPath);
    execRipgrepSearch.mockImplementation(ripgrep.execRipgrepSearch);

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "agentlink-search-"));
    try {
      const logs = path.join(tmp, "logs");
      const alias = path.join(tmp, "alias");
      await fs.mkdir(logs);
      await fs.symlink(logs, alias, "junction");
      const file = path.join(alias, "test.log");
      const realPaths =
        await vi.importActual<typeof import("../util/paths.js")>(
          "../util/paths.js",
        );
      resolveAndValidatePath.mockImplementation(
        realPaths.resolveAndValidatePath,
      );
      const search = (inputPath: string) =>
        handleSearchFiles(
          { path: inputPath, regex: "check", context: 0 },
          { isPathTrusted: () => true } as never,
          {} as never,
          "external-rewrite",
        );
      await fs.writeFile(file, "check FAIL\n");
      expect((await search(file)).data).toMatchObject({
        total_matches: 1,
        results: expect.stringContaining("check FAIL"),
      });
      await fs.writeFile(file, "check PASS\n");
      for (const inputPath of [file, await fs.realpath(file)]) {
        expect((await search(inputPath)).data).toMatchObject({
          total_matches: 1,
          results: expect.stringContaining("check PASS"),
        });
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it("adds default .git and node_modules exclude globs", async () => {
    await handleSearchFiles(
      { path: ".", regex: "workflowStepIdx" },
      {
        isPathTrusted: () => true,
      } as never,
      {} as never,
      "session-1",
    );

    expect(execRipgrepSearch).toHaveBeenCalledTimes(1);
    const args = execRipgrepSearch.mock.calls[0][1] as string[];
    expect(args).toContain("--glob");
    expect(args).toContain("!**/.git/**");
    expect(args).toContain("!**/node_modules/**");
  });

  it("passes search dir as cwd to ripgrep execution", async () => {
    await handleSearchFiles(
      {
        path: ".",
        regex: "workflowStepIdx",
        file_pattern: "src/**/*.ts",
      },
      {
        isPathTrusted: () => true,
      } as never,
      {} as never,
      "session-2",
    );

    expect(execRipgrepSearch).toHaveBeenCalledTimes(1);
    const options = execRipgrepSearch.mock.calls[0][2] as
      | { cwd?: string }
      | undefined;
    expect(options?.cwd).toBe(path.resolve("."));
  });

  it("keeps excludes when file_pattern globs are provided", async () => {
    await handleSearchFiles(
      {
        path: ".",
        regex: "workflowStepIdx",
        file_pattern: "templates/templates/**/*.ts",
      },
      {
        isPathTrusted: () => true,
      } as never,
      {} as never,
      "session-3",
    );

    expect(execRipgrepSearch).toHaveBeenCalledTimes(1);
    const args = execRipgrepSearch.mock.calls[0][1] as string[];
    expect(args).toContain("!**/.git/**");
    expect(args).toContain("!**/node_modules/**");
    expect(args).toContain("templates/templates/**/*.ts");
  });

  it.each(["content", "files_with_matches", "count"] as const)(
    "keeps the searched directory prefix in %s result paths",
    async (outputMode) => {
      const searchRoot = path.resolve(".");
      const searchDir = path.join(searchRoot, "src");
      const matchedFile = path.join(searchDir, "nested", "Example.ts");
      resolveAndValidatePath.mockReturnValue({
        absolutePath: searchDir,
        inWorkspace: true,
      });
      execRipgrepSearch.mockResolvedValue(
        outputMode === "content"
          ? [
              JSON.stringify({
                type: "begin",
                data: { path: { text: matchedFile } },
              }),
              JSON.stringify({
                type: "match",
                data: {
                  path: { text: matchedFile },
                  lines: { text: "needle\n" },
                  line_number: 3,
                  absolute_offset: 12,
                },
              }),
              JSON.stringify({
                type: "end",
                data: { path: { text: matchedFile } },
              }),
            ].join("\n")
          : outputMode === "files_with_matches"
            ? matchedFile
            : `${matchedFile}:1`,
      );

      const result = await handleSearchFiles(
        {
          path: "src",
          regex: "needle",
          output_mode: outputMode,
        },
        { isPathTrusted: () => true } as never,
        {} as never,
        `session-prefixed-${outputMode}`,
      );

      expect(JSON.stringify(result.data)).toContain("src/nested/Example.ts");
    },
  );

  it("returns canonical data for regex search results", async () => {
    const result = await handleSearchFiles(
      { path: ".", regex: "missing" },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-canonical-regex",
    );

    expect(result).toMatchObject({
      data: {
        total_matches: 0,
        truncated: false,
        results: "No results found",
      },
      isError: false,
    });
  });

  it("keeps every counted match inspectable when ripgrep output ends mid-file", async () => {
    const searchRoot = path.resolve(".");
    const matchedFile = path.join(searchRoot, "src", "example.ts");
    execRipgrepSearch.mockResolvedValue(
      [
        JSON.stringify({
          type: "begin",
          data: { path: { text: matchedFile } },
        }),
        JSON.stringify({
          type: "match",
          data: {
            path: { text: matchedFile },
            lines: { text: "const needle = true;\n" },
            line_number: 7,
            absolute_offset: 42,
          },
        }),
      ].join("\n"),
    );

    const result = await handleSearchFiles(
      { path: ".", regex: "needle" },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-partial-ripgrep-output",
    );

    expect(result).toMatchObject({
      data: {
        total_matches: 1,
        results: expect.stringContaining("> 7 | const needle = true;"),
      },
      isError: false,
    });
  });

  it("supports passing a file path in path by searching only that file", async () => {
    const filePath = path.resolve("src/tools/searchFiles.ts");
    resolveAndValidatePath.mockReturnValue({
      absolutePath: filePath,
      inWorkspace: true,
    });

    await handleSearchFiles(
      {
        path: "src/tools/searchFiles.ts",
        regex: "handleSearchFiles",
      },
      {
        isPathTrusted: () => true,
      } as never,
      {} as never,
      "session-file-path",
    );

    expect(execRipgrepSearch).toHaveBeenCalledTimes(1);
    const args = execRipgrepSearch.mock.calls[0][1] as string[];
    const options = execRipgrepSearch.mock.calls[0][2] as
      | { cwd?: string }
      | undefined;
    expect(args[args.length - 1]).toBe(filePath);
    expect(options?.cwd).toBe(path.dirname(filePath));
  });

  it("preserves count results when ripgrep emits a bare count for one explicit file", async () => {
    const filePath = path.resolve("src/tools/searchFiles.ts");
    resolveAndValidatePath.mockReturnValue({
      absolutePath: filePath,
      inWorkspace: true,
    });
    execRipgrepSearch.mockResolvedValue("3\n");

    const result = await handleSearchFiles(
      {
        path: "src/tools/searchFiles.ts",
        regex: "handleSearchFiles",
        output_mode: "count",
      },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-single-file-count",
    );

    expect(execRipgrepSearch.mock.calls[0][1]).toContain("--with-filename");
    expect(result).toMatchObject({
      data: {
        total_files: 1,
        total_matches: 3,
        counts: [{ file: "src/tools/searchFiles.ts", count: 3 }],
      },
      isError: false,
    });
  });

  it.each(["content", "count", "files_with_matches"] as const)(
    "ignores file_pattern with a warning when path is a file in %s mode",
    async (outputMode) => {
      const filePath = path.resolve("src/tools/searchFiles.ts");
      resolveAndValidatePath.mockReturnValue({
        absolutePath: filePath,
        inWorkspace: true,
      });
      execRipgrepSearch.mockResolvedValue("");

      const result = await handleSearchFiles(
        {
          path: "src/tools/searchFiles.ts",
          regex: "handleSearchFiles",
          file_pattern: "**/*.ts",
          output_mode: outputMode,
        },
        {
          isPathTrusted: () => true,
        } as never,
        {} as never,
        `session-file-path-pattern-${outputMode}`,
      );

      expect(execRipgrepSearch).toHaveBeenCalledTimes(1);
      const args = execRipgrepSearch.mock.calls[0][1] as string[];
      expect(args).not.toContain("**/*.ts");
      expect(args[args.length - 1]).toBe(filePath);
      expect(result).toMatchObject({
        isError: false,
        data: {
          warning:
            "Ignored file_pattern because path already scopes the search to a single file",
        },
      });
    },
  );

  it("returns rejected output when outside-workspace access is denied", async () => {
    resolveAndValidatePath.mockReturnValue({
      absolutePath: "/outside/project",
      inWorkspace: false,
    });
    approveOutsideWorkspaceAccess.mockResolvedValue({
      approved: false,
      reason: "outside workspace",
    });

    const approvalManager = {
      isPathTrusted: vi.fn(() => false),
    };

    const result = await handleSearchFiles(
      {
        path: "/outside/project",
        regex: "needle",
      },
      approvalManager as never,
      {} as never,
      "session-search-outside",
    );

    expect(approveOutsideWorkspaceAccess).toHaveBeenCalledWith(
      "/outside/project",
      approvalManager,
      {},
      "session-search-outside",
    );
    expect(execRipgrepSearch).not.toHaveBeenCalled();
    const firstContent = result.content[0];
    expect(firstContent?.type).toBe("text");
    if (firstContent?.type !== "text") throw new Error("Expected text result");
    expect(JSON.parse(firstContent.text)).toEqual({
      status: "rejected",
      path: "/outside/project",
      reason: "outside workspace",
    });
  });

  it("skips outside-workspace approval for exact agent instruction artifacts", async () => {
    const instructionPath = "/Users/tester/.claude/CLAUDE.md";
    resolveAndValidatePath.mockReturnValue({
      absolutePath: instructionPath,
      inWorkspace: false,
    });
    const approvalManager = { isPathTrusted: vi.fn(() => false) };

    const result = await handleSearchFiles(
      {
        path: instructionPath,
        regex: "instruction",
      },
      approvalManager as never,
      {} as never,
      "session-instruction-artifact",
    );

    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
    expect(approvalManager.isPathTrusted).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      data: { error: "path does not exist", path: instructionPath },
    });
  });

  it("skips outside-workspace approval for agentlink tmp artifacts", async () => {
    const tmpArtifactPath = path.join(
      os.tmpdir(),
      "agentlink-output-abc123",
      "output.txt",
    );
    resolveAndValidatePath.mockReturnValue({
      absolutePath: tmpArtifactPath,
      inWorkspace: false,
    });

    await handleSearchFiles(
      {
        path: tmpArtifactPath,
        regex: "error",
      },
      {
        isPathTrusted: () => false,
      } as never,
      {} as never,
      "session-tmp-artifact",
    );

    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
    expect(execRipgrepSearch).not.toHaveBeenCalled();
  });

  it("reports a missing AgentLink artifact path without prompting", async () => {
    const missingPath = "/missing/T/agentlink-output-abc123/output.txt";
    resolveAndValidatePath.mockReturnValue({
      absolutePath: missingPath,
      inWorkspace: false,
    });

    const result = await handleSearchFiles(
      { path: missingPath, regex: "error" },
      { isPathTrusted: () => false } as never,
      {} as never,
      "session-missing-artifact",
    );

    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
    expect(execRipgrepSearch).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      data: {
        error: expect.stringContaining(`File not found: ${missingPath}`),
        path: missingPath,
      },
    });
  });

  it("routes query mode to indexed search with a default limit of 10", async () => {
    const filePath = path.resolve("src/tools/searchFiles.ts");
    resolveAndValidatePath.mockReturnValue({
      absolutePath: filePath,
      inWorkspace: true,
    });
    const search = vi.fn().mockResolvedValue({ payload: { results: [] } });

    await handleSearchFiles(
      { path: "src/tools/searchFiles.ts", query: "semantic query" },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-search-query",
      {
        workspaceFileProvider: {
          resolvePath: () => ({ absolutePath: filePath, inWorkspace: true }),
        },
        pathAccessProvider: {
          ensureAccess: async () => ({ approved: true }),
        },
        semanticSearchProvider: { search },
      },
    );

    expect(search).toHaveBeenCalledWith({
      query: "semantic query",
      path: filePath,
      exactFile: true,
      limit: 10,
      exclude_globs: undefined,
    });
    expect(execRipgrepSearch).not.toHaveBeenCalled();
  });

  it.each([
    [
      { path: "." },
      "Supply exactly one of 'regex' or 'query' for search_files.",
    ],
    [
      { path: ".", regex: "needle", query: "needle" },
      "Supply exactly one of 'regex' or 'query' for search_files.",
    ],
  ])("requires exactly one search mode for %#", async (params, message) => {
    const result = await handleSearchFiles(
      params as never,
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-search-mode-validation",
    );

    expect(result.error?.message).toBe(message);
    expect(resolveAndValidatePath).not.toHaveBeenCalled();
    expect(execRipgrepSearch).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "rejects retired semantic=%s before path reads or search",
    async (semantic) => {
      const result = await handleSearchFiles(
        { path: ".", regex: "needle", semantic } as never,
        { isPathTrusted: () => true } as never,
        {} as never,
        "session-retired-semantic",
      );

      expect(result.error?.message).toBe(
        "Unsupported parameter 'semantic' for search_files.",
      );
      expect(resolveAndValidatePath).not.toHaveBeenCalled();
      expect(execRipgrepSearch).not.toHaveBeenCalled();
    },
  );

  it("rejects indexed query search outside workspace before access or search", async () => {
    const ensureAccess = vi.fn(async () => ({ approved: true }));
    const search = vi.fn();
    const result = await handleSearchFiles(
      { path: "/outside/project", query: "needle" },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-external-query",
      {
        workspaceFileProvider: {
          resolvePath: () => ({
            absolutePath: "/outside/project",
            inWorkspace: false,
          }),
        },
        pathAccessProvider: { ensureAccess },
        semanticSearchProvider: { search },
      },
    );

    expect(result.error?.message).toContain(
      "Indexed query search is restricted to workspace folders",
    );
    expect(ensureAccess).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(execRipgrepSearch).not.toHaveBeenCalled();
  });

  it.each([
    [0, 1],
    [-5, 1],
    [2.9, 2],
    [9999, 300],
  ])("bounds query limit %s to %s", async (max_results, limit) => {
    const search = vi
      .fn()
      .mockResolvedValue({ payload: { ranking: "hybrid", total_results: 0 } });
    await handleSearchFiles(
      { path: ".", query: "authentication flow", max_results },
      {} as never,
      {} as never,
      "session",
      {
        workspaceFileProvider: { resolvePath: resolveAndValidatePath },
        pathAccessProvider: { ensureAccess: async () => ({ approved: true }) },
        semanticSearchProvider: { search },
      },
    );
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ limit }));
  });

  it("warns when regex-only parameters are supplied in query mode", async () => {
    const search = vi.fn().mockResolvedValue({ payload: { results: [] } });
    const result = await handleSearchFiles(
      {
        path: ".",
        query: "needle",
        file_pattern: "*.ts",
        case_insensitive: true,
        output_mode: "count",
        offset: 2,
      },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-query-warning",
      {
        workspaceFileProvider: {
          resolvePath: () => ({
            absolutePath: path.resolve("."),
            inWorkspace: true,
          }),
        },
        pathAccessProvider: {
          ensureAccess: async () => ({ approved: true }),
        },
        semanticSearchProvider: { search },
      },
    );

    expect(result.data).toMatchObject({
      warning:
        "Ignored regex-only parameters in query mode: file_pattern, case_insensitive, output_mode, offset",
    });
  });

  it("uses the 300-result default for regex mode", async () => {
    const filePath = path.resolve("src/tools/searchFiles.ts");
    const output = [
      JSON.stringify({ type: "begin", data: { path: { text: filePath } } }),
      ...Array.from({ length: 301 }, (_, index) =>
        JSON.stringify({
          type: "match",
          data: {
            path: { text: filePath },
            lines: { text: `needle ${index}` },
            line_number: index + 1,
            absolute_offset: index,
          },
        }),
      ),
      JSON.stringify({ type: "end", data: { path: { text: filePath } } }),
    ].join("\n");
    execRipgrepSearch.mockResolvedValue(output);

    const result = await handleSearchFiles(
      { path: ".", regex: "needle" },
      { isPathTrusted: () => true } as never,
      {} as never,
      "session-regex-default-limit",
    );

    expect(result.data).toMatchObject({ total_matches: 300, truncated: true });
  });

  it.each([
    [0, 1, 10],
    [5, 6, 15],
  ])(
    "bounds printed adjacent matches by max_results with offset %s",
    async (offset, firstLine, lastLine) => {
      const filePath = path.resolve("src/tools/searchFiles.ts");
      const output = [
        JSON.stringify({ type: "begin", data: { path: { text: filePath } } }),
        ...Array.from({ length: 30 }, (_, index) =>
          JSON.stringify({
            type: "match",
            data: {
              path: { text: filePath },
              lines: { text: `needle ${index + 1}` },
              line_number: index + 1,
              absolute_offset: index,
            },
          }),
        ),
        JSON.stringify({ type: "end", data: { path: { text: filePath } } }),
      ].join("\n");
      execRipgrepSearch.mockResolvedValue(output);

      const result = await handleSearchFiles(
        { path: ".", regex: "needle", context: 0, max_results: 10, offset },
        { isPathTrusted: () => true } as never,
        {} as never,
        "session-regex-adjacent-limit",
      );

      const data = result.data as { results: string; total_matches: number };
      const matchLines = data.results
        .split("\n")
        .filter((line) => line.startsWith(">"));
      expect(data.total_matches).toBe(10);
      expect(matchLines).toHaveLength(10);
      expect(matchLines[0]).toContain(`> ${firstLine} |`);
      expect(matchLines[9]).toContain(`> ${lastLine} |`);
      expect(data.results).toContain("(10 matches)");
    },
  );
});

describe("sanitizeRegex", () => {
  it("collapses double-escaped character classes", () => {
    // \\s → \s, \\d → \d, etc.
    expect(sanitizeRegex("\\\\s")).toBe("\\s");
    expect(sanitizeRegex("\\\\S")).toBe("\\S");
    expect(sanitizeRegex("\\\\d")).toBe("\\d");
    expect(sanitizeRegex("\\\\D")).toBe("\\D");
    expect(sanitizeRegex("\\\\w")).toBe("\\w");
    expect(sanitizeRegex("\\\\W")).toBe("\\W");
    expect(sanitizeRegex("\\\\b")).toBe("\\b");
    expect(sanitizeRegex("\\\\B")).toBe("\\B");
  });

  it("collapses double-escaped whitespace sequences", () => {
    expect(sanitizeRegex("\\\\n")).toBe("\\n");
    expect(sanitizeRegex("\\\\t")).toBe("\\t");
    expect(sanitizeRegex("\\\\r")).toBe("\\r");
    expect(sanitizeRegex("\\\\f")).toBe("\\f");
  });

  it("collapses double-escaped punctuation", () => {
    expect(sanitizeRegex("\\\\(")).toBe("\\(");
    expect(sanitizeRegex("\\\\)")).toBe("\\)");
    expect(sanitizeRegex("\\\\{")).toBe("\\{");
    expect(sanitizeRegex("\\\\}")).toBe("\\}");
    expect(sanitizeRegex("\\\\[")).toBe("\\[");
    expect(sanitizeRegex("\\\\]")).toBe("\\]");
    expect(sanitizeRegex("\\\\.")).toBe("\\.");
    expect(sanitizeRegex("\\\\|")).toBe("\\|");
    expect(sanitizeRegex("\\\\+")).toBe("\\+");
    expect(sanitizeRegex("\\\\*")).toBe("\\*");
    expect(sanitizeRegex("\\\\?")).toBe("\\?");
    expect(sanitizeRegex("\\\\^")).toBe("\\^");
    expect(sanitizeRegex("\\\\$")).toBe("\\$");
  });

  it("strips backslash before quotes", () => {
    // Input string value: \" (backslash + quote) → just quote
    expect(sanitizeRegex('\\"')).toBe('"');
  });

  it("handles the feedback entry #0 pattern", () => {
    // Claude sent: servers:\\s*\\n\\s*-\\s*url:
    // (In JS string: "servers:\\\\s*\\\\n\\\\s*-\\\\s*url:")
    const input = "servers:\\\\s*\\\\n\\\\s*-\\\\s*url:";
    const expected = "servers:\\s*\\n\\s*-\\s*url:";
    expect(sanitizeRegex(input)).toBe(expected);
  });

  it("handles the feedback entry #2 pattern", () => {
    // Claude sent: security:\\\\s*\\\\n\\\\s*- \\\\{\\\\}
    // (quad-escaped in the JSON, double-escaped in the actual string)
    const input = "security:\\\\s*\\\\n\\\\s*- \\\\{\\\\}";
    const expected = "security:\\s*\\n\\s*- \\{\\}";
    expect(sanitizeRegex(input)).toBe(expected);
  });

  it("leaves correctly-escaped patterns alone", () => {
    expect(sanitizeRegex("\\s+")).toBe("\\s+");
    expect(sanitizeRegex("\\d{3}")).toBe("\\d{3}");
    expect(sanitizeRegex("foo\\.bar")).toBe("foo\\.bar");
    expect(sanitizeRegex("hello world")).toBe("hello world");
  });

  it("strips unnecessary forward slash escape", () => {
    // LLMs often produce \/ from JavaScript regex syntax — ripgrep doesn't need it
    expect(sanitizeRegex("\\/")).toBe("/");
    expect(sanitizeRegex('prefix\\s*=\\s*.*"\\/"|startsWith')).toBe(
      'prefix\\s*=\\s*.*"/"|startsWith',
    );
  });

  it("handles multiple double-escaped sequences in one pattern", () => {
    const input = "\\\\d{3}-\\\\d{4}";
    expect(sanitizeRegex(input)).toBe("\\d{3}-\\d{4}");
  });
});

describe("getEscapingHint", () => {
  it("returns a hint for double-escaped character classes", () => {
    expect(getEscapingHint("\\\\s+")).toBeDefined();
    expect(getEscapingHint("\\\\d{3}")).toBeDefined();
    expect(getEscapingHint("foo\\\\(bar\\\\)")).toBeDefined();
  });

  it("returns undefined for correctly-escaped patterns", () => {
    expect(getEscapingHint("\\s+")).toBeUndefined();
    expect(getEscapingHint("\\d{3}")).toBeUndefined();
    expect(getEscapingHint("hello world")).toBeUndefined();
    expect(getEscapingHint("foo.bar")).toBeUndefined();
  });

  it("returns undefined for plain text", () => {
    expect(getEscapingHint("simple search")).toBeUndefined();
  });

  it("detects double-escaped braces", () => {
    expect(getEscapingHint("\\\\{\\\\}")).toBeDefined();
  });

  it("detects double-escaped forward slash", () => {
    expect(getEscapingHint("\\\\/")).toBeDefined();
  });
});

describe("needsMultiline", () => {
  it("returns true for regex containing \\n", () => {
    expect(needsMultiline("\\n")).toBe(true);
    expect(needsMultiline("foo\\nbar")).toBe(true);
    expect(needsMultiline("\\s*\\n\\s*")).toBe(true);
  });

  it("returns false for plain text without \\n", () => {
    expect(needsMultiline("hello world")).toBe(false);
    expect(needsMultiline("foo")).toBe(false);
    expect(needsMultiline("")).toBe(false);
  });

  it("returns false for escaped backslash before n (\\\\n)", () => {
    // String value: \\n — matches literal backslash + n text, not a newline
    expect(needsMultiline("\\\\n")).toBe(false);
  });

  it("works with sanitized regex from common Claude patterns", () => {
    // After sanitizeRegex, double-escaped \\n becomes \n
    const sanitized = sanitizeRegex("servers:\\\\s*\\\\n\\\\s*-\\\\s*url:");
    expect(needsMultiline(sanitized)).toBe(true);
  });
});

describe("expandSimpleBraceGlob", () => {
  it("expands a common extension brace glob", () => {
    expect(expandSimpleBraceGlob("src/**/*.{ts,tsx}")).toEqual([
      "src/**/*.ts",
      "src/**/*.tsx",
    ]);
  });

  it("leaves non-brace patterns unchanged", () => {
    expect(expandSimpleBraceGlob("src/**/*.ts")).toEqual(["src/**/*.ts"]);
  });

  it("leaves malformed or nested brace patterns unchanged", () => {
    expect(expandSimpleBraceGlob("src/**/*.{ts")).toEqual(["src/**/*.{ts"]);
    expect(expandSimpleBraceGlob("src/{foo,{bar,baz}}.ts")).toEqual([
      "src/{foo,{bar,baz}}.ts",
    ]);
  });
});

describe("resolveFilePatternAsPath", () => {
  // Use this test file itself as a known-existing file
  const searchDir = path.resolve(__dirname, "..");
  const thisFile = "tools/searchFiles.test.ts";

  it("resolves a relative file path that exists", async () => {
    const result = await resolveFilePatternAsPath(thisFile, searchDir);
    expect(result).toBe(path.resolve(searchDir, thisFile));
  });

  it("resolves an absolute file path that exists", async () => {
    const absPath = path.resolve(searchDir, thisFile);
    const result = await resolveFilePatternAsPath(absPath, searchDir);
    expect(result).toBe(absPath);
  });

  it("returns undefined for a bare filename (no path separator)", async () => {
    await expect(
      resolveFilePatternAsPath("*.ts", searchDir),
    ).resolves.toBeUndefined();
    await expect(
      resolveFilePatternAsPath("searchFiles.ts", searchDir),
    ).resolves.toBeUndefined();
  });

  it("returns undefined for patterns with glob metacharacters", async () => {
    await expect(
      resolveFilePatternAsPath("src/**/*.ts", searchDir),
    ).resolves.toBeUndefined();
    await expect(
      resolveFilePatternAsPath("src/tools/search*.ts", searchDir),
    ).resolves.toBeUndefined();
    await expect(
      resolveFilePatternAsPath("src/tools/[sS]earch.ts", searchDir),
    ).resolves.toBeUndefined();
    await expect(
      resolveFilePatternAsPath("src/{a,b}.ts", searchDir),
    ).resolves.toBeUndefined();
  });

  it("returns undefined for a file path that does not exist", async () => {
    await expect(
      resolveFilePatternAsPath("src/tools/nonexistent.ts", searchDir),
    ).resolves.toBeUndefined();
  });

  it("returns undefined for a directory path", async () => {
    await expect(
      resolveFilePatternAsPath("tools/", searchDir),
    ).resolves.toBeUndefined();
  });

  it("rejects path traversal outside search directory", async () => {
    // ../package.json exists but is outside searchDir
    await expect(
      resolveFilePatternAsPath("../../package.json", searchDir),
    ).resolves.toBeUndefined();
  });

  it("rejects absolute path outside search directory", async () => {
    await expect(
      resolveFilePatternAsPath("/etc/hosts", searchDir),
    ).resolves.toBeUndefined();
  });
});
