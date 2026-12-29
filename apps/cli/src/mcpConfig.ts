import { createKeychainSecretStorage } from "@agentlink/node-host";
import {
  type WorkspaceMcpConfiguration,
  loadWorkspaceMcpConfiguration,
} from "@agentlink/workspace-host";
import {
  globalMcpConfigSources,
  isProjectFileMcpConfig,
  loadMcpConfigsFromSources,
  PROJECT_MCP_FILENAME,
  ProjectMcpApprovalStore,
  projectMcpConfigSources,
  readMcpConfig,
  type ResolveProjectMcpRequest,
  resolveProjectMcpConfigs,
} from "@agentlink/node-host";
import { parseJsonWithComments } from "@agentlink/protocol/jsonc";
import type { McpServerConfig } from "@agentlink/node-host";
import { randomUUID } from "node:crypto";
import {
  constants as fsConstants,
  promises as fs,
  unwatchFile,
  watchFile,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const SERVER_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
const CREDENTIAL_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_.:/-]{0,127}$/;
const MCP_CREDENTIAL_PREFIX = "cli-mcp-credential:";

interface CliMcpHostConfig {
  readonly schemaVersion: 1;
  readonly trustedProjectServerIds: readonly string[];
  readonly servers: readonly unknown[];
}

export function cliMcpGlobalConfigPath(dataRoot: string): string {
  return path.join(dataRoot, "cli", "mcp.json");
}

export function cliMcpProjectConfigPath(projectRoot: string): string {
  return path.join(projectRoot, ".agentlink", "mcp.json");
}

export async function ensureCliMcpGlobalConfig(
  dataRoot: string,
): Promise<string> {
  const configPath = cliMcpGlobalConfigPath(dataRoot);
  await fs.mkdir(path.dirname(configPath), { recursive: true, mode: 0o700 });
  try {
    const handle = await fs.open(
      configPath,
      fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        fsConstants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(
        `${JSON.stringify(
          {
            schemaVersion: 1,
            trustedProjectServerIds: [],
            servers: [],
          } satisfies CliMcpHostConfig,
          null,
          2,
        )}\n`,
        "utf8",
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
  }
  return configPath;
}

export interface CliMcpProjectConfig {
  readonly legacyConfigPath?: string;
  readonly sharedServerNames: readonly string[];
}

export async function inspectCliMcpProjectConfig(
  projectRoot: string,
): Promise<CliMcpProjectConfig> {
  const projectConfigPath = cliMcpProjectConfigPath(projectRoot);
  const canonicalRoot = await fs.realpath(projectRoot);
  let canonicalConfigPath: string;
  try {
    canonicalConfigPath = await fs.realpath(projectConfigPath);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { sharedServerNames: [] };
    throw error;
  }
  const relative = path.relative(canonicalRoot, canonicalConfigPath);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error("Project MCP config escapes the canonical project root");
  }
  // The path as written, so a link to the root `.mcp.json` is recognized.
  const read = await readMcpConfig(projectConfigPath);
  if (read.status === "missing") return { sharedServerNames: [] };
  if (read.status === "invalid") {
    throw new Error(`Project MCP config is invalid: ${projectConfigPath}`);
  }
  if (read.status === "unreadable") {
    throw new Error(`Project MCP config is unreadable: ${projectConfigPath}`);
  }
  if (read.status === "available" && read.config.mcpServers !== undefined) {
    return { sharedServerNames: Object.keys(read.config.mcpServers) };
  }
  if (read.status === "available") {
    const value = parseJsonWithComments<Record<string, unknown>>(read.raw);
    if (value.schemaVersion !== 1 || !Array.isArray(value.servers)) {
      throw new Error(
        `Project MCP config has no supported format: ${projectConfigPath}`,
      );
    }
  }
  return { legacyConfigPath: projectConfigPath, sharedServerNames: [] };
}

export async function inspectCliSharedMcpServers(
  projectRoot: string,
  environment: NodeJS.ProcessEnv = process.env,
  includeDisabled = false,
): Promise<readonly string[]> {
  const configs = await loadCliSharedMcpServerConfigs(projectRoot, environment);
  return configs
    .filter((config) => includeDisabled || !config.disabled)
    .map((config) => config.name);
}

export async function loadCliSharedMcpServerConfigs(
  projectRoot: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<readonly McpServerConfig[]> {
  await inspectCliMcpProjectConfig(projectRoot);
  const projectSources = projectMcpConfigSources(projectRoot);
  return await loadMcpConfigsFromSources(
    [...globalMcpConfigSources(os.homedir()), ...projectSources],
    environment,
    { root: await fs.realpath(projectRoot), sources: projectSources },
  );
}

export interface CliProjectMcpFileOptions {
  readonly dataRoot: string;
  readonly projectRoot: string;
  readonly environment: NodeJS.ProcessEnv;
  /** The owner's `readProjectMcpConfig` setting. */
  readonly enabled: boolean;
}

/** The CLI's own approvals. An approval given in VS Code does not apply. */
export function cliProjectMcpApprovalsPath(dataRoot: string): string {
  return path.join(dataRoot, "cli", "project-mcp-approvals.json");
}

/** How the CLI resolves a project's `.mcp.json`, behind every other source. */
export async function cliProjectMcpFileRequest(
  options: CliProjectMcpFileOptions,
): Promise<ResolveProjectMcpRequest> {
  const { projectRoot } = options;
  return {
    projectRoot,
    store: new ProjectMcpApprovalStore(
      cliProjectMcpApprovalsPath(options.dataRoot),
    ),
    eligible: options.enabled,
    nativeSources: [
      ...globalMcpConfigSources(os.homedir()),
      ...projectMcpConfigSources(projectRoot),
    ],
    declaredNames: [
      ...(await legacyServerIds(cliMcpGlobalConfigPath(options.dataRoot))),
      ...(await legacyServerIds(cliMcpProjectConfigPath(projectRoot))),
    ],
    environment: options.environment,
  };
}

/** Shared servers plus approved `.mcp.json` ones, which never displace them. */
export async function loadCliMcpServerConfigs(
  options: CliProjectMcpFileOptions,
): Promise<readonly McpServerConfig[]> {
  const shared = await loadCliSharedMcpServerConfigs(
    options.projectRoot,
    options.environment,
  );
  try {
    const { configs } = await resolveProjectMcpConfigs(
      await cliProjectMcpFileRequest(options),
    );
    return [...shared, ...configs];
  } catch {
    // Names already in use are unknown, so withhold only the .mcp.json servers.
    return shared;
  }
}

/**
 * Holds a sign-in to the approval it started with. `.mcp.json` servers are
 * rechecked before every request, since the user may leave a prompt or browser
 * page open for minutes. Other servers are unaffected.
 */
export function guardCliMcpSignIn(
  options: CliProjectMcpFileOptions,
  server: McpServerConfig,
  baseFetch: typeof globalThis.fetch,
): {
  readonly assertCurrent: () => Promise<void>;
  readonly fetch: typeof globalThis.fetch;
} {
  const assertCurrent = async () => {
    if (!isProjectFileMcpConfig(server)) return;
    const current = (await loadCliMcpServerConfigs(options)).find(
      (candidate) => candidate.name === server.name,
    );
    if (JSON.stringify(current) !== JSON.stringify(server))
      throw new Error(
        `Sign-in stopped: '${server.name}' in .mcp.json changed or is no longer approved`,
      );
  };
  return {
    assertCurrent,
    fetch: async (input, init) => {
      await assertCurrent();
      return await baseFetch(input, init);
    },
  };
}

/** Polls, because editors replace files and either one may not exist yet. */
export function watchCliProjectMcpFile(
  options: Pick<CliProjectMcpFileOptions, "dataRoot" | "projectRoot">,
  onChange: () => void,
): () => void {
  const files = [
    path.join(options.projectRoot, PROJECT_MCP_FILENAME),
    cliProjectMcpApprovalsPath(options.dataRoot),
  ];
  for (const file of files)
    watchFile(file, { interval: 1_000, persistent: false }, onChange);
  return () => {
    for (const file of files) unwatchFile(file, onChange);
  };
}

/** Every legacy ID, trusted or not: all of them reserve their name. */
async function legacyServerIds(filePath: string): Promise<string[]> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
  const { servers } = parseJsonWithComments<{ servers?: unknown }>(raw);
  return Array.isArray(servers)
    ? servers.flatMap((server: { id?: unknown } | null) =>
        typeof server?.id === "string" ? [server.id] : [],
      )
    : [];
}

export async function loadCliMcpConfiguration(
  dataRoot: string,
  projectRoot: string,
): Promise<WorkspaceMcpConfiguration> {
  const project = await inspectCliMcpProjectConfig(projectRoot);
  return await loadWorkspaceMcpConfiguration({
    globalConfigPath: await ensureCliMcpGlobalConfig(dataRoot),
    projectRoot,
    projectConfigPath: project.legacyConfigPath,
    shadowedLegacyServerIds: new Set(
      await inspectCliSharedMcpServers(projectRoot, process.env, true),
    ),
  });
}

export async function trustCliProjectMcpServer(
  dataRoot: string,
  serverId: string,
): Promise<void> {
  if (!SERVER_ID_PATTERN.test(serverId)) {
    throw new Error("MCP server ID is invalid");
  }
  const configPath = await ensureCliMcpGlobalConfig(dataRoot);
  const config = parseHostConfig(
    JSON.parse(await fs.readFile(configPath, "utf8")),
  );
  if (config.trustedProjectServerIds.includes(serverId)) return;
  await writeHostConfig(configPath, {
    ...config,
    trustedProjectServerIds: [
      ...config.trustedProjectServerIds,
      serverId,
    ].sort(),
  });
}

export async function setCliMcpCredential(
  credentialId: string,
  value: string,
): Promise<void> {
  if (!CREDENTIAL_ID_PATTERN.test(credentialId)) {
    throw new Error("MCP credential ID is invalid");
  }
  const normalized = value.trim();
  if (!normalized) throw new Error("MCP credential cannot be empty");
  const storage = await createKeychainSecretStorage({
    account: `${MCP_CREDENTIAL_PREFIX}${credentialId}`,
  });
  await storage.store(normalized);
}

export async function resolveCliMcpCredential(
  credentialId: string,
): Promise<string> {
  if (!CREDENTIAL_ID_PATTERN.test(credentialId)) {
    throw new Error("MCP credential ID is invalid");
  }
  const storage = await createKeychainSecretStorage({
    account: `${MCP_CREDENTIAL_PREFIX}${credentialId}`,
  });
  const value = await storage.get();
  if (!value)
    throw new Error(`MCP credential is not configured: ${credentialId}`);
  return value;
}

function parseHostConfig(value: unknown): CliMcpHostConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Global MCP config must be an object");
  }
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    !Array.isArray(record.trustedProjectServerIds) ||
    !record.trustedProjectServerIds.every(
      (item) => typeof item === "string" && SERVER_ID_PATTERN.test(item),
    ) ||
    !Array.isArray(record.servers)
  ) {
    throw new Error("Global MCP config is invalid");
  }
  const keys = Object.keys(record);
  if (
    keys.some(
      (key) =>
        key !== "schemaVersion" &&
        key !== "trustedProjectServerIds" &&
        key !== "servers",
    )
  ) {
    throw new Error("Global MCP config has unknown properties");
  }
  return {
    schemaVersion: 1,
    trustedProjectServerIds: [...record.trustedProjectServerIds],
    servers: [...record.servers],
  };
}

async function writeHostConfig(
  configPath: string,
  config: CliMcpHostConfig,
): Promise<void> {
  const temporary = `${configPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await fs.rename(temporary, configPath);
    await fs.chmod(configPath, 0o600);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}
