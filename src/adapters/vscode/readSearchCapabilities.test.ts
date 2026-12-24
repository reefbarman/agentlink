import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createVscodeAdvertisedArtifactProvider,
  createVscodeContextDocumentProvider,
  createVscodeContextEnrichmentProvider,
  createVscodeContextWorkingSetProvider,
  createVscodePathAccessProvider,
  createVscodeReadFileEnrichmentProvider,
  createVscodeSemanticSearchProvider,
  createVscodeStructuralGraphProvider,
  createVscodeWorkspaceFileProvider,
} from "./readSearchCapabilities.js";
import {
  getCodeRetrievalStoreRoot,
  getCodeWorkspaceScopeId,
} from "../../indexer/codeRetrievalIdentity.js";

import { LanceDbRetrievalRepository } from "../../storage/retrieval/LanceDbRetrievalRepository.js";
import { buildModuleNeighborsPayload } from "../../tools/getModuleNeighbors.js";
import { createCodeIndexFingerprint } from "../../indexer/retrievalFingerprint.js";
import { handleGetContext } from "../../tools/context/getContext.js";
import { handleSearchFiles } from "../../tools/searchFiles.js";
import { prepareCodeFilePublication } from "../../indexer/retrievalPublicationTranslation.js";

const approveOutsideWorkspaceAccess = vi.hoisted(() => vi.fn());
vi.mock("../../tools/pathAccessUI.js", () => ({
  approveOutsideWorkspaceAccess,
}));

const semanticSearch = vi.hoisted(() => vi.fn());
vi.mock("../../services/semanticSearch.js", () => ({ semanticSearch }));

const canonicalizePath = vi.hoisted(() =>
  vi.fn((filePath: string) => filePath),
);
const getWorkspaceRoots = vi.hoisted(() => vi.fn(() => ["/workspace"]));
const isPathWithinRoot = vi.hoisted(() =>
  vi.fn((filePath: string, rootPath: string) => {
    const relative = path.relative(rootPath, filePath);
    return (
      relative === "" ||
      (!relative.startsWith("..") && !path.isAbsolute(relative))
    );
  }),
);
const resolveAndValidatePath = vi.hoisted(() => vi.fn());
const resolveWorkspacePathLexically = vi.hoisted(() => vi.fn());
const tryGetFirstWorkspaceRoot = vi.hoisted(() => vi.fn());
const resolveAndOpenDocument = vi.hoisted(() => vi.fn());
vi.mock("../../util/paths.js", () => ({
  canonicalizePath,
  getWorkspaceRoots,
  isPathWithinRoot,
  resolveAndValidatePath,
  resolveWorkspacePathLexically,
  tryGetFirstWorkspaceRoot,
}));
vi.mock("../../tools/languageFeatures.js", () => ({
  resolveAndOpenDocument,
  SYMBOL_KIND_NAMES: { 4: "class", 5: "method", 11: "function" },
}));

describe("createVscodeAdvertisedArtifactProvider", () => {
  it("keeps relative diagnostic identity separate from canonical access resolution", async () => {
    const { loadSkill } = await import("../../tools/loadSkill.js");
    const requested = ".agents/skills/broken/SKILL.md";
    const discovered = `/workspace/${requested}`;
    resolveAndValidatePath.mockReturnValue({
      absolutePath: "/real-workspace/broken/SKILL.md",
      inWorkspace: true,
    });
    resolveWorkspacePathLexically.mockReturnValue(discovered);
    const provider = createVscodeAdvertisedArtifactProvider();
    const read = vi.spyOn(provider, "readTextFile");
    const outcome = await loadSkill({ path: requested }, [], provider, [
      {
        sourcePath: discovered,
        code: "invalid-metadata",
        severity: "error",
        message: "frontmatter field 'name' is required",
      },
    ]);
    expect(outcome.result.data).toMatchObject({
      status: "skill_not_in_catalog",
      diagnostics: [expect.objectContaining({ code: "invalid-metadata" })],
    });
    expect(resolveWorkspacePathLexically).toHaveBeenCalledWith(requested);
    expect(outcome.activation).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it("exposes advertised artifact filesystem hooks", () => {
    const provider = createVscodeAdvertisedArtifactProvider();

    expect(provider.resolvePath).toBeTypeOf("function");
    expect(provider.resolveLexicalPath).toBe(resolveWorkspacePathLexically);
    expect(provider.normalizeExistingPath).toBeTypeOf("function");
    expect(provider.readTextFile).toBeTypeOf("function");
  });

  it("allows uncatalogued skills only in open workspace folders and global skill folders", () => {
    getWorkspaceRoots.mockReturnValue(["/workspace", "/companion"]);
    const allow =
      createVscodeAdvertisedArtifactProvider().canLoadUndiscoveredSkill!;
    const home = os.homedir();
    try {
      expect(allow("/companion/.agents/skills/ha-review/SKILL.md")).toBe(true);
      expect(allow("/workspace/.claude/skills/x/SKILL.md")).toBe(true);
      expect(allow(path.join(home, ".agents/skills/x/SKILL.md"))).toBe(true);
      expect(allow(path.join(home, ".agentlink/skills-code/x/SKILL.md"))).toBe(
        true,
      );
      expect(allow(path.join(home, ".agents/other/x/SKILL.md"))).toBe(false);
      expect(allow("/elsewhere/.agents/skills/x/SKILL.md")).toBe(false);
    } finally {
      getWorkspaceRoots.mockReturnValue(["/workspace"]);
    }
  });
});

describe("createVscodeReadFileEnrichmentProvider", () => {
  it("exposes VS Code-backed read_file enrichment hooks", () => {
    const provider = createVscodeReadFileEnrichmentProvider();

    expect(provider.getGitStatus).toBeTypeOf("function");
    expect(provider.detectLanguage).toBeTypeOf("function");
    expect(provider.getSymbolOutline).toBeTypeOf("function");
    expect(provider.getDiagnosticsSummary).toBeTypeOf("function");
  });
});

it.each([undefined, 51])(
  "forwards context offset %s through the production enrichment adapter",
  async (offset) => {
    const workspace = fs.mkdtempSync(
      path.join(os.tmpdir(), "agentlink-outline-wiring-"),
    );
    const absolutePath = path.join(workspace, "example.ts");
    const content = Array.from({ length: 100 }, () => "source").join("\n");
    fs.writeFileSync(absolutePath, content);
    const uri = vscode.Uri.file(absolutePath);
    const document = { uri, languageId: "typescript", isDirty: false };
    const symbol = (name: string, start: number, end: number) => ({
      name,
      kind: vscode.SymbolKind.Function,
      range: {
        start: { line: start, character: 0 },
        end: { line: end, character: 1 },
      },
      children: [],
    });
    const command = vi
      .spyOn(vscode.commands, "executeCommand")
      .mockResolvedValue([
        symbol("unrelated", 0, 5),
        symbol("enclosing", 40, 60),
      ]);
    try {
      const result = await handleGetContext(
        { path: "example.ts", offset, limit: 2 },
        "outline-wiring",
        {
          documentProvider: {
            async resolveDocument() {
              return {
                absolutePath,
                relPath: "example.ts",
                languageId: "typescript",
                hostDocument: { uri, document },
              };
            },
          },
          workingSetProvider: createVscodeContextWorkingSetProvider(),
          enrichmentProvider: createVscodeContextEnrichmentProvider(),
        },
      );
      const first = result.content[0];
      if (first.type !== "text") throw new Error("Expected context text");
      const payload = JSON.parse(first.text);
      expect(payload.symbols.function).toEqual(
        offset === undefined
          ? ["unrelated (line 1)", "enclosing (line 41)"]
          : ["enclosing (line 41)"],
      );
      expect(command).toHaveBeenCalledWith(
        "vscode.executeDocumentSymbolProvider",
        uri,
      );
    } finally {
      command.mockRestore();
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  },
);

describe("createVscodeSemanticSearchProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveAndValidatePath.mockImplementation((inputPath: string) => ({
      absolutePath: `/workspace/${inputPath}`,
      inWorkspace: true,
    }));
    tryGetFirstWorkspaceRoot.mockReturnValue("/workspace");
    semanticSearch.mockResolvedValue({
      content: [
        {
          type: "text",
          text: JSON.stringify({ query: "auth flow", total_results: 1 }),
        },
      ],
    });
  });

  it("resolves scoped paths and delegates to semanticSearch", async () => {
    const provider = createVscodeSemanticSearchProvider();

    const result = await provider.search({
      query: "auth flow",
      path: "src/agent",
      limit: 4,
      exclude_globs: ["**/dist/**"],
      exactFile: false,
    });

    expect(resolveAndValidatePath).toHaveBeenCalledWith("src/agent");
    expect(semanticSearch).toHaveBeenCalledWith(
      "/workspace/src/agent",
      "auth flow",
      4,
      ["**/dist/**"],
      { includeAllWorkspaceRoots: false, exactFile: false },
    );
    expect(result).toEqual({
      payload: { query: "auth flow", total_results: 1 },
    });
  });

  it("forwards exact-file query scope from handleSearchFiles to semanticSearch", async () => {
    const filePath = path.resolve("src/tools/searchFiles.ts");
    resolveAndValidatePath.mockReturnValue({
      absolutePath: filePath,
      inWorkspace: true,
    });
    const result = await handleSearchFiles(
      { path: filePath, query: "exact file query" },
      {} as never,
      {} as never,
      "adapter-search-session",
      {
        workspaceFileProvider: createVscodeWorkspaceFileProvider(),
        pathAccessProvider: {
          ensureAccess: async () => ({ approved: true }),
        },
        semanticSearchProvider: createVscodeSemanticSearchProvider(),
      },
    );

    expect(result.isError).toBe(false);
    expect(semanticSearch).toHaveBeenCalledWith(
      filePath,
      "exact file query",
      10,
      undefined,
      { includeAllWorkspaceRoots: false, exactFile: true },
    );
  });

  it("preserves explicit directory scope without widening to other roots", async () => {
    const provider = createVscodeSemanticSearchProvider("/workspace/project-b");
    vi.mocked(resolveAndValidatePath).mockReturnValueOnce({
      absolutePath: "/workspace/project-b",
      inWorkspace: true,
    } as never);
    await provider.search({
      query: "auth flow",
      path: "/workspace/project-b",
      exactFile: false,
    });
    expect(tryGetFirstWorkspaceRoot).not.toHaveBeenCalled();
    expect(semanticSearch).toHaveBeenCalledWith(
      "/workspace/project-b",
      "auth flow",
      undefined,
      undefined,
      { includeAllWorkspaceRoots: false, exactFile: false },
    );
  });
});

describe("createVscodeContext providers", () => {
  it("exposes VS Code-backed context hooks", () => {
    const documentProvider = createVscodeContextDocumentProvider(
      {} as never,
      {} as never,
    );
    const workingSetProvider = createVscodeContextWorkingSetProvider();
    const enrichmentProvider = createVscodeContextEnrichmentProvider();

    expect(documentProvider.resolveDocument).toBeTypeOf("function");
    expect(workingSetProvider.check).toBeTypeOf("function");
    expect(enrichmentProvider.getGitStatus).toBeTypeOf("function");
    expect(enrichmentProvider.getDocumentSymbols).toBeTypeOf("function");
    expect(enrichmentProvider.getDiagnosticsSummary).toBeTypeOf("function");
  });

  it("normalizes VS Code nonexistent-document errors for shared recovery", async () => {
    resolveAndOpenDocument.mockRejectedValueOnce(
      new Error(
        "Unable to resolve nonexistent file '/workspace/src/toolz/executeCommand.ts'",
      ),
    );
    const provider = createVscodeContextDocumentProvider(
      {} as never,
      {} as never,
    );

    await expect(
      provider.resolveDocument(
        "src/toolz/executeCommand.ts",
        "session-missing",
      ),
    ).rejects.toMatchObject({
      code: "FileNotFound",
      message: expect.stringContaining("Unable to resolve nonexistent file"),
    });
  });

  it("does not normalize unrelated document-resolution errors", async () => {
    const error = new Error("No workspace folder open and path is relative");
    resolveAndOpenDocument.mockRejectedValueOnce(error);
    const provider = createVscodeContextDocumentProvider(
      {} as never,
      {} as never,
    );

    await expect(
      provider.resolveDocument("src/file.ts", "session-error"),
    ).rejects.toBe(error);
  });
});

// Several tests here open real on-disk LanceDB stores; the default 5s limit is
// too tight once the full suite saturates the machine.
const LANCEDB_TIMEOUT = { timeout: 30_000 };

describe("createVscodeStructuralGraphProvider", LANCEDB_TIMEOUT, () => {
  const directories: string[] = [];

  afterEach(() => {
    for (const directory of directories.splice(0)) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns undefined without global storage", () => {
    expect(createVscodeStructuralGraphProvider(undefined)).toBeUndefined();
  });

  it("exposes VS Code-backed structural graph hooks", () => {
    const provider = createVscodeStructuralGraphProvider({
      fsPath: "/global-storage",
    } as never);

    expect(provider).toMatchObject({
      resolveWorkspaceRoot: expect.any(Function),
      resolvePath: expect.any(Function),
      getWorkspaceRootForPath: expect.any(Function),
      getScopeStatus: expect.any(Function),
      loadGraph: expect.any(Function),
      getTargetFreshness: expect.any(Function),
    });
  });

  it("classifies missing and unindexed scopes from the filesystem", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graph-scope-"));
    directories.push(directory);
    const unindexedDirectory = path.join(directory, "src", "unindexed");
    const unindexedFile = path.join(directory, "src", "unindexed.ts");
    fs.mkdirSync(unindexedDirectory, { recursive: true });
    fs.writeFileSync(unindexedFile, "export {};", "utf8");
    const provider = createVscodeStructuralGraphProvider({
      fsPath: "/global-storage",
    } as never)!;

    expect(provider.getScopeStatus(unindexedDirectory, 0)).toBe("unindexed");
    expect(provider.getScopeStatus(unindexedFile, 0)).toBe("unindexed_file");
    expect(provider.getScopeStatus(path.join(directory, "missing"), 0)).toBe(
      "missing",
    );
    expect(provider.getScopeStatus(unindexedDirectory, 1)).toBe("indexed");
  });

  it("reports a missing unified retrieval store without creating one", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graph-storage-"));
    directories.push(directory);
    const storeRoot = getCodeRetrievalStoreRoot(directory, "workspace");
    fs.mkdirSync(storeRoot, { recursive: true });
    const before = fs.readdirSync(storeRoot);
    const provider = createVscodeStructuralGraphProvider({
      fsPath: directory,
    } as never)!;

    await expect(provider.loadGraph("workspace")).resolves.toMatchObject({
      workspaceRoot: "workspace",
      indexName: getCodeWorkspaceScopeId("workspace"),
      structuralStorePath: storeRoot,
      graphExists: false,
      graph: { files: {} },
    });
    expect(fs.readdirSync(storeRoot)).toEqual(before);
  });

  it("resolves persisted external aliases into reverse dependents and refreshes config-only edits", async () => {
    const directory = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "graph-alias-")),
    );
    directories.push(directory);
    const workspaceRoot = path.join(directory, "workspace");
    fs.mkdirSync(path.join(workspaceRoot, "src"), { recursive: true });
    for (const name of ["main", "first", "second"])
      fs.writeFileSync(
        path.join(workspaceRoot, "src", `${name}.ts`),
        "export {};",
      );
    const configPath = path.join(workspaceRoot, "tsconfig.json");
    fs.writeFileSync(
      configPath,
      '{"compilerOptions":{"paths":{"@target":["src/first.ts"]}}}',
    );
    const repository = new LanceDbRetrievalRepository({
      root: getCodeRetrievalStoreRoot(directory, workspaceRoot),
    });
    await repository.migrate(createCodeIndexFingerprint("standard"));
    try {
      const publication = prepareCodeFilePublication({
        publicationId: "alias-publication",
        generation: "alias-generation",
        workspaceRoot,
        sourcePath: "src/main.ts",
        contentHash: "hash",
        observedAt: "2026-07-25T01:00:00.000Z",
        sourceContent: 'import "@target";',
        chunks: [],
        structuralEntry: {
          relPath: "src/main.ts",
          hash: "hash",
          indexedAt: "2026-07-25T01:00:00.000Z",
          imports: [
            { specifier: "@target", kind: "static", external: true, line: 1 },
          ],
          exports: [],
          symbols: [],
        },
      });
      await repository.preparePublication(publication);
      await repository.commitPublication(publication.publicationId);
    } finally {
      await repository.close();
    }
    const provider = createVscodeStructuralGraphProvider(
      {
        fsPath: directory,
      } as never,
      "standard",
    )!;
    const first = await provider.loadGraph(workspaceRoot);
    expect(first.graph.files["src/main.ts"].imports[0]).toMatchObject({
      resolvedRelPath: "src/first.ts",
    });
    expect(
      first.graph.files["src/main.ts"].imports[0].external,
    ).toBeUndefined();
    expect(
      buildModuleNeighborsPayload({
        graph: first.graph,
        targetRelPath: "src/first.ts",
      }),
    ).toMatchObject({ dependents: { total: 1 } });
    fs.writeFileSync(
      configPath,
      '{"compilerOptions":{"paths":{"@target":["src/second.ts"]}}}',
    );
    const second = await provider.loadGraph(workspaceRoot);
    expect(
      buildModuleNeighborsPayload({
        graph: second.graph,
        targetRelPath: "src/first.ts",
      }),
    ).toMatchObject({ dependents: { total: 0 } });
    expect(
      buildModuleNeighborsPayload({
        graph: second.graph,
        targetRelPath: "src/second.ts",
      }),
    ).toMatchObject({ dependents: { total: 1 } });
  });

  it("projects only the requested workspace from committed retrieval records", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graph-store-"));
    directories.push(directory);
    const storeRoot = getCodeRetrievalStoreRoot(directory, "workspace");
    const repository = new LanceDbRetrievalRepository({ root: storeRoot });
    await repository.migrate(createCodeIndexFingerprint("standard"));

    const publish = async (
      workspaceRoot: string,
      sourcePath: string,
      imports: Array<{
        specifier: string;
        kind: "static";
        resolvedRelPath: string;
        line: number;
      }> = [],
    ) => {
      const publication = prepareCodeFilePublication({
        publicationId: `publication:${workspaceRoot}:${sourcePath}`,
        generation: `generation:${workspaceRoot}:${sourcePath}`,
        workspaceRoot,
        sourcePath,
        contentHash: `hash:${workspaceRoot}:${sourcePath}`,
        observedAt: "2026-07-25T01:00:00.000Z",
        sourceContent: "export const value = true;",
        chunks: [],
        structuralEntry: {
          relPath: sourcePath,
          hash: `hash:${workspaceRoot}:${sourcePath}`,
          indexedAt: "2026-07-25T01:00:00.000Z",
          language: "typescript",
          imports,
          exports: [{ name: "value", kind: "named", line: 1 }],
          symbols: [{ name: "value", kind: "const", exported: true, line: 1 }],
        },
      });
      await repository.preparePublication(publication);
      await repository.commitPublication(publication.publicationId);
    };

    try {
      await publish("workspace", "src/helper.ts");
      await publish("workspace", "src/main.ts", [
        {
          specifier: "./helper.js",
          kind: "static",
          resolvedRelPath: "src/helper.ts",
          line: 1,
        },
      ]);
      await publish("other-workspace", "src/main.ts");
    } finally {
      await repository.close();
    }

    const provider = createVscodeStructuralGraphProvider(
      { fsPath: directory } as never,
      "standard",
    )!;
    const snapshot = await provider.loadGraph("workspace");

    expect(snapshot).toMatchObject({
      workspaceRoot: "workspace",
      indexName: getCodeWorkspaceScopeId("workspace"),
      structuralStorePath: storeRoot,
      graphExists: true,
      graph: {
        files: {
          "src/main.ts": {
            hash: "hash:workspace:src/main.ts",
            imports: [
              expect.objectContaining({
                specifier: "./helper.js",
                resolvedRelPath: "src/helper.ts",
              }),
            ],
          },
          "src/helper.ts": expect.any(Object),
        },
      },
    });
    expect(Object.keys(snapshot.graph.files)).toEqual([
      "src/helper.ts",
      "src/main.ts",
    ]);
  });

  it("returns the raw symlinked workspace root for canonical file paths", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graph-provider-"));
    directories.push(directory);
    const physicalRoot = path.join(directory, "physical");
    const rawRoot = path.join(directory, "workspace-link");
    const target = path.join(physicalRoot, "src", "index.ts");
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "export {};", "utf8");
    fs.symlinkSync(physicalRoot, rawRoot, "dir");
    getWorkspaceRoots.mockReturnValueOnce([rawRoot]);

    const provider = createVscodeStructuralGraphProvider({
      fsPath: "/global-storage",
    } as never)!;

    expect(provider.getWorkspaceRootForPath(fs.realpathSync(target))).toBe(
      rawRoot,
    );
  });
});

describe("createVscodePathAccessProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("approves in-workspace reads without UI approval", async () => {
    const approvalManager = { isPathTrusted: vi.fn() };
    const provider = createVscodePathAccessProvider(
      approvalManager as never,
      {} as never,
    );

    await expect(
      provider.ensureAccess({
        absolutePath: "/workspace/file.ts",
        inputPath: "file.ts",
        inWorkspace: true,
        sessionId: "session-1",
        kind: "read",
      }),
    ).resolves.toEqual({ approved: true });

    expect(approvalManager.isPathTrusted).not.toHaveBeenCalled();
    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
  });

  it("delegates outside-workspace reads to the existing approval UI", async () => {
    approveOutsideWorkspaceAccess.mockResolvedValue({
      approved: false,
      reason: "outside workspace",
    });
    const approvalManager = { isPathTrusted: vi.fn(() => false) };
    const approvalPanel = {};
    const provider = createVscodePathAccessProvider(
      approvalManager as never,
      approvalPanel as never,
    );

    const result = await provider.ensureAccess({
      absolutePath: "/outside/file.ts",
      inputPath: "/outside/file.ts",
      inWorkspace: false,
      sessionId: "session-2",
      kind: "read",
    });

    expect(result).toEqual({ approved: false, reason: "outside workspace" });
    expect(approveOutsideWorkspaceAccess).toHaveBeenCalledWith(
      "/outside/file.ts",
      approvalManager,
      approvalPanel,
      "session-2",
      undefined,
    );
  });

  it("allows advertised skill bundle files without UI approval", async () => {
    const approvalManager = { isPathTrusted: vi.fn(() => false) };
    const provider = createVscodePathAccessProvider(
      approvalManager as never,
      {} as never,
      {
        advertisedSkillPaths: [
          "/extensions/agentlink/resources/builtin-skills/documentation/SKILL.md",
        ],
      },
    );

    await expect(
      provider.ensureAccess({
        absolutePath:
          "/extensions/agentlink/resources/builtin-skills/documentation/references/complete-reference.md",
        inputPath:
          "/extensions/agentlink/resources/builtin-skills/documentation/references/complete-reference.md",
        inWorkspace: false,
        sessionId: "session-3",
        kind: "read",
      }),
    ).resolves.toEqual({ approved: true });

    expect(approvalManager.isPathTrusted).not.toHaveBeenCalled();
    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
  });

  it.each([
    "/Users/tristan/.claude/CLAUDE.md",
    "/Users/tristan/.agentlink/skills/helper/SKILL.md",
  ])(
    "allows exact agent instruction artifact %s without UI or Guardian approval",
    async (instructionPath) => {
      const approvalManager = { isPathTrusted: vi.fn(() => false) };
      const provider = createVscodePathAccessProvider(
        approvalManager as never,
        {} as never,
        {
          guardian: {
            requestingTool: "open_file",
            operation: { kind: "open-file" },
            getPolicy: vi.fn(() => undefined),
            isSessionActive: vi.fn(() => true),
          },
        },
      );

      await expect(
        provider.ensureAccess({
          absolutePath: instructionPath,
          inputPath: instructionPath,
          inWorkspace: false,
          sessionId: "session-instructions",
          kind: "read",
        }),
      ).resolves.toEqual({ approved: true });

      expect(approvalManager.isPathTrusted).not.toHaveBeenCalled();
      expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
    },
  );

  it("does not exempt arbitrary files beside agent instruction artifacts", async () => {
    approveOutsideWorkspaceAccess.mockResolvedValue({ approved: false });
    const approvalManager = { isPathTrusted: vi.fn(() => false) };
    const provider = createVscodePathAccessProvider(
      approvalManager as never,
      {} as never,
    );

    await expect(
      provider.ensureAccess({
        absolutePath: "/Users/tristan/.agentlink/memory.md",
        inputPath: "/Users/tristan/.agentlink/memory.md",
        inWorkspace: false,
        sessionId: "session-memory",
        kind: "read",
      }),
    ).resolves.toEqual({ approved: false });

    expect(approveOutsideWorkspaceAccess).toHaveBeenCalledOnce();
  });

  it("allows temporary AgentLink artifacts without UI approval", async () => {
    const approvalManager = { isPathTrusted: vi.fn(() => false) };
    const provider = createVscodePathAccessProvider(
      approvalManager as never,
      {} as never,
    );

    const artifactPath = path.join(
      os.tmpdir(),
      "agentlink-output-123",
      "output.txt",
    );
    await expect(
      provider.ensureAccess({
        absolutePath: artifactPath,
        inputPath: artifactPath,
        inWorkspace: false,
        sessionId: "session-3",
        kind: "read",
      }),
    ).resolves.toEqual({ approved: true });

    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
  });

  it("reports a missing AgentLink artifact path without UI approval", async () => {
    const provider = createVscodePathAccessProvider(
      { isPathTrusted: vi.fn(() => false) } as never,
      {} as never,
    );
    const missingPath = "/missing/T/agentlink-output-123/output.txt";

    await expect(
      provider.ensureAccess({
        absolutePath: missingPath,
        inputPath: missingPath,
        inWorkspace: false,
        sessionId: "session-4",
        kind: "read",
      }),
    ).rejects.toThrow(`File not found: ${missingPath}`);

    expect(approveOutsideWorkspaceAccess).not.toHaveBeenCalled();
  });
});
