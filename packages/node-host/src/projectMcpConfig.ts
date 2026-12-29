import { createHash } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { parseJsonWithComments } from "@agentlink/protocol/jsonc";
import {
  type McpCanonicalServerDraft,
  validateMcpServerConfig,
} from "@agentlink/protocol/mcp-config-validation";
import type {
  McpProjectFileServerState,
  McpProjectFileSummary,
} from "@agentlink/protocol/mcp-manager";

import { type McpServerConfig, readMcpConfig } from "./mcpConfig.js";
import type {
  ProjectMcpApprovalStore,
  ProjectMcpDecision,
  ProjectMcpDecisionRecord,
} from "./projectMcpApprovalStore.js";
import { isHighConfidenceSecretKey } from "./structuredConfigRedaction.js";

export const PROJECT_MCP_FILENAME = ".mcp.json";

const FINGERPRINT_VERSION = 1;
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_SERVER_NAME = 63;
/** Keeps an unreviewed file from producing unbounded work or rows. */
const MAX_SERVERS = 256;
const MAX_PREVIEW_ARGUMENTS = 12;
const MAX_PREVIEW_TEXT = 120;
/** Editors that truncate before writing expose a briefly empty file. */
const REREAD_DELAY_MS = 150;

const CONNECTION_FIELDS = new Set([
  "type",
  "command",
  "args",
  "cwd",
  "url",
  "serverUrl",
  "env",
  "headers",
  "timeout",
  "disabled",
]);
/** Ignored settings that would change how a server signs in if dropped. */
const UNSUPPORTED_AUTH_FIELDS = ["headersHelper", "oauth", "auth"];
const VARIABLE = /\$(?:\{|[a-z_]\w*)|%[a-z_]\w*%|\{\{/i;
const REFERENCE = /\$\{([a-z_]\w*)\}/gi;
const UNSUPPORTED_REFERENCE = /\$\{|\{\{|%[a-z_]\w*%/i;

export interface ProjectMcpReviewRow {
  readonly name: string;
  readonly state: McpProjectFileServerState;
  /** Why the server cannot start, or what the user should do next. */
  readonly reason?: string;
  readonly transport?: "stdio" | "http" | "sse";
  readonly command?: string;
  readonly origin?: string;
  readonly cwd?: string;
  readonly argumentCount: number;
  readonly argumentPreview: readonly string[];
  /** Some of the definition is not shown, so the source should be inspected. */
  readonly hiddenDetails: boolean;
  readonly envKeys: readonly string[];
  readonly headerKeys: readonly string[];
  readonly variables: readonly string[];
  readonly notes: readonly string[];
  /** Present when a user may decide about this exact definition. */
  readonly review?: ProjectMcpReviewToken;
}

/** Host-only identity of the definition shown to the user. */
export interface ProjectMcpReviewToken {
  readonly key: string;
  readonly root: string;
  readonly name: string;
  readonly fingerprint: string;
  readonly revision: string | undefined;
}

export interface ProjectMcpResolution {
  readonly path: string;
  readonly status: McpProjectFileSummary["status"];
  readonly message?: string;
  readonly rows: readonly ProjectMcpReviewRow[];
  /** Approved, runnable servers. Everything else stays out of the runtime. */
  readonly configs: readonly McpServerConfig[];
}

export interface ResolveProjectMcpRequest {
  readonly projectRoot: string;
  readonly store: ProjectMcpApprovalStore;
  /** False for untrusted folders or when the user turned discovery off. */
  readonly eligible: boolean;
  /** This project's higher-priority files. Any name they mention wins. */
  readonly nativeSources: readonly string[];
  /** Other names this project already declares, such as CLI legacy servers. */
  readonly declaredNames?: Iterable<string>;
  /**
   * Runtime names owned outside this project (sibling folders, plugins). These
   * withhold a server without resetting its approval, because another window
   * may not have the same neighbours.
   */
  readonly occupiedNames?: Iterable<string>;
  readonly environment?: NodeJS.ProcessEnv;
}

interface ParsedServer {
  readonly row: ProjectMcpReviewRow;
  readonly fingerprint?: string;
  readonly draft?: McpCanonicalServerDraft;
  readonly missingVariables?: readonly string[];
}

/**
 * Read a project's root `.mcp.json` as a fallback source. Definitions are
 * returned as reviewable rows; only ones approved for their exact current
 * content become configs. Observing a changed, removed or overridden
 * definition withdraws its approval, so restoring old content asks again.
 */
export async function resolveProjectMcpConfigs(
  request: ResolveProjectMcpRequest,
): Promise<ProjectMcpResolution> {
  try {
    return await resolveOnce(request);
  } catch {
    // Failing to record a withdrawn approval must not leave it usable.
    return {
      path: path.join(request.projectRoot, PROJECT_MCP_FILENAME),
      status: "unavailable",
      message: `Approvals could not be checked or updated, so no .mcp.json server can start. Check access to ${request.store.filePath}, then refresh.`,
      rows: [],
      configs: [],
    };
  }
}

async function resolveOnce(
  request: ResolveProjectMcpRequest,
): Promise<ProjectMcpResolution> {
  const root = await fs.realpath(request.projectRoot);
  const filePath = path.join(root, PROJECT_MCP_FILENAME);
  const empty = (
    status: ProjectMcpResolution["status"],
    message?: string,
  ): ProjectMcpResolution => ({
    path: filePath,
    status,
    ...(message ? { message } : {}),
    rows: [],
    configs: [],
  });

  if (isInside(root, path.resolve(request.store.filePath)))
    return empty(
      "unavailable",
      "Approvals would be stored inside this project, so its .mcp.json servers cannot be approved.",
    );

  let records: ReadonlyMap<string, ProjectMcpDecisionRecord>;
  try {
    records = await request.store.read();
  } catch {
    return empty(
      "unavailable",
      `Saved approvals could not be read safely, so no .mcp.json server can start. Check or remove ${request.store.filePath}.`,
    );
  }
  const rootIdentity = await directoryIdentity(root);
  const keyFor = (name: string) => decisionKey(root, rootIdentity, name);
  const decided = [...records].filter(
    ([key, record]) =>
      record.root === root && record.decision && key === keyFor(record.name),
  );
  const withdraw = async (
    keep: (record: ProjectMcpDecisionRecord) => boolean,
  ) => {
    const stale = decided.filter(([, record]) => !keep(record));
    if (stale.length === 0) return;
    await request.store.clear(
      stale.map(([key, record]) => ({
        key,
        revision: record.revision,
        changed: true,
      })),
    );
    records = await request.store.read();
  };

  if (!request.eligible) {
    await withdraw(() => false);
    return empty("unavailable");
  }

  let read = await readProjectFile(filePath);
  let parsed =
    read.status === "available" ? parseServers(read.raw, root) : undefined;
  if (decided.length > 0 && !parsed?.ok) {
    await new Promise((resolve) => setTimeout(resolve, REREAD_DELAY_MS));
    read = await readProjectFile(filePath);
    parsed =
      read.status === "available" ? parseServers(read.raw, root) : undefined;
  }
  if (read.status === "missing") {
    await withdraw(() => false);
    return empty("missing");
  }
  if (!parsed?.ok) {
    await withdraw(() => false);
    return empty(
      "invalid",
      parsed?.message ??
        "This file could not be read safely. It must be a regular file under 1 MB, not a link.",
    );
  }

  const { declared, nativeUnreadable } = await readDeclaredNames(request);
  const occupied = new Set(request.occupiedNames ?? []);
  const environment = request.environment ?? process.env;

  const fingerprints = new Map(
    parsed.servers.map((server) => [server.row.name, server.fingerprint]),
  );
  await withdraw(
    (record) =>
      fingerprints.get(record.name) === record.fingerprint &&
      !declared.has(record.name),
  );

  const rows: ProjectMcpReviewRow[] = [];
  const configs: McpServerConfig[] = [];
  for (const server of parsed.servers) {
    const { row, draft, fingerprint } = server;
    if (!draft || !fingerprint) {
      rows.push(row);
      continue;
    }
    if (declared.has(row.name) || occupied.has(row.name)) {
      rows.push({
        ...row,
        state: "shadowed",
        reason: declared.has(row.name)
          ? "Another MCP configuration already uses this name and takes priority."
          : "A server from another folder or a plugin is already running under this name.",
      });
      continue;
    }
    const key = keyFor(row.name);
    const stored = records.get(key);
    const record =
      stored?.decision && stored.fingerprint === fingerprint
        ? stored
        : undefined;
    const review: ProjectMcpReviewToken = {
      key,
      root,
      name: row.name,
      fingerprint,
      revision: stored?.revision,
    };
    if (nativeUnreadable) {
      rows.push({
        ...row,
        state: "blocked",
        reason:
          "A higher-priority MCP configuration file could not be read. Fix it first, so its servers keep priority.",
      });
      continue;
    }
    if (draft.disabled) {
      rows.push({
        ...row,
        state: "disabled",
        reason: "Disabled in .mcp.json.",
      });
      continue;
    }
    if (!record) {
      rows.push({
        ...row,
        state: stored?.decision || stored?.changed ? "changed" : "pending",
        review,
      });
      continue;
    }
    if (record.decision === "ignored") {
      rows.push({ ...row, state: "ignored", review });
      continue;
    }
    const missing = row.variables.filter(
      (name) => environment[name] === undefined,
    );
    if (missing.length > 0) {
      rows.push({
        ...row,
        state: "approved",
        reason: `Set ${missing.join(", ")} in the environment, then refresh.`,
        review,
      });
      continue;
    }
    rows.push({ ...row, state: "approved", review });
    configs.push(
      toRuntimeConfig(draft, root, fingerprint, record.grantId!, environment),
    );
  }
  if (configs.length > 0) await request.store.assertWritable();
  return { path: filePath, status: "available", rows, configs };
}

function decisionKey(root: string, rootIdentity: string, name: string): string {
  return createHash("sha256")
    .update(JSON.stringify([root, rootIdentity, PROJECT_MCP_FILENAME, name]))
    .digest("hex");
}

/** Every name this project's higher-priority sources mention. */
async function readDeclaredNames(
  request: ResolveProjectMcpRequest,
): Promise<{ declared: Set<string>; nativeUnreadable: boolean }> {
  const declared = new Set(request.declaredNames ?? []);
  let nativeUnreadable = false;
  for (const source of request.nativeSources) {
    const native = await readMcpConfig(source);
    if (native.status === "invalid" || native.status === "unreadable")
      nativeUnreadable = true;
    if (native.status === "available")
      for (const name of Object.keys(native.config?.mcpServers ?? {}))
        declared.add(name);
  }
  return { declared, nativeUnreadable };
}

/** Whether the files still hold what was reviewed. Reads only, never writes. */
async function reviewedDefinitionIsCurrent(
  request: ResolveProjectMcpRequest,
  token: ProjectMcpReviewToken,
): Promise<boolean> {
  const root = await fs.realpath(request.projectRoot);
  if (
    decisionKey(root, await directoryIdentity(root), token.name) !== token.key
  )
    return false;
  const read = await readProjectFile(path.join(root, PROJECT_MCP_FILENAME));
  const parsed =
    read.status === "available" ? parseServers(read.raw, root) : undefined;
  if (
    !parsed?.ok ||
    !parsed.servers.some(
      (server) =>
        server.row.name === token.name &&
        server.fingerprint === token.fingerprint,
    )
  )
    return false;
  const { declared, nativeUnreadable } = await readDeclaredNames(request);
  return !nativeUnreadable && !declared.has(token.name);
}

/**
 * Save the user's decision about the definition they were shown. The file,
 * competing names and earlier decision are all re-read first. Returns false
 * when any of them changed, in which case the user must review again.
 */
export async function decideProjectMcpServer(
  request: ResolveProjectMcpRequest,
  token: ProjectMcpReviewToken,
  decision: ProjectMcpDecision,
): Promise<boolean> {
  const current = (await resolveProjectMcpConfigs(request)).rows.find(
    (row) => row.name === token.name,
  )?.review;
  if (
    !current ||
    current.key !== token.key ||
    current.fingerprint !== token.fingerprint ||
    current.revision !== token.revision
  )
    return false;
  return Boolean(
    await request.store.decide({
      key: token.key,
      root: token.root,
      name: token.name,
      fingerprint: token.fingerprint,
      decision,
      expectedRevision: token.revision,
      isCurrent: () => reviewedDefinitionIsCurrent(request, token),
    }),
  );
}

/** Withdraw an approval or an ignore, returning the server to review. */
export async function revokeProjectMcpServer(
  request: ResolveProjectMcpRequest,
  name: string,
): Promise<boolean> {
  const row = (await resolveProjectMcpConfigs(request)).rows.find(
    (candidate) => candidate.name === name,
  );
  if (
    !row?.review?.revision ||
    (row.state !== "approved" && row.state !== "ignored")
  )
    return false;
  await request.store.clear([
    { key: row.review.key, revision: row.review.revision },
  ]);
  return true;
}

/** Wire-safe view: no argument values, URL paths, secrets or fingerprints. */
export function summarizeProjectMcpResolution(
  resolution: ProjectMcpResolution,
): McpProjectFileSummary {
  return {
    path: resolution.path,
    status: resolution.status,
    ...(resolution.message ? { message: resolution.message } : {}),
    servers: resolution.rows.map((row) => ({
      name: row.name,
      state: row.state,
      ...(row.reason ? { reason: row.reason } : {}),
      ...(row.transport ? { transport: row.transport } : {}),
      ...(row.origin
        ? { target: row.origin }
        : row.command
          ? { target: displayText(path.basename(row.command)) }
          : {}),
      notes: [...row.notes],
    })),
  };
}

/** What a person should know before approving, as bounded plain text. */
export function describeProjectMcpServer(
  row: ProjectMcpReviewRow,
  inspectHint: string,
): string {
  const list = (label: string, values: readonly string[]) =>
    values.length > 0 ? `${label}: ${values.join(", ")}` : undefined;
  const local = row.transport === "stdio";
  const hiddenCount = row.argumentCount - row.argumentPreview.length;
  return [
    row.state === "changed"
      ? "This definition changed since it was last reviewed.\n"
      : undefined,
    local ? `Command: ${row.command}` : `Server: ${row.origin}`,
    local && row.argumentCount > 0
      ? `Arguments (${row.argumentCount}):\n${row.argumentPreview
          .map((argument) => `  ${argument}`)
          .join("\n")}${hiddenCount > 0 ? `\n  … ${hiddenCount} more` : ""}`
      : undefined,
    row.cwd ? `Working directory: ${row.cwd}` : undefined,
    list("Environment variables set", row.envKeys),
    list("Headers sent", row.headerKeys),
    list("Values read from your environment", row.variables),
    ...row.notes,
    row.hiddenDetails
      ? `\nSome details are not shown here. ${inspectHint}`
      : undefined,
    local
      ? "\nThis runs a program on your computer with your permissions. Approval covers this definition, not the contents of the scripts or packages it runs."
      : "\nThis connects to the server above and sends it the listed headers.",
    "AgentLink will start it again in this project until the definition changes or you revoke it. Its tools still ask before running.",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

/** Whether a config came from a root `.mcp.json` and so needs a live grant. */
export function isProjectFileMcpConfig(
  config: Readonly<Pick<McpServerConfig, "provenance">> | undefined,
): boolean {
  return config?.provenance?.kind === "project-file";
}

/**
 * Name under which per-server grants are remembered. Approvals for a
 * `.mcp.json` server end with the approval that started it, so a replacement
 * using the same name inherits nothing. `@` cannot appear in a server name.
 */
export function mcpGrantServerName(
  serverName: string,
  provenance: unknown,
): string {
  const source = provenance as McpServerConfig["provenance"] | undefined;
  return source?.kind === "project-file"
    ? `${serverName}@${source.grantId}`
    : serverName;
}

/**
 * Name under which sign-in credentials are stored. A `.mcp.json` server never
 * shares credentials with a same-named server from another source or project.
 */
export function mcpCredentialServerName(
  config: Readonly<Pick<McpServerConfig, "name" | "provenance">>,
): string {
  return config.provenance?.kind === "project-file"
    ? `${config.name}@${createHash("sha256")
        .update(config.provenance.projectRoot)
        .digest("hex")
        .slice(0, 16)}`
    : config.name;
}

type FileRead =
  | { readonly status: "available"; readonly raw: string }
  | { readonly status: "missing" | "unsafe" };

async function readProjectFile(filePath: string): Promise<FileRead> {
  let handle: fs.FileHandle | undefined;
  try {
    const before = await fs.lstat(filePath);
    if (!isSafeFile(before)) return { status: "unsafe" };
    handle = await fs.open(
      filePath,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
    const opened = await handle.stat();
    if (
      !isSafeFile(opened) ||
      opened.ino !== before.ino ||
      opened.dev !== before.dev
    )
      return { status: "unsafe" };
    const bytes = await handle.readFile();
    return bytes.length > MAX_CONFIG_BYTES
      ? { status: "unsafe" }
      : { status: "available", raw: bytes.toString("utf8") };
  } catch (error) {
    return {
      status:
        (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
          ? "missing"
          : "unsafe",
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function isSafeFile(stat: {
  isFile(): boolean;
  nlink: number;
  size: number;
}): boolean {
  return stat.isFile() && stat.nlink === 1 && stat.size <= MAX_CONFIG_BYTES;
}

/** Distinguishes a different checkout later placed at the same path. */
async function directoryIdentity(root: string): Promise<string> {
  const stat = await fs.stat(root, { bigint: true });
  return `${stat.ino}:${stat.birthtimeNs}`;
}

function parseServers(
  raw: string,
  root: string,
):
  | { readonly ok: true; readonly servers: readonly ParsedServer[] }
  | { readonly ok: false; readonly message: string } {
  let document: unknown;
  try {
    document = parseJsonWithComments(raw.replace(/^\uFEFF/, ""));
  } catch {
    return { ok: false, message: "This file is not valid JSON." };
  }
  if (!isRecord(document) || !isRecord(document.mcpServers))
    return { ok: false, message: 'Expected an "mcpServers" object.' };
  if (Object.keys(document.mcpServers).length > MAX_SERVERS)
    return {
      ok: false,
      message: `This file defines more than ${MAX_SERVERS} servers.`,
    };
  const duplicates = findDuplicateKeys(raw);
  if (duplicates.root)
    return { ok: false, message: "This file repeats a top-level setting." };
  const names = Object.keys(document.mcpServers);
  return {
    ok: true,
    servers: Object.entries(document.mcpServers).map(([name, entry]) =>
      duplicates.servers.has(name) ||
      names.some((other) => other !== name && other.trim() === name.trim())
        ? invalidServer(name, [
            "This server, or one of its settings, is defined more than once.",
          ])
        : parseServer(name, entry, root),
    ),
  };
}

function parseServer(name: string, entry: unknown, root: string): ParsedServer {
  if (
    name !== name.trim() ||
    name.includes("__") ||
    name.length > MAX_SERVER_NAME
  )
    return invalidServer(name, [
      `Server names must be at most ${MAX_SERVER_NAME} characters, without surrounding spaces or a double underscore.`,
    ]);
  if (!isRecord(entry))
    return invalidServer(name, ["Server configuration must be an object."]);

  const problems: string[] = [];
  const notes: string[] = [];
  const ignored = Object.keys(entry).filter(
    (field) => !CONNECTION_FIELDS.has(field),
  );
  const authFields = ignored.filter((field) =>
    UNSUPPORTED_AUTH_FIELDS.includes(field),
  );
  if (authFields.length > 0)
    problems.push(
      `${authFields.join(", ")} is not supported, so this server could not sign in as intended.`,
    );
  else if (ignored.length > 0)
    notes.push(
      `Ignored settings: ${ignored.slice(0, 8).map(displayText).join(", ")}${ignored.length > 8 ? ", …" : ""}. AgentLink only reads connection settings from this file.`,
    );

  const validation = validateMcpServerConfig(
    name,
    Object.fromEntries(
      Object.entries(entry).filter(([field]) => CONNECTION_FIELDS.has(field)),
    ),
  );
  for (const diagnostic of validation.diagnostics)
    if (diagnostic.severity === "error") problems.push(diagnostic.message);
    else if (diagnostic.severity === "warning") notes.push(diagnostic.message);
  const draft = validation.draft;
  if (!draft || problems.length > 0) return invalidServer(name, problems);

  const secretValues = [
    ...Object.values(draft.env ?? {}),
    ...Object.values(draft.headers ?? {}),
  ];
  if (
    secretValues.some((value) =>
      UNSUPPORTED_REFERENCE.test(value.replace(REFERENCE, "")),
    )
  )
    problems.push("env and headers support only ${NAME} variable references.");
  if (
    [draft.command, draft.cwd, draft.url, ...(draft.args ?? [])].some(
      (value) => value !== undefined && VARIABLE.test(value),
    )
  )
    problems.push(
      "Variables in the command, arguments, working directory or URL are not supported.",
    );
  const url = draft.url ? new URL(draft.url) : undefined;
  if (url && (url.search || url.hash))
    problems.push(
      "URLs with a query or fragment may contain credentials and are not supported.",
    );
  if (draft.args?.some(mayContainCredential))
    problems.push(
      "The arguments may contain a credential. Move it to env with a ${NAME} reference.",
    );
  if (
    [draft.command, draft.cwd, ...(draft.args ?? [])].some((value) =>
      value?.includes("\0"),
    )
  )
    problems.push("The command contains unsupported characters.");
  const cwd =
    draft.type === "stdio" ? path.resolve(root, draft.cwd ?? ".") : undefined;
  if (cwd && !isInside(root, cwd))
    problems.push("The working directory must be inside this project.");
  if (problems.length > 0) return invalidServer(name, problems);

  const variables = [
    ...new Set(
      secretValues.flatMap((value) =>
        [...value.matchAll(REFERENCE)].map((match) => match[1]!),
      ),
    ),
  ].sort();
  const args = draft.args ?? [];
  const argumentPreview = args.slice(0, MAX_PREVIEW_ARGUMENTS).map(displayText);
  const hiddenDetails =
    args.length > MAX_PREVIEW_ARGUMENTS ||
    [draft.command ?? "", ...args].some(
      (value) => displayText(value) !== value,
    ) ||
    Boolean(url && url.pathname !== "/") ||
    secretValues.some((value) => value.replace(REFERENCE, "") !== "");
  return {
    draft: { ...draft, ...(cwd ? { cwd } : {}) },
    fingerprint: createHash("sha256")
      .update(
        JSON.stringify(
          canonicalize([FINGERPRINT_VERSION, entry, draft.type, cwd ?? null]),
        ),
      )
      .digest("hex"),
    row: {
      name,
      state: "pending",
      transport: draft.type,
      ...(draft.command ? { command: displayText(draft.command) } : {}),
      ...(url ? { origin: url.origin } : {}),
      ...(cwd ? { cwd } : {}),
      argumentCount: args.length,
      argumentPreview,
      hiddenDetails,
      envKeys: Object.keys(draft.env ?? {})
        .sort()
        .map(displayText),
      headerKeys: Object.keys(draft.headers ?? {})
        .sort()
        .map(displayText),
      variables,
      notes,
    },
  };
}

function invalidServer(
  name: string,
  problems: readonly string[],
): ParsedServer {
  return {
    row: {
      name: displayText(name) || "(unnamed)",
      state: "invalid",
      reason: problems.join(" "),
      argumentCount: 0,
      argumentPreview: [],
      hiddenDetails: true,
      envKeys: [],
      headerKeys: [],
      variables: [],
      notes: [],
    },
  };
}

function toRuntimeConfig(
  draft: McpCanonicalServerDraft,
  root: string,
  fingerprint: string,
  grantId: string,
  environment: NodeJS.ProcessEnv,
): McpServerConfig {
  const expand = (values: Record<string, string> | undefined) =>
    values &&
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        value.replace(REFERENCE, (_, name: string) => environment[name] ?? ""),
      ]),
    );
  const relativeCommand =
    draft.command &&
    /[\\/]/.test(draft.command) &&
    !path.isAbsolute(draft.command);
  return {
    name: draft.name,
    type: draft.type,
    ...(draft.type === "stdio"
      ? {
          command: relativeCommand
            ? path.resolve(root, draft.command!)
            : draft.command,
          args: draft.args,
          cwd: draft.cwd,
          env: expand(draft.env),
        }
      : { url: draft.url, headers: expand(draft.headers) }),
    timeout: draft.timeout,
    toolPolicy: "ask",
    toolDisclosure: "auto",
    supportsParallelToolCalls: false,
    disabled: false,
    sourceServerName: draft.name,
    sourceProjectRoots: [root],
    provenance: {
      kind: "project-file",
      projectRoot: root,
      sourceServerName: draft.name,
      fingerprint,
      grantId,
    },
  };
}

/** Bounded plain text for untrusted strings, without control or bidi characters. */
function displayText(value: string): string {
  const clean = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "�");
  return clean.length > MAX_PREVIEW_TEXT
    ? `${clean.slice(0, MAX_PREVIEW_TEXT)}…`
    : clean;
}

function mayContainCredential(argument: string): boolean {
  const key = argument.replace(/^--?/, "").split(/[:=]/, 1)[0] ?? "";
  return (
    isHighConfidenceSecretKey(key) ||
    /^(?:token|auth|authorization|cookie|credential|secret)$/i.test(key) ||
    /(?:^|[\s=])https?:\/\/[^\s/]*@|(?:^|[\s=])https?:\/\/\S+[?#]|\bBearer\s+/i.test(
      argument,
    )
  );
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!isRecord(value)) return value;
  // Entries rather than an object: `__proto__` must affect the fingerprint.
  return {
    object: Object.keys(value)
      .sort()
      .map((key) => [key, canonicalize(value[key])]),
  };
}

/**
 * JSON parsers keep only the last of a repeated key, so what a reader sees and
 * what runs could differ. Reports repeats at the top level and per server.
 */
function findDuplicateKeys(raw: string): {
  root: boolean;
  servers: Set<string>;
} {
  const servers = new Set<string>();
  let root = false;
  const stack: { keys?: Set<string>; key?: string }[] = [];
  const token = /"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[{}[\]]/g;
  for (const match of raw.matchAll(token)) {
    const text = match[0];
    if (text === "{") stack.push({ keys: new Set() });
    else if (text === "[") stack.push({});
    else if (text === "}" || text === "]") stack.pop();
    else if (text.startsWith('"')) {
      const frame = stack.at(-1);
      const after = raw
        .slice(match.index + text.length)
        .match(/^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/)![0].length;
      if (!frame?.keys || raw[match.index + text.length + after] !== ":")
        continue;
      const key = JSON.parse(text) as string;
      const repeated = frame.keys.has(key);
      frame.keys.add(key);
      frame.key = key;
      if (!repeated) continue;
      if (stack.length === 1) root = true;
      else if (stack[0]?.key === "mcpServers") servers.add(stack[1]!.key!);
    }
  }
  return { root, servers };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
