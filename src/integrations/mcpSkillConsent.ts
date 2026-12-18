import { createHash } from "node:crypto";
import type { McpSkill } from "@agentlink/node-host";
import * as vscode from "vscode";
import type { McpClientHub } from "../agent/McpClientHub.js";
import { stripAnsi } from "../util/ansi.js";

const APPROVALS_KEY = "agentlink.mcpSkillApprovals.v1";
const HASH = /^[a-f0-9]{64}$/;

type Approvals = Map<string, Set<string>>;
type ApprovedSkill = { server: string; skill: McpSkill };
type Snapshot = { version: symbol; skills: Map<string, McpSkill> };
type ServerCatalog = {
  identity: string;
  key: string;
  approved: Map<string, McpSkill>;
  version?: symbol;
  pending?: Promise<Snapshot | undefined>;
};
type WorkspaceCache = {
  servers: Map<string, ServerCatalog>;
  lastRefresh: string;
};

const caches = new WeakMap<
  McpClientHub,
  WeakMap<vscode.Memento, WorkspaceCache>
>();

function cacheFor(hub: McpClientHub, state: vscode.Memento): WorkspaceCache {
  let workspaces = caches.get(hub);
  if (!workspaces) caches.set(hub, (workspaces = new WeakMap()));
  let cache = workspaces.get(state);
  if (!cache) {
    cache = { servers: new Map(), lastRefresh: "[]" };
    workspaces.set(state, cache);
  }
  return cache;
}

function hash(...parts: string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

function sameApprovals(selected: Set<string>, previous?: Set<string>): boolean {
  return (
    selected.size === (previous?.size ?? 0) &&
    [...selected].every((id) => previous?.has(id))
  );
}

function approvalsFor(state: vscode.Memento): Approvals {
  const raw = state.get<unknown>(APPROVALS_KEY);
  const approvals: Approvals = new Map();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return approvals;
  for (const [key, value] of Object.entries(raw)) {
    if (!HASH.test(key) || !Array.isArray(value)) continue;
    const hashes = value.filter(
      (entry): entry is string => typeof entry === "string" && HASH.test(entry),
    );
    if (hashes.length) approvals.set(key, new Set(hashes));
  }
  return approvals;
}

async function saveApprovals(state: vscode.Memento, approvals: Approvals) {
  await state.update(
    APPROVALS_KEY,
    Object.fromEntries(
      [...approvals].map(([key, skills]) => [key, [...skills]]),
    ),
  );
}

function currentServer(
  hub: McpClientHub,
  cache: WorkspaceCache,
  name: string,
): ServerCatalog | undefined {
  const identity = hub.getSkillServerIdentity(name);
  const cached = cache.servers.get(name);
  if (identity === undefined) {
    cache.servers.delete(name);
    return;
  }
  if (cached?.identity === identity) return cached;
  const entry: ServerCatalog = {
    identity,
    key: hash(identity, name),
    approved: new Map(),
  };
  cache.servers.set(name, entry);
  return entry;
}

function connectedServers(hub: McpClientHub): string[] {
  return [
    ...new Set(
      hub
        .getServerInfos()
        .flatMap(({ name, status }) => (status === "connected" ? [name] : [])),
    ),
  ];
}

function uniqueSkills(skills: McpSkill[]): McpSkill[] {
  const byUri = new Map<string, McpSkill | undefined>();
  for (const skill of skills) {
    if (!byUri.has(skill.uri)) byUri.set(skill.uri, skill);
    else if (byUri.get(skill.uri)?.revision !== skill.revision)
      byUri.set(skill.uri, undefined);
  }
  return [...byUri.values()].filter((skill) => skill !== undefined);
}

function listCatalog(
  hub: McpClientHub,
  state: vscode.Memento,
  name: string,
  entry: ServerCatalog,
): Promise<Snapshot | undefined> {
  if (entry.pending) return entry.pending;
  const cache = cacheFor(hub, state);
  const version = Symbol();
  entry.version = version;
  // Keep the previous snapshot visible during unrelated server status changes.
  // Reads independently verify the revision and current connection.
  const pending = Promise.resolve()
    .then(async () => {
      if (
        !vscode.workspace.isTrusted ||
        currentServer(hub, cache, name) !== entry
      )
        return;
      const listed = uniqueSkills(await hub.listSkills(name));
      if (
        !vscode.workspace.isTrusted ||
        currentServer(hub, cache, name) !== entry
      )
        return;
      const skills = new Map(
        listed.map((skill) => [
          hash(entry.key, skill.uri, skill.revision),
          skill,
        ]),
      );
      const approved = approvalsFor(state).get(entry.key);
      entry.approved.clear();
      for (const [id, skill] of skills) {
        if (approved?.has(id)) entry.approved.set(id, skill);
      }
      return { version, skills };
    })
    .catch(() => {
      entry.approved.clear();
      return undefined;
    })
    .finally(() => delete entry.pending);
  entry.pending = pending;
  return pending;
}

export function approvedMcpSkills(
  hub: McpClientHub,
  state: vscode.Memento,
): ApprovedSkill[] {
  const cache = cacheFor(hub, state);
  if (!vscode.workspace.isTrusted) {
    cache.servers.clear();
    return [];
  }
  const approvals = approvalsFor(state);
  const approved: ApprovedSkill[] = [];
  for (const [server, entry] of cache.servers) {
    if (hub.getSkillServerIdentity(server) !== entry.identity) {
      cache.servers.delete(server);
      continue;
    }
    const allowed = approvals.get(entry.key);
    for (const [id, skill] of entry.approved) {
      if (allowed?.has(id)) approved.push({ server, skill });
    }
  }
  return approved;
}

/** Revalidate remembered approvals. Return whether the last refreshed view changed. */
export async function refreshApprovedMcpSkills(
  hub: McpClientHub,
  state: vscode.Memento,
): Promise<boolean> {
  const cache = cacheFor(hub, state);
  if (vscode.workspace.isTrusted) {
    const approvals = approvalsFor(state);
    for (const name of cache.servers.keys()) currentServer(hub, cache, name);
    if (approvals.size) {
      await Promise.all(
        connectedServers(hub).map((name) => {
          const entry = currentServer(hub, cache, name);
          if (entry && approvals.has(entry.key))
            return listCatalog(hub, state, name, entry);
        }),
      );
    }
  }
  const current = JSON.stringify(
    approvedMcpSkills(hub, state)
      .map(({ server, skill }) =>
        hash(cache.servers.get(server)!.key, skill.uri, skill.revision),
      )
      .sort(),
  );
  const changed = cache.lastRefresh !== current;
  cache.lastRefresh = current;
  return changed;
}

/** Quick Picks interpret codicons. Keep server-supplied text plain and bounded. */
function safeText(text: string, limit: number): string {
  const plain = stripAnsi(text.slice(0, limit * 8))
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\$\(/g, "＄(")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(plain);
  return chars.length > limit
    ? `${chars.slice(0, limit - 1).join("")}…`
    : plain;
}

export async function manageMcpSkills(
  hub: McpClientHub,
  state: vscode.Memento,
): Promise<boolean> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage(
      "Trust this workspace before managing MCP skill approvals.",
    );
    return false;
  }
  const cache = cacheFor(hub, state);
  const servers = connectedServers(hub).flatMap((name) => {
    const entry = currentServer(hub, cache, name);
    return entry
      ? [{ label: safeText(name, 120), description: "MCP server", name, entry }]
      : [];
  });
  const revoke = {
    label: "Revoke all MCP skill approvals",
    description: "Includes offline and removed servers",
  };
  const items = approvalsFor(state).size ? [...servers, revoke] : servers;
  if (!items.length) {
    void vscode.window.showInformationMessage(
      "No connected MCP servers offer skills.",
    );
    return false;
  }
  const choice = await vscode.window.showQuickPick(items, {
    title: "Manage Workspace MCP Skills",
    placeHolder: "Choose an MCP server or revoke saved approvals",
  });
  if (!choice || !vscode.workspace.isTrusted) return false;
  if (choice === revoke) {
    const action = "Revoke All";
    if (
      (await vscode.window.showWarningMessage(
        "Revoke all saved MCP skill approvals in this workspace?",
        { modal: true },
        action,
      )) !== action ||
      !vscode.workspace.isTrusted ||
      !approvalsFor(state).size
    )
      return false;
    await saveApprovals(state, new Map());
    cache.servers.clear();
    return true;
  }

  const server = servers.find((item) => item === choice);
  if (!server) return false;
  const { name, entry } = server;
  const { key } = entry;
  const snapshot = await listCatalog(hub, state, name, entry);
  if (!snapshot) {
    void vscode.window.showWarningMessage(
      "The MCP skill catalog is unavailable. You can still revoke saved approvals.",
    );
    return false;
  }
  const allowed = approvalsFor(state).get(key);
  const rows = [...snapshot.skills].map(([id, skill]) => ({
    label: safeText(skill.name, 100) || "Unnamed skill",
    description: `MCP server: ${server.label} · ${safeText(skill.uri, 160)} · ${id.slice(0, 8)}`,
    detail: safeText(skill.description, 200),
    picked: allowed?.has(id) ?? false,
    id,
  }));
  if (!rows.length && !allowed?.size) {
    void vscode.window.showInformationMessage(
      "This MCP server offers no skills.",
    );
    return false;
  }
  const picked = rows.length
    ? await vscode.window.showQuickPick(rows, {
        canPickMany: true,
        title: `Choose MCP Skills from ${server.label}`,
        placeHolder: "Select skills to expose to the agent. Uncheck to revoke.",
      })
    : [];
  if (!picked || !vscode.workspace.isTrusted) return false;
  const selected = new Set(picked.map(({ id }) => id));
  if (sameApprovals(selected, allowed)) return false;
  const action = selected.size
    ? "Save Skill Approvals"
    : "Revoke Server Approvals";
  if (
    (await vscode.window.showWarningMessage(
      selected.size
        ? `Allow ${selected.size} selected skill(s) from MCP server ${server.label}?`
        : `Revoke all skill approvals for MCP server ${server.label}?`,
      {
        modal: true,
        detail:
          "Approved skill names and descriptions are shown to the agent. The agent can load the approved skill instructions on demand. Only these skill revisions are approved in this workspace.",
      },
      action,
    )) !== action ||
    !vscode.workspace.isTrusted
  )
    return false;

  // Recheck after the picker: the server or revisions may have changed while
  // the user was reviewing them. Revocation needs no server response.
  const current = selected.size
    ? await listCatalog(hub, state, name, entry)
    : undefined;
  if (!vscode.workspace.isTrusted) return false;
  if (
    selected.size &&
    (!current ||
      currentServer(hub, cache, name) !== entry ||
      entry.version !== current.version ||
      [...selected].some((id) => !current.skills.has(id)))
  ) {
    void vscode.window.showWarningMessage(
      "The MCP skill catalog changed. Review the current skills before approving them.",
    );
    return false;
  }
  const approvals = approvalsFor(state);
  if (sameApprovals(selected, approvals.get(key))) return false;
  if (selected.size) approvals.set(key, selected);
  else approvals.delete(key);
  await saveApprovals(state, approvals);
  if (
    current &&
    vscode.workspace.isTrusted &&
    currentServer(hub, cache, name) === entry &&
    entry.version === current.version
  ) {
    entry.approved = new Map(
      [...current.skills].filter(([id]) => selected.has(id)),
    );
  }
  return true;
}
