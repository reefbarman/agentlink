import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { parseJsonWithComments } from "@agentlink/protocol/jsonc";
import type { McpManagerServerWriteDraft } from "@agentlink/protocol/mcp-manager";
import {
  buildMcpConfigEntries,
  buildMcpConfigRevision,
  getMcpConfigFilePaths,
  getMcpConfigPaths,
  getMcpConfigSources,
  mutateMcpConfigBatch,
} from "../agent/mcpConfig.js";
import { reviewPortableMcpConfig } from "../agent/portableMcpConfig.js";

const MAX_CONFIG_BYTES = 1024 * 1024;

interface PortableSource {
  label: string;
  file?: string;
  scope: "global" | "project";
}

async function lstatIfPresent(filePath: string) {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return undefined;
    throw error;
  }
}

/** Refuse symlinks and special files before calling the ordinary config reader or writer. */
async function checkConfigPath(filePath: string): Promise<boolean> {
  const parent = await lstatIfPresent(path.dirname(filePath));
  if (!parent) return false;
  if (!parent.isDirectory()) throw new Error("unsafe_config_directory");
  const entry = await lstatIfPresent(filePath);
  if (!entry) return false;
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > MAX_CONFIG_BYTES)
    throw new Error("unsafe_config_file");
  return true;
}

async function readPortableFile(filePath: string): Promise<string | undefined> {
  if (!(await checkConfigPath(filePath))) return undefined;
  const handle = await fs.open(
    filePath,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || entry.nlink !== 1 || entry.size > MAX_CONFIG_BYTES)
      throw new Error("unsafe_config_file");
    const bytes = await handle.readFile();
    if (bytes.length > MAX_CONFIG_BYTES) throw new Error("unsafe_config_file");
    return bytes.toString("utf8");
  } finally {
    await handle.close();
  }
}

async function checkAgentLinkConfigPaths(root: string, target: string) {
  // The manager reads inherited as well as writable configs for its revision.
  for (const file of getMcpConfigPaths(root)) {
    if (file === target || !(await lstatIfPresent(file))) continue;
    // Inherited dotfiles may be managed with symlinks. They are never written.
    const entry = await fs.stat(file);
    if (!entry.isFile() || entry.size > MAX_CONFIG_BYTES)
      throw new Error("unsafe_inherited_config");
  }
  const current = await readPortableFile(target);
  for (const doc of vscode.workspace.textDocuments) {
    if (!doc.isDirty || doc.uri.scheme !== "file") continue;
    const file = doc.uri.fsPath;
    if (path.basename(file).toLowerCase() !== "mcp.json") continue;
    if (
      file === target ||
      (await fs.realpath(file).catch(() => file)) === target
    )
      throw new Error("unsaved_config");
  }
  if (current !== undefined) {
    const parsed = parseJsonWithComments<unknown>(current);
    // Adding mcpServers beside a VS Code servers wrapper would leave an invalid file.
    if (
      parsed &&
      typeof parsed === "object" &&
      Object.hasOwn(parsed, "servers")
    )
      throw new Error("foreign_config");
  }
}

export async function reviewPortableMcpImport(): Promise<void> {
  if (
    !vscode.workspace.isTrusted ||
    !vscode.workspace.workspaceFolders?.some(
      (folder) => folder.uri.scheme === "file",
    )
  ) {
    void vscode.window.showWarningMessage(
      "Open a trusted local workspace folder to review portable MCP servers.",
    );
    return;
  }
  const folder = await vscode.window.showWorkspaceFolderPick({
    placeHolder: "Select the trusted workspace folder for the MCP import",
  });
  if (!folder) return;
  if (folder.uri.scheme !== "file" || !vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage(
      "Portable MCP import requires a trusted local workspace folder.",
    );
    return;
  }

  try {
    const root = await fs.realpath(folder.uri.fsPath);
    const copilotHome =
      process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot");
    const sources: PortableSource[] = [
      {
        label: "Workspace .mcp.json",
        file: path.join(root, ".mcp.json"),
        scope: "project",
      },
      {
        label: "Copilot mcp-config.json",
        file: path.isAbsolute(copilotHome)
          ? path.join(copilotHome, "mcp-config.json")
          : undefined,
        scope: "global",
      },
    ];
    const available = new Map<
      string,
      { source: PortableSource; raw: string }
    >();
    for (const source of sources) {
      try {
        if (!source.file) throw new Error("relative_copilot_home");
        const raw = await readPortableFile(source.file);
        if (raw !== undefined) available.set(source.label, { source, raw });
      } catch {
        void vscode.window.showWarningMessage(
          `${source.label}: could not read a safe config file.`,
        );
      }
    }
    if (available.size === 0) {
      if (!sources.some(({ file }) => file === undefined)) {
        void vscode.window.showInformationMessage(
          "No readable portable MCP configuration found in workspace .mcp.json or Copilot mcp-config.json.",
        );
      }
      return;
    }
    const labels = [...available.keys()];
    const pickedSource =
      labels.length === 1
        ? labels[0]
        : await vscode.window.showQuickPick(labels, {
            placeHolder:
              "Choose a source. Workspace servers stay in this workspace; Copilot servers stay global.",
          });
    const selection = pickedSource && available.get(pickedSource);
    if (!selection) return;
    const { source, raw } = selection;
    const target = getMcpConfigFilePaths(root)[source.scope];
    await checkAgentLinkConfigPaths(root, target);
    const snapshot = await getMcpConfigSources("main", root);
    if (
      snapshot.some(
        (source) =>
          source.readStatus === "invalid" || source.readStatus === "unreadable",
      )
    )
      throw new Error("invalid_config");
    const expectedRevision = buildMcpConfigRevision(snapshot);
    const existing = new Set(
      (await buildMcpConfigEntries("main", root)).map((entry) => entry.name),
    );
    const items = new Map<vscode.QuickPickItem, McpManagerServerWriteDraft>();
    const review = reviewPortableMcpConfig(raw);
    const warnings = review.notes.map((note) => `${source.label}: ${note}`);
    for (const row of review.rows) {
      if (!row.server || existing.has(row.server.name)) {
        const reason = row.server
          ? "already configured in AgentLink"
          : row.notes.join(" ");
        warnings.push(`${source.label}: ${row.name} skipped (${reason}).`);
        continue;
      }
      items.set(
        {
          label: row.name,
          description: `${source.label} · ${row.endpoint ?? "Endpoint hidden"}`,
          detail: row.notes.length ? row.notes.join(" ") : undefined,
        },
        row.server,
      );
    }
    if (warnings.length) {
      const limit = 4;
      void vscode.window.showWarningMessage(
        `${warnings.slice(0, limit).join(" ")}${warnings.length > limit ? ` ${warnings.length - limit} more warning(s).` : ""}`,
      );
    }
    if (items.size === 0) {
      if (!warnings.length)
        void vscode.window.showInformationMessage(
          `No portable MCP servers found in ${source.label}.`,
        );
      return;
    }
    const picked = await vscode.window.showQuickPick([...items.keys()], {
      canPickMany: true,
      ignoreFocusOut: true,
      title: "Review Portable MCP Servers",
      placeHolder:
        "Select servers to import disabled. Arguments and URL paths are hidden.",
    });
    if (!picked?.length) return;
    const selected = picked.flatMap((item) => {
      const server = items.get(item);
      return server ? [server] : [];
    });
    if (selected.length !== picked.length) return;
    if (
      new Set(selected.map((server) => server.name)).size !== selected.length
    ) {
      void vscode.window.showWarningMessage(
        "Select only one definition per MCP server name and try again.",
      );
      return;
    }
    const project = source.scope === "project";
    const action = project
      ? "Copy Disabled to .agentlink/mcp.json"
      : "Import Disabled";
    if (
      (await vscode.window.showWarningMessage(
        `${project ? "Copy" : "Import"} ${selected.length} MCP server(s) into the ${project ? "workspace" : "global"} AgentLink configuration?`,
        {
          modal: true,
          detail: `Destination: ${target}\n\n${project ? "Copied servers replace the live .mcp.json entries of the same name, so later changes to .mcp.json no longer apply to them. To use .mcp.json directly, review its servers in the MCP Manager instead.\n\nCopied" : "Imported"} servers stay disabled until you enable them. Review the source arguments and full endpoint before sharing this file or enabling a server.`,
        },
        action,
      )) !== action
    )
      return;

    if (
      !vscode.workspace.isTrusted ||
      !vscode.workspace.workspaceFolders?.some(
        (entry) => entry.uri.toString() === folder.uri.toString(),
      ) ||
      (await fs.realpath(folder.uri.fsPath)) !== root
    ) {
      void vscode.window.showWarningMessage(
        "The trusted workspace folder changed. Nothing was imported.",
      );
      return;
    }
    await checkAgentLinkConfigPaths(root, target);
    const result = await mutateMcpConfigBatch(
      {
        operationId: randomUUID(),
        profile: "main",
        scope: source.scope,
        expectedRevision,
        operations: selected.map((server) => ({
          kind: "upsert",
          server,
          conflictAction: "skip",
        })),
      },
      root,
    );
    if (!result.ok) {
      void vscode.window.showWarningMessage(
        result.errors.some((error) => error.code === "config_changed")
          ? "AgentLink MCP settings changed during review. Nothing was imported. Run the review again."
          : "AgentLink could not safely save the MCP import. Nothing was imported.",
      );
      return;
    }
    void vscode.window.showInformationMessage(
      result.configSaved
        ? `Saved disabled MCP server entries in the ${source.scope === "global" ? "global" : "workspace"} AgentLink configuration.`
        : "No MCP server entries were added. Existing settings were kept.",
    );
  } catch {
    // Never surface file contents, parser excerpts, or raw paths from I/O errors.
    void vscode.window.showWarningMessage(
      "AgentLink could not safely review or write the MCP configuration. Check for invalid, unsaved, or linked config files, then try again.",
    );
  }
}
