import { promises as fs } from "node:fs";
import { normalizeMcpProtocolSetting } from "./mcpProtocolNegotiation.js";
import os from "node:os";
import { parseJsonWithComments } from "@agentlink/protocol/jsonc";
import path from "node:path";

export type McpConfigProvenance =
  | {
      readonly kind: "native";
      readonly sourceServerName: string;
      readonly sourceProjectIds: readonly string[];
      readonly sourceProjectRoots: readonly string[];
    }
  | {
      readonly kind: "agent-plugin";
      readonly scope:
        | { readonly kind: "global" }
        | { readonly kind: "project"; readonly projectId: string };
      readonly installInstanceId: string;
      readonly packageDigest: string;
      readonly portableServerName: string;
      readonly runtimeServerName: string;
    }
  | {
      /**
       * Declared by a project's root `.mcp.json`. Only the project resolver
       * creates this, after a user approved that exact definition.
       */
      readonly kind: "project-file";
      readonly projectRoot: string;
      readonly sourceServerName: string;
      readonly fingerprint: string;
      readonly grantId: string;
    };

export interface McpServerConfig {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  type?: "stdio" | "sse" | "streamable-http" | "http";
  url?: string;
  /** Use dynamic registration even when the server advertises CIMD. */
  oauthForceDcr?: boolean;
  timeout?: number;
  followReadOnlyTasks?: boolean;
  headers?: Record<string, string>;
  toolPolicy?: "ask" | "allow";
  toolDisclosure?: "inline" | "deferred" | "auto";
  supportsParallelToolCalls?: boolean;
  allowedTools?: string[];
  /** "allow" adds this server's prompts to a chat without an approval card. */
  promptPolicy?: "ask" | "allow";
  /** Prompts that may be added to a chat without an approval card. */
  allowedPrompts?: string[];
  /**
   * Extra agent mode slugs whose sessions may use this server even though the
   * mode itself has no `mcp` tool group (for example `["review"]`).
   */
  modes?: string[];
  disabled?: boolean;
  /**
   * MCP protocol negotiation: `auto` (default) probes for 2026-07-28 and
   * falls back to the 2025-era handshake; `legacy` and `2026-07-28` force one.
   */
  protocol?: "auto" | "legacy" | "2026-07-28";
  sourceServerName?: string;
  sourceProjectIds?: string[];
  sourceProjectRoots?: string[];
  cwd?: string;
  provenance?: McpConfigProvenance;
  pluginRoot?: string;
  pluginData?: string;
}

export interface WorkspaceMcpProject {
  projectId: string;
  displayName: string;
  rootPath: string;
}

interface McpConfigFile {
  mcpServers?: Record<
    string,
    Omit<McpServerConfig, "name"> & { type?: string }
  >;
}

export type McpConfigReadResult =
  | { status: "available"; config: McpConfigFile; raw: string }
  | { status: "missing" }
  | {
      status: "invalid" | "unreadable";
      error: "invalid_json" | "permission_denied" | "read_failed";
      raw?: string;
    };

export function isMcpConfigDocument(value: unknown): value is McpConfigFile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  if ("mcpServers" in value && "servers" in value) return false;
  const servers = (value as McpConfigFile).mcpServers;
  return (
    servers === undefined ||
    (typeof servers === "object" &&
      servers !== null &&
      !Array.isArray(servers) &&
      Object.values(servers).every(
        (entry) =>
          typeof entry === "object" && entry !== null && !Array.isArray(entry),
      ))
  );
}

export async function readMcpConfig(
  filePath: string,
): Promise<McpConfigReadResult> {
  if (await isLinkToProjectMcpFile(filePath)) return { status: "missing" };
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf-8");
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : undefined;
    if (code === "ENOENT") return { status: "missing" };
    return {
      status: "unreadable",
      error:
        code === "EACCES" || code === "EPERM"
          ? "permission_denied"
          : "read_failed",
    };
  }

  try {
    const config = parseJsonWithComments<unknown>(raw);
    if (!isMcpConfigDocument(config)) {
      return { status: "invalid", error: "invalid_json", raw };
    }
    return { status: "available", config, raw };
  } catch {
    return { status: "invalid", error: "invalid_json", raw };
  }
}

/**
 * True when a project's `.agentlink/mcp.json` (or `.claude`, `.agents`) is only
 * a link to its root `.mcp.json`. Those servers need approval, so the link must
 * not load them as already trusted. The home folder's own files are personal.
 */
async function isLinkToProjectMcpFile(filePath: string): Promise<boolean> {
  const directory = path.dirname(path.resolve(filePath));
  const owner = path.dirname(directory);
  if (
    !MCP_CONFIG_DIRECTORIES.has(path.basename(directory)) ||
    owner === path.resolve(os.homedir())
  )
    return false;
  try {
    const [target, projectFile] = await Promise.all([
      fs.realpath(filePath),
      fs.realpath(path.join(owner, ".mcp.json")),
    ]);
    return target === projectFile;
  } catch {
    return false;
  }
}

export function globalMcpConfigSources(home = os.homedir()): string[] {
  return [".agents", ".claude", ".agentlink"].map((directory) =>
    path.join(home, directory, "mcp.json"),
  );
}

export function projectMcpConfigSources(projectRoot: string): string[] {
  return [".agents", ".claude", ".agentlink"].map((directory) =>
    path.join(projectRoot, directory, "mcp.json"),
  );
}

export function askAgentMcpConfigSources(home = os.homedir()): string[] {
  return [
    ...globalMcpConfigSources(home),
    path.join(home, ".agentlink", "ask-agent", "mcp.json"),
  ];
}

/** Transport for a server whose merged config never states a `type`. */
export function defaultMcpTransportType(
  config: Readonly<Pick<McpServerConfig, "command" | "url">>,
): "stdio" | "http" {
  return config.url && !config.command ? "http" : "stdio";
}

const workspaceCwd = "${workspaceFolder}";
type McpProject = {
  readonly root: string;
  readonly sources?: readonly string[];
};

export async function loadMcpConfigsFromSources(
  sources: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  project?: McpProject,
): Promise<McpServerConfig[]> {
  const configs = await mergeMcpConfigs(sources, environment, project);
  for (const [name, config] of configs) {
    if (config.type !== "stdio" || config.cwd !== workspaceCwd) continue;
    if (project?.root) config.cwd = path.resolve(project.root);
    else configs.delete(name);
  }
  return Array.from(configs.values());
}

/** Inspect stored settings before launch filtering, including project-only servers. */
export async function inspectMcpConfigsFromSources(sources: readonly string[]) {
  const configs = await mergeMcpConfigs(sources, process.env);
  return Array.from(configs.values());
}

async function mergeMcpConfigs(
  sources: readonly string[],
  environment: NodeJS.ProcessEnv,
  project?: McpProject,
): Promise<Map<string, McpServerConfig>> {
  const merged = new Map<string, McpServerConfig>();
  const explicitTypes = new Set<string>();
  const canonical = async (filePath: string) =>
    await fs.realpath(filePath).catch(() => path.resolve(filePath));
  // Only hosts that request project provenance supply a project source list.
  const globalSourceCount = sources.length - (project?.sources?.length ?? 0);
  const globalSources = new Set(
    await Promise.all(sources.slice(0, globalSourceCount).map(canonical)),
  );
  const seen = new Set<string>();
  for (const [index, filePath] of sources.entries()) {
    const canonicalPath = await canonical(filePath);
    if (seen.has(canonicalPath)) continue;
    seen.add(canonicalPath);
    const projectSource =
      project &&
      index >= globalSourceCount &&
      !globalSources.has(canonicalPath);
    const read = await readMcpConfig(filePath);
    if (read.status !== "available" || !read.config?.mcpServers) continue;

    for (const [name, raw] of Object.entries(read.config.mcpServers)) {
      const existing = merged.get(name);
      const next: McpServerConfig = {
        name,
        type: existing?.type ?? "stdio",
        command: existing?.command,
        args: existing?.args,
        env: existing?.env,
        url: existing?.url,
        oauthForceDcr:
          typeof raw.oauthForceDcr === "boolean"
            ? raw.oauthForceDcr
            : existing?.oauthForceDcr,
        timeout: existing?.timeout,
        followReadOnlyTasks:
          typeof raw.followReadOnlyTasks === "boolean"
            ? raw.followReadOnlyTasks
            : existing?.followReadOnlyTasks,
        headers: existing?.headers,
        toolPolicy: existing?.toolPolicy ?? "ask",
        toolDisclosure: existing?.toolDisclosure ?? "auto",
        supportsParallelToolCalls: existing?.supportsParallelToolCalls ?? false,
        allowedTools: existing?.allowedTools,
        promptPolicy: existing?.promptPolicy,
        allowedPrompts: existing?.allowedPrompts,
        modes: existing?.modes,
        disabled: existing?.disabled ?? false,
        protocol: existing?.protocol,
        cwd: existing?.cwd,
      };
      if (raw.type !== undefined) {
        next.type = raw.type as McpServerConfig["type"];
        explicitTypes.add(name);
      }
      if (raw.command !== undefined) next.command = raw.command;
      if (raw.args !== undefined) next.args = raw.args;
      if (typeof raw.cwd === "string" && raw.cwd.trim()) {
        const cwd = raw.cwd.trim();
        next.cwd =
          cwd === workspaceCwd ? cwd : resolveMcpServerCwd(cwd, filePath);
      }
      if (raw.env !== undefined)
        next.env = resolveConfigVars(raw.env, environment);
      if (raw.url !== undefined) next.url = raw.url;
      if (raw.timeout !== undefined) next.timeout = raw.timeout;
      if (raw.headers !== undefined)
        next.headers = resolveConfigVars(raw.headers, environment);
      if (raw.toolPolicy !== undefined)
        next.toolPolicy = raw.toolPolicy === "allow" ? "allow" : "ask";
      if (raw.toolDisclosure !== undefined) {
        next.toolDisclosure =
          raw.toolDisclosure === "inline" ||
          raw.toolDisclosure === "deferred" ||
          raw.toolDisclosure === "auto"
            ? raw.toolDisclosure
            : "auto";
      }
      if (raw.supportsParallelToolCalls !== undefined) {
        next.supportsParallelToolCalls = raw.supportsParallelToolCalls === true;
      }
      if (raw.disabled !== undefined) next.disabled = raw.disabled === true;
      if (raw.protocol !== undefined)
        next.protocol = normalizeMcpProtocolSetting(raw.protocol);
      if (Array.isArray(raw.allowedTools)) {
        next.allowedTools = [...raw.allowedTools];
      }
      if (raw.promptPolicy !== undefined)
        next.promptPolicy = raw.promptPolicy === "allow" ? "allow" : "ask";
      if (Array.isArray(raw.allowedPrompts)) {
        next.allowedPrompts = raw.allowedPrompts.filter(
          (item): item is string => typeof item === "string",
        );
      }
      if (Array.isArray(raw.modes)) {
        next.modes = raw.modes
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
      }
      if (projectSource) {
        next.sourceServerName = name;
        next.sourceProjectRoots = [project.root];
        next.provenance = {
          kind: "native",
          sourceServerName: name,
          sourceProjectIds: [],
          sourceProjectRoots: [project.root],
        };
      }
      merged.set(name, next);
    }
  }
  for (const [name, config] of merged) {
    if (!explicitTypes.has(name)) config.type = defaultMcpTransportType(config);
  }
  return merged;
}

/**
 * Resolves a configured stdio `cwd`. `~` expands to the home folder; any other
 * relative path resolves against the folder holding the config's
 * `.agentlink`/`.claude`/`.agents` directory (the project root for project
 * sources), not the host process's own working directory.
 */
export function resolveMcpServerCwd(
  cwd: string,
  configFilePath: string,
  home = os.homedir(),
): string {
  if (cwd === "~") return home;
  if (cwd.startsWith("~/")) return path.join(home, cwd.slice(2));
  return path.resolve(mcpConfigOwnerFolder(configFilePath), cwd);
}

const MCP_CONFIG_DIRECTORIES = new Set([".agentlink", ".claude", ".agents"]);

function mcpConfigOwnerFolder(configFilePath: string): string {
  const directory = path.dirname(path.resolve(configFilePath));
  for (let candidate = directory; ;) {
    if (MCP_CONFIG_DIRECTORIES.has(path.basename(candidate)))
      return path.dirname(candidate);
    const parent = path.dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }
  return directory;
}

function resolveConfigVars(
  values: Record<string, string> | undefined,
  environment: NodeJS.ProcessEnv,
): Record<string, string> | undefined {
  if (!values) return undefined;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    resolved[key] = value.replace(/\$\{([^}]+)\}/g, (_, name: string) => {
      return environment[name] ?? "";
    });
  }
  return resolved;
}
