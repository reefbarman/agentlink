import * as path from "node:path";
import * as vscode from "vscode";

import {
  type IndexStorageEntry,
  listIndexStorage,
  maintainIndexStorage,
  removeIndexStorage,
} from "./indexStorage.js";

import { getWorkspaceRoots } from "../util/paths.js";

export function registerIndexStorageCommand(
  globalStoragePath: string,
): vscode.Disposable {
  return vscode.commands.registerCommand(
    "agentlink.manageIndexStorage",
    async () => {
      try {
        const roots = getWorkspaceRoots();
        const entries = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: "Measuring AgentLink index storage",
          },
          () => listIndexStorage(globalStoragePath, roots),
        );
        if (entries.length === 0) {
          await vscode.window.showInformationMessage(
            "No AgentLink workspace index stores found.",
          );
          return;
        }
        const orphans = entries.filter(
          (entry) => entry.orphaned && !entry.blockedReason,
        );
        type Item = vscode.QuickPickItem & {
          entry?: IndexStorageEntry;
          removeOrphans?: true;
        };
        const items: Item[] = [];
        if (orphans.length > 0) {
          items.push(
            {
              label: `$(trash) Remove ${orphans.length} orphaned ${orphans.length === 1 ? "index" : "indexes"}`,
              description: formatBytes(
                orphans.reduce((total, entry) => total + entry.bytes, 0),
              ),
              detail: "Delete caches whose workspace folder no longer exists.",
              removeOrphans: true,
            },
            { label: "", kind: vscode.QuickPickItemKind.Separator },
          );
        }
        for (const entry of entries) {
          const notes = [
            ...(entry.orphaned ? ["workspace folder missing"] : []),
            ...(entry.blockedReason
              ? [storageReason(entry.blockedReason)]
              : []),
          ];
          items.push({
            label: entry.workspaceRoot
              ? path.basename(entry.workspaceRoot)
              : "Unknown workspace",
            description: formatBytes(entry.bytes),
            detail: `${entry.workspaceRoot ?? entry.id}${notes.length ? ` (${notes.join("; ")})` : ""}`,
            entry,
          });
        }
        const selected = await vscode.window.showQuickPick(items, {
          title: "AgentLink Index Storage",
          placeHolder: "Select a workspace cache to maintain or remove",
          matchOnDetail: true,
        });
        if (!selected) return;
        if (selected.removeOrphans) {
          await removeOrphanedIndexes(globalStoragePath, orphans);
          return;
        }
        if (!selected.entry) return;
        const entry = selected.entry;
        if (entry.blockedReason) {
          await vscode.window.showWarningMessage(
            storageReason(entry.blockedReason),
          );
          return;
        }
        const action = await vscode.window.showQuickPick(
          [
            {
              label: "Compact and prune",
              detail:
                "Remove duplicate embedding copies from older indexes, then compact and prune old table history.",
            },
            {
              label: "Remove workspace index",
              detail:
                "Delete this cache and its index metadata. Source files are untouched.",
            },
          ],
          { title: selected.label },
        );
        if (!action) return;
        const remove = action.label === "Remove workspace index";
        const confirmLabel = remove
          ? "Other windows closed, remove index"
          : "Other windows closed, compact";
        const confirmed = await vscode.window.showWarningMessage(
          `${remove ? "Remove" : "Maintain"} ${entry.workspaceRoot ?? entry.id}? Close all other VS Code and AgentLink windows first. ${remove ? "Search for this workspace will be unavailable until it is indexed again. Enabled embeddings may incur regeneration cost." : "This does not delete source files or indexed content. Old orphan files may require a cache reset rather than compaction."}`,
          { modal: true },
          confirmLabel,
        );
        if (confirmed !== confirmLabel) return;
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: remove
              ? "Removing AgentLink index"
              : "Maintaining AgentLink index",
          },
          async () => {
            const protectedRoots = getWorkspaceRoots();
            if (remove) {
              await removeIndexStorage(
                globalStoragePath,
                entry.id,
                protectedRoots,
              );
            } else {
              await maintainIndexStorage(
                globalStoragePath,
                entry.id,
                protectedRoots,
              );
            }
          },
        );
        await vscode.window.showInformationMessage(
          remove
            ? "Workspace index cache removed. Source files were not changed."
            : "Index maintenance complete.",
        );
      } catch (error) {
        await vscode.window.showErrorMessage(
          `AgentLink index storage: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );
}

async function removeOrphanedIndexes(
  globalStoragePath: string,
  orphans: IndexStorageEntry[],
): Promise<void> {
  const confirmLabel = "Other windows closed, remove orphaned indexes";
  const total = formatBytes(
    orphans.reduce((sum, entry) => sum + entry.bytes, 0),
  );
  const confirmed = await vscode.window.showWarningMessage(
    `Remove ${orphans.length} orphaned ${orphans.length === 1 ? "index" : "indexes"} (${total})? Their workspace folders no longer exist. Close all other VS Code and AgentLink windows first. A folder on a disconnected drive also counts as missing.`,
    {
      modal: true,
      detail: orphans
        .map((entry) => entry.workspaceRoot ?? entry.id)
        .join("\n"),
    },
    confirmLabel,
  );
  if (confirmed !== confirmLabel) return;
  const failures: string[] = [];
  let removed = 0;
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "Removing orphaned AgentLink indexes",
    },
    async (progress) => {
      const protectedRoots = getWorkspaceRoots();
      for (const entry of orphans) {
        progress.report({
          message: entry.workspaceRoot ?? entry.id,
          increment: 100 / orphans.length,
        });
        try {
          await removeIndexStorage(globalStoragePath, entry.id, protectedRoots);
          removed++;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          failures.push(
            `${entry.workspaceRoot ?? entry.id}: ${storageReason(reason)}`,
          );
        }
      }
    },
  );
  const summary = `Removed ${removed} orphaned ${removed === 1 ? "index" : "indexes"}. Source files were not changed.`;
  if (failures.length > 0) {
    await vscode.window.showWarningMessage(
      `${summary} ${failures.length} could not be removed: ${failures.join("; ")}`,
    );
  } else {
    await vscode.window.showInformationMessage(summary);
  }
}

function storageReason(reason: string): string {
  switch (reason) {
    case "index_storage_protected":
      return "Open this command from another workspace to manage this cache.";
    case "index_storage_writer_active":
      return "An indexer is still using this cache. Close its owning window first.";
    case "index_storage_invalid_lease":
    case "index_storage_unknown_identity":
      return "Cache metadata is invalid or mismatched. Automatic maintenance is blocked.";
    default:
      return reason;
  }
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
}
