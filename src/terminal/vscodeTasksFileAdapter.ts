import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";

import {
  HOST_TERMINAL_TASKS_RELATIVE_PATH,
  MAX_HOST_TERMINAL_TASKS_FILE_BYTES,
} from "./hostTerminalTasks.js";

export interface VscodeTasksFileAdapter {
  resolveProjectRoot(activeTerminalCwd?: string): Promise<string | undefined>;
  /** Resolves without prompting; undefined when the project is ambiguous. */
  findProjectRoot(activeTerminalCwd?: string): string | undefined;
  /** Fires when a tasks file, the open folders, or workspace trust changes. */
  watch(onChange: () => void): vscode.Disposable;
  read(projectRoot: string): Promise<string | undefined>;
  open(projectRoot: string, template: string): Promise<void>;
}

function localWorkspaceFolders(): readonly vscode.WorkspaceFolder[] {
  return (vscode.workspace.workspaceFolders ?? []).filter(
    ({ uri }) => uri.scheme === "file",
  );
}

function findProjectRoot(activeTerminalCwd?: string): string | undefined {
  if (activeTerminalCwd) {
    const owner = vscode.workspace.getWorkspaceFolder(
      vscode.Uri.file(activeTerminalCwd),
    );
    if (owner?.uri.scheme === "file") return owner.uri.fsPath;
  }
  const folders = localWorkspaceFolders();
  return folders.length === 1 ? folders[0]?.uri.fsPath : undefined;
}

export function createVscodeTasksFileAdapter(): VscodeTasksFileAdapter {
  return {
    async resolveProjectRoot(activeTerminalCwd) {
      const found = findProjectRoot(activeTerminalCwd);
      if (found || localWorkspaceFolders().length === 0) return found;
      return (await vscode.window.showWorkspaceFolderPick())?.uri.fsPath;
    },

    findProjectRoot,

    watch(onChange) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        `**/${HOST_TERMINAL_TASKS_RELATIVE_PATH}`,
      );
      return vscode.Disposable.from(
        watcher,
        watcher.onDidCreate(onChange),
        watcher.onDidChange(onChange),
        watcher.onDidDelete(onChange),
        vscode.workspace.onDidChangeWorkspaceFolders(onChange),
        vscode.workspace.onDidGrantWorkspaceTrust(onChange),
      );
    },

    async read(projectRoot) {
      const taskPath = path.join(
        projectRoot,
        HOST_TERMINAL_TASKS_RELATIVE_PATH,
      );
      try {
        const handle = await fs.open(taskPath, "r");
        try {
          const stat = await handle.stat();
          if (stat.size > MAX_HOST_TERMINAL_TASKS_FILE_BYTES) {
            throw new Error("tasks.json exceeds the 256 KB limit");
          }
          return await handle.readFile("utf8");
        } finally {
          await handle.close();
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      }
    },

    async open(projectRoot, template) {
      const taskPath = path.join(
        projectRoot,
        HOST_TERMINAL_TASKS_RELATIVE_PATH,
      );
      await fs.mkdir(path.dirname(taskPath), { recursive: true });
      try {
        await fs.writeFile(taskPath, template, { flag: "wx" });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const document = await vscode.workspace.openTextDocument(taskPath);
      await vscode.window.showTextDocument(document);
    },
  };
}
