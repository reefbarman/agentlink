import * as fs from "fs";
import * as path from "path";

import type {
  StructuralGraphCache,
  StructuralExport,
  StructuralFileEntry,
  StructuralImport,
  StructuralSymbol,
} from "./structuralGraph.js";

import { canonicalizePath } from "../util/canonicalPath.js";
import { inferCodeLanguage } from "./chunkQuality.js";
import { resolveContainedCodeIndexPath } from "./codeIndexPaths.js";

import {
  createTsconfigPathResolver,
  type TsconfigPathResolver,
} from "./tsconfigPaths.js";

export const STRUCTURAL_EXTRACTOR_VERSION = 4;

export interface StructuralExtractorMetrics {
  lineLookupComparisons: number;
  relativeSpecifiers: number;
  resolutionCandidateChecks: number;
  resolvedRelativeSpecifiers: number;
}

export interface StructuralSymbolHint {
  name: string;
  kind: string;
  exported?: boolean;
  line: number;
  scope?: readonly string[];
}

export interface ExtractStructuralFileOptions {
  content: string;
  absPath: string;
  relPath: string;
  workspaceRoot: string;
  hash: string;
  indexedAt?: string;
  size?: number;
  mtimeMs?: number;
  symbolHints?: readonly StructuralSymbolHint[];
  metrics?: StructuralExtractorMetrics;
  pathResolver?: TsconfigPathResolver;
}

const SOURCE_EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
];

const INDEX_EXTENSIONS = [
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "index.mjs",
  "index.cjs",
  "index.json",
];

export function extractStructuralFile(
  options: ExtractStructuralFileOptions,
): StructuralFileEntry {
  const identity = resolveContainedCodeIndexPath(
    options.workspaceRoot,
    options.absPath,
  );
  if (
    !identity ||
    identity.portableRelativePath !== normalizeRelPath(options.relPath)
  ) {
    throw new Error("Path does not match its canonical workspace identity");
  }
  const canonicalOptions = {
    ...options,
    pathResolver:
      options.pathResolver ?? createTsconfigPathResolver(options.workspaceRoot),
    absPath: identity.absolutePath,
    relPath: identity.relativePath,
  };
  const language = getLanguage(canonicalOptions.absPath);
  const lines = canonicalOptions.content.split("\n");
  const lineStarts = buildLineStarts(lines);
  const imports =
    language === "go"
      ? extractGoImports(canonicalOptions.content, lineStarts, canonicalOptions)
      : extractImports(
          canonicalOptions.content,
          lines,
          lineStarts,
          canonicalOptions,
        );
  const exports =
    language === "go" ? [] : extractExports(lines, canonicalOptions);
  const hints = shouldUseTreeSitterSymbolHints(canonicalOptions.absPath)
    ? normalizeStructuralSymbolHints(canonicalOptions.symbolHints ?? [])
    : [];
  const symbols = dedupeSymbols([
    ...(language === "go" && hints.length
      ? []
      : extractSymbols(lines, exports)),
    ...hints,
  ]);

  return {
    relPath: identity.portableRelativePath,
    hash: canonicalOptions.hash,
    indexedAt: canonicalOptions.indexedAt ?? new Date().toISOString(),
    ...(canonicalOptions.size !== undefined
      ? { size: canonicalOptions.size }
      : {}),
    ...(canonicalOptions.mtimeMs !== undefined
      ? { mtimeMs: canonicalOptions.mtimeMs }
      : {}),
    ...(language ? { language } : {}),
    extractorVersion: STRUCTURAL_EXTRACTOR_VERSION,
    imports,
    exports,
    symbols,
  };
}

function extractGoImports(
  content: string,
  lineStarts: number[],
  options: ExtractStructuralFileOptions,
): StructuralImport[] {
  // Go import declarations are only legal between the package clause and the
  // first ordinary declaration. Tokenize just that prefix, ignoring comments.
  const trivia = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
  const tokens =
    /"(?:[^"\\\n]|\\[^\n])*"|`[^`]*`|[\p{L}_][\p{L}\p{Nd}_]*|[();.]/uy;
  const next = () => {
    trivia.lastIndex = tokens.lastIndex;
    trivia.exec(content);
    tokens.lastIndex = trivia.lastIndex;
    return tokens.exec(content);
  };
  if (next()?.[0] !== "package" || !next()) return [];
  const imports: StructuralImport[] = [];
  function addImport(token: RegExpExecArray | null): boolean {
    if (token && /^(?:\.|[\p{L}_][\p{L}\p{Nd}_]*)$/u.test(token[0])) {
      token = next();
    }
    if (!token || !/^["`]/.test(token[0])) return false;
    const specifier = token[0].slice(1, -1);
    if (specifier) {
      imports.push({
        specifier,
        kind: "static",
        line: getLineNumberAtOffset(lineStarts, token.index, options.metrics),
      });
    }
    return true;
  }
  declarations: for (let token = next(); token; token = next()) {
    if (token[0] === ";") continue;
    if (token[0] !== "import") break;
    const first = next();
    if (first?.[0] === "(") {
      for (let item = next(); item?.[0] !== ")"; item = next()) {
        if (item?.[0] !== ";" && !addImport(item)) break declarations;
      }
    } else if (!addImport(first)) {
      break;
    }
  }
  return resolveGoImports(dedupeImports(imports), options);
}

type GoModule = { directory: string; modulePath: string };

function createGoResolutionCache() {
  return {
    modules: new Map<string, GoModule | undefined>(),
    packages: new Map<string, string | undefined>(),
  };
}

function resolveGoImports(
  imports: StructuralImport[],
  options: ExtractStructuralFileOptions,
  cache = createGoResolutionCache(),
): StructuralImport[] {
  if (!imports.length) return imports;
  const workspaceRoot = canonicalizePath(options.workspaceRoot);
  let directory = path.dirname(options.absPath);
  let module: GoModule | undefined;
  const visited: string[] = [];
  while (true) {
    if (cache.modules.has(directory)) {
      module = cache.modules.get(directory);
      break;
    }
    visited.push(directory);
    const manifest = resolveContainedCodeIndexPath(
      workspaceRoot,
      path.join(directory, "go.mod"),
    );
    try {
      if (manifest && fs.statSync(manifest.absolutePath).isFile()) {
        const goMod = fs.readFileSync(manifest.absolutePath, "utf8");
        const match = /^[\t ]*module[\t ]+(?:"([^"\r\n]+)"|([^\s"]+))/m.exec(
          goMod,
        );
        const modulePath = match?.[1] ?? match?.[2];
        if (modulePath) module = { directory, modulePath };
        break;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") break;
    }
    if (directory === workspaceRoot || path.dirname(directory) === directory)
      break;
    directory = path.dirname(directory);
  }
  for (const visitedDirectory of visited)
    cache.modules.set(visitedDirectory, module);
  return imports.map(
    ({ resolvedRelPath: _previous, external: _external, ...item }) => {
      const specifier = item.specifier;
      const modulePath = module?.modulePath;
      const relative =
        modulePath &&
        (specifier === modulePath
          ? ""
          : specifier.startsWith(`${modulePath}/`)
            ? specifier.slice(modulePath.length + 1)
            : undefined);
      const packagePath =
        module &&
        relative !== undefined &&
        (!relative ||
          relative
            .split("/")
            .every(
              (part) =>
                part && part !== "." && part !== ".." && !part.includes("\\"),
            ))
          ? path.resolve(module.directory, relative)
          : undefined;
      if (packagePath && !cache.packages.has(packagePath)) {
        cache.packages.set(
          packagePath,
          resolveGoPackage(workspaceRoot, packagePath),
        );
      }
      const resolvedRelPath = packagePath
        ? cache.packages.get(packagePath)
        : undefined;
      return {
        ...item,
        ...(resolvedRelPath ? { resolvedRelPath } : { external: true }),
      };
    },
  );
}

function resolveGoPackage(
  workspaceRoot: string,
  packagePath: string,
): string | undefined {
  const directory =
    packagePath === workspaceRoot
      ? workspaceRoot
      : resolveContainedCodeIndexPath(workspaceRoot, packagePath)?.absolutePath;
  if (!directory) return undefined;
  try {
    const files = fs
      .readdirSync(directory, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() &&
          /^[^._].*\.go$/.test(entry.name) &&
          !entry.name.endsWith("_test.go"),
      )
      .map((entry) => entry.name)
      .sort();
    const file = files.find((name) => name !== "doc.go") ?? files[0];
    return (
      file &&
      resolveContainedCodeIndexPath(workspaceRoot, path.join(directory, file))
        ?.portableRelativePath
    );
  } catch {
    return undefined;
  }
}

function extractImports(
  content: string,
  lines: string[],
  lineStarts: number[],
  options: ExtractStructuralFileOptions,
): StructuralImport[] {
  const imports: StructuralImport[] = [];

  for (const match of content.matchAll(
    /^\s*import\s+(?:type\s+)?(?:(.*?)\s+from\s+)?["']([^"']+)["']/gms,
  )) {
    const importClause = match[1]?.trim();
    const specifier = match[2];
    imports.push(
      buildImport({
        specifier,
        kind: "static",
        line: getLineNumberAtOffset(
          lineStarts,
          match.index ?? 0,
          options.metrics,
        ),
        imported: parseImportedNames(importClause),
        options,
      }),
    );
  }

  for (const match of content.matchAll(
    /^\s*export\s+(?:type\s+)?(?:\*|\{([\s\S]*?)\})\s+from\s+["']([^"']+)["']/gm,
  )) {
    const specifier = match[2];
    imports.push(
      buildImport({
        specifier,
        kind: "reexport",
        line: getLineNumberAtOffset(
          lineStarts,
          match.index ?? 0,
          options.metrics,
        ),
        imported: parseNamedList(match[1]),
        options,
      }),
    );
  }

  lines.forEach((line, index) => {
    const lineNumber = index + 1;

    for (const match of line.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)) {
      imports.push(
        buildImport({
          specifier: match[1],
          kind: "require",
          line: lineNumber,
          options,
        }),
      );
    }

    for (const match of line.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
      imports.push(
        buildImport({
          specifier: match[1],
          kind: "dynamic",
          line: lineNumber,
          options,
        }),
      );
    }
  });

  return dedupeImports(imports);
}

export function normalizeStructuralSymbolHints(
  symbolHints: readonly StructuralSymbolHint[],
): StructuralSymbol[] {
  const normalized = new Map<string, StructuralSymbol>();
  for (const hint of symbolHints) {
    const kind = toStructuralSymbolKind(hint.kind);
    const key = `${kind}:${hint.name}:${hint.scope?.join(">") ?? ""}`;
    const existing = normalized.get(key);
    if (existing && existing.line <= hint.line) continue;
    normalized.set(key, {
      name: hint.name,
      kind,
      ...(hint.exported !== undefined ? { exported: hint.exported } : {}),
      line: hint.line,
    });
  }
  return [...normalized.values()];
}

export function buildLineStarts(lines: string[]): number[] {
  const starts = Array.from({ length: lines.length }, () => 0);
  let offset = 0;
  for (let index = 0; index < lines.length; index++) {
    starts[index] = offset;
    offset += lines[index].length + 1;
  }
  return starts;
}

export function getLineNumberAtOffset(
  lineStarts: number[],
  offset: number,
  metrics?: Pick<StructuralExtractorMetrics, "lineLookupComparisons">,
): number {
  let low = 0;
  let high = lineStarts.length;
  while (low < high) {
    if (metrics) metrics.lineLookupComparisons++;
    const middle = low + Math.floor((high - low) / 2);
    if (lineStarts[middle] <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.max(1, low);
}

function extractExports(
  lines: string[],
  options: ExtractStructuralFileOptions,
): StructuralExport[] {
  const exports: StructuralExport[] = [];

  lines.forEach((line, index) => {
    const lineNumber = index + 1;

    const declaration = line.match(
      /^\s*export\s+(?:async\s+)?(function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/,
    );
    if (declaration) {
      exports.push({
        name: declaration[2],
        kind: declaration[1] === "default" ? "default" : "named",
        line: lineNumber,
      });
    }

    const defaultDeclaration = line.match(
      /^\s*export\s+default\s+(?:async\s+)?(?:function|class)?\s*([A-Za-z_$][\w$]*)?/,
    );
    if (defaultDeclaration) {
      exports.push({
        name: defaultDeclaration[1] || "default",
        kind: "default",
        line: lineNumber,
      });
    }

    const namedList = line.match(
      /^\s*export\s+(?:type\s+)?\{([^}]*)\}(?:\s+from\s+["']([^"']+)["'])?/,
    );
    if (namedList) {
      const source = namedList[2];
      const resolved = source ? resolveSpecifier(source, options) : undefined;
      for (const name of parseNamedList(namedList[1])) {
        exports.push({
          name,
          kind: source ? "reexport" : "named",
          ...(source ? { source } : {}),
          ...(resolved ? { resolvedRelPath: resolved } : {}),
          line: lineNumber,
        });
      }
    }

    const starReexport = line.match(
      /^\s*export\s+\*\s+from\s+["']([^"']+)["']/,
    );
    if (starReexport) {
      const source = starReexport[1];
      const resolved = resolveSpecifier(source, options);
      exports.push({
        name: "*",
        kind: "reexport",
        source,
        ...(resolved ? { resolvedRelPath: resolved } : {}),
        line: lineNumber,
      });
    }

    const commonJsDefault = line.match(/^\s*module\.exports\s*=/);
    if (commonJsDefault) {
      exports.push({
        name: "module.exports",
        kind: "commonjs",
        line: lineNumber,
      });
    }

    const commonJsNamed = line.match(/^\s*exports\.([A-Za-z_$][\w$]*)\s*=/);
    if (commonJsNamed) {
      exports.push({
        name: commonJsNamed[1],
        kind: "commonjs",
        line: lineNumber,
      });
    }
  });

  return dedupeExports(exports);
}

function extractSymbols(
  lines: string[],
  exports: StructuralExport[],
): StructuralSymbol[] {
  const exportedNames = new Set(
    exports
      .filter((entry) => entry.name !== "*" && entry.name !== "module.exports")
      .map((entry) => entry.name),
  );
  const symbols: StructuralSymbol[] = [];

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const declaration = line.match(
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/,
    );
    if (!declaration) return;

    const kind = declaration[1] as StructuralSymbol["kind"];
    const name = declaration[2];
    symbols.push({
      name,
      kind,
      exported: exportedNames.has(name) || /^\s*export\b/.test(line),
      line: lineNumber,
    });
  });

  return dedupeSymbols(symbols);
}

/** Resolve stored bare specifiers again so config-only edits update displayed maps. */
export function refreshStructuralAliasLinks(
  graph: StructuralGraphCache,
): StructuralGraphCache {
  const pathResolver = createTsconfigPathResolver(graph.workspaceRoot);
  const goResolutionCache = createGoResolutionCache();
  const files = Object.fromEntries(
    Object.entries(graph.files).map(([key, entry]) => {
      const refreshImports =
        entry.language === "go"
          ? entry.imports.length > 0
          : entry.imports.some((item) => !isRelativeSpecifier(item.specifier));
      if (
        !refreshImports &&
        !entry.exports.some(
          (item) => item.source && !isRelativeSpecifier(item.source),
        )
      ) {
        return [key, entry];
      }

      const identity = resolveContainedCodeIndexPath(
        graph.workspaceRoot,
        path.resolve(graph.workspaceRoot, entry.relPath),
      );
      if (!identity || identity.portableRelativePath !== entry.relPath)
        return [key, entry];
      const options: ExtractStructuralFileOptions = {
        content: "",
        absPath: identity.absolutePath,
        relPath: entry.relPath,
        workspaceRoot: graph.workspaceRoot,
        hash: entry.hash,
        pathResolver,
      };
      return [
        key,
        {
          ...entry,
          imports:
            entry.language === "go"
              ? resolveGoImports(entry.imports, options, goResolutionCache)
              : entry.imports.map((item) =>
                  isRelativeSpecifier(item.specifier)
                    ? item
                    : buildImport({ ...item, options }),
                ),
          exports: entry.exports.map((item) => {
            if (!item.source || isRelativeSpecifier(item.source)) return item;
            const { resolvedRelPath: _previous, ...rest } = item;
            const resolvedRelPath = resolveSpecifier(item.source, options);
            return { ...rest, ...(resolvedRelPath ? { resolvedRelPath } : {}) };
          }),
        },
      ];
    }),
  );
  return { ...graph, files };
}

function buildImport(args: {
  specifier: string;
  kind: StructuralImport["kind"];
  line: number;
  imported?: string[];
  options: ExtractStructuralFileOptions;
}): StructuralImport {
  const resolvedRelPath = resolveSpecifier(args.specifier, args.options);
  const external = !resolvedRelPath && !isRelativeSpecifier(args.specifier);
  return {
    specifier: args.specifier,
    kind: args.kind,
    ...(args.imported?.length ? { imported: args.imported } : {}),
    ...(resolvedRelPath ? { resolvedRelPath } : {}),
    ...(external ? { external: true } : {}),
    line: args.line,
  };
}

function parseImportedNames(
  importClause: string | undefined,
): string[] | undefined {
  if (!importClause) return undefined;
  const names = new Set<string>();
  const trimmed = importClause.trim();

  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    names.add("default");
  }

  const namespaceMatch = trimmed.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
  if (namespaceMatch) names.add("*");

  const namedMatch = trimmed.match(/\{([^}]*)\}/);
  const defaultBeforeNamed = namedMatch
    ? trimmed.slice(0, namedMatch.index).replace(/,\s*$/, "").trim()
    : "";
  if (/^[A-Za-z_$][\w$]*$/.test(defaultBeforeNamed)) {
    names.add("default");
  }
  for (const name of parseNamedList(namedMatch?.[1])) {
    names.add(name);
  }

  return names.size > 0 ? [...names] : undefined;
}

function parseNamedList(list: string | undefined): string[] {
  if (!list) return [];
  return list
    .split(",")
    .map((part) => part.trim().replace(/^type\s+/, ""))
    .filter(Boolean)
    .map((part) => {
      const [left, right] = part.split(/\s+as\s+/).map((item) => item.trim());
      return right || left;
    })
    .filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
}

function resolveSpecifier(
  specifier: string,
  options: ExtractStructuralFileOptions,
): string | undefined {
  if (!isRelativeSpecifier(specifier)) {
    const candidates = options.pathResolver?.(options.absPath, specifier);
    for (const base of candidates?.bases ?? []) {
      const resolved = resolveCandidateBase(base, options);
      if (resolved) return resolved;
    }
    return undefined;
  }

  if (options.metrics) options.metrics.relativeSpecifiers++;
  const sourceDir = path.dirname(options.absPath);
  return resolveCandidateBase(path.resolve(sourceDir, specifier), options);
}

function resolveCandidateBase(
  candidateBase: string,
  options: ExtractStructuralFileOptions,
): string | undefined {
  for (const candidate of buildResolutionCandidates(
    candidateBase,
    options.absPath,
  )) {
    if (options.metrics) options.metrics.resolutionCandidateChecks++;
    const resolved = resolveFileWithinWorkspace(
      candidate,
      options.workspaceRoot,
    );
    if (resolved) {
      if (options.metrics) options.metrics.resolvedRelativeSpecifiers++;
      return resolved;
    }
  }

  for (const indexFile of INDEX_EXTENSIONS) {
    const candidate = path.join(candidateBase, indexFile);
    if (options.metrics) options.metrics.resolutionCandidateChecks++;
    const resolved = resolveFileWithinWorkspace(
      candidate,
      options.workspaceRoot,
    );
    if (resolved) {
      if (options.metrics) options.metrics.resolvedRelativeSpecifiers++;
      return resolved;
    }
  }

  return undefined;
}

function buildResolutionCandidates(
  candidateBase: string,
  importerAbsPath: string,
): string[] {
  const candidates = new Set<string>();
  const ext = path.extname(candidateBase).toLowerCase();
  const importerExt = path.extname(importerAbsPath).toLowerCase();
  const preferTypeScriptSource =
    importerExt === ".ts" || importerExt === ".tsx";

  if ([".js", ".mjs", ".cjs"].includes(ext)) {
    const withoutExt = candidateBase.slice(0, -ext.length);
    if (preferTypeScriptSource) {
      candidates.add(`${withoutExt}.ts`);
      candidates.add(`${withoutExt}.tsx`);
    }
    candidates.add(candidateBase);
    if (!preferTypeScriptSource) {
      candidates.add(`${withoutExt}.ts`);
      candidates.add(`${withoutExt}.tsx`);
    }
    return [...candidates];
  }

  if (ext === ".jsx") {
    const withoutExt = candidateBase.slice(0, -ext.length);
    if (preferTypeScriptSource) candidates.add(`${withoutExt}.tsx`);
    candidates.add(candidateBase);
    if (!preferTypeScriptSource) candidates.add(`${withoutExt}.tsx`);
    return [...candidates];
  }

  for (const sourceExt of SOURCE_EXTENSIONS) {
    candidates.add(`${candidateBase}${sourceExt}`);
  }
  return [...candidates];
}

function isRelativeSpecifier(specifier: string): boolean {
  return specifier.startsWith("./") || specifier.startsWith("../");
}

function resolveFileWithinWorkspace(
  candidate: string,
  workspaceRoot: string,
): string | undefined {
  const identity = resolveContainedCodeIndexPath(workspaceRoot, candidate);
  if (!identity) return undefined;
  try {
    return fs.statSync(identity.absolutePath).isFile()
      ? identity.portableRelativePath
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, "/");
}

function getLanguage(absPath: string): string | undefined {
  return inferCodeLanguage(absPath);
}

export function shouldUseTreeSitterSymbolHints(filePath: string): boolean {
  const language = getLanguage(filePath);
  return (
    language !== "typescript" &&
    language !== "typescriptreact" &&
    language !== "javascript" &&
    language !== "javascriptreact"
  );
}

function toStructuralSymbolKind(kind: string): StructuralSymbol["kind"] {
  switch (kind) {
    case "function":
    case "method":
    case "constructor":
      return "function";
    case "class":
    case "struct":
      return "class";
    case "interface":
    case "trait":
      return "interface";
    case "type":
      return "type";
    case "enum":
      return "enum";
    case "constant":
    case "static":
      return "const";
    case "variable":
      return "var";
    default:
      return "unknown";
  }
}

function dedupeImports(imports: StructuralImport[]): StructuralImport[] {
  const seen = new Set<string>();
  return imports.filter((entry) => {
    const key = `${entry.kind}:${entry.specifier}:${entry.line}:${entry.imported?.join(",") ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeExports(exports: StructuralExport[]): StructuralExport[] {
  const seen = new Set<string>();
  return exports.filter((entry) => {
    const key = `${entry.kind}:${entry.name}:${entry.source ?? ""}:${entry.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeSymbols(symbols: StructuralSymbol[]): StructuralSymbol[] {
  const seen = new Set<string>();
  return symbols.filter((entry) => {
    const key = `${entry.kind}:${entry.name}:${entry.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
