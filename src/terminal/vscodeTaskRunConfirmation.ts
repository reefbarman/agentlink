import { createHash } from "node:crypto";
import * as vscode from "vscode";

import type {
  HostTerminalTaskRunConfirmationRequest,
  HostTerminalTaskRunDecision,
} from "./hostTerminalTasks.js";

const APPROVED_TASKS_KEY = "agentlink.terminal.approvedToolbarTasks.v1";
const MAX_APPROVED_TASKS = 200;
const MAX_DISPLAYED_COMMAND_LENGTH = 1_500;
const RUN = "Run";
const OPEN_TASKS_FILE = "Open tasks.json";

function approvalKey({
  projectRoot,
  task,
}: HostTerminalTaskRunConfirmationRequest): string {
  return createHash("sha256")
    .update(
      JSON.stringify([projectRoot, task.label, task.command, task.cwd ?? ""]),
    )
    .digest("hex");
}

/** Makes control and invisible formatting characters visible, so the dialog
 * cannot show something other than what will run. */
function displayText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
    character === "\n"
      ? character
      : `\\u{${character.codePointAt(0)!.toString(16)}}`,
  );
}

/**
 * Asks before running a toolbar task for the first time in a project, and again
 * whenever its label, command or folder changes. The label matters because a
 * button must not quietly take over a command approved for another one.
 * Approvals stay in workspace state, so nothing in the repository can grant them.
 */
export function createVscodeTaskRunConfirmation(
  state: Pick<vscode.Memento, "get" | "update">,
): (
  request: HostTerminalTaskRunConfirmationRequest,
) => Promise<HostTerminalTaskRunDecision> {
  return async (request) => {
    const key = approvalKey(request);
    if (state.get<string[]>(APPROVED_TASKS_KEY, []).includes(key)) return "run";

    const { task } = request;
    const command = displayText(task.command);
    const choice = await vscode.window.showWarningMessage(
      `Run "${displayText(task.label)}" for this project?`,
      {
        modal: true,
        detail: [
          command.length > MAX_DISPLAYED_COMMAND_LENGTH
            ? `${command.slice(0, MAX_DISPLAYED_COMMAND_LENGTH)}…\n(Command shortened. Open tasks.json to see all of it.)`
            : command,
          ...(task.cwd ? [`Folder: ${displayText(task.cwd)}`] : []),
          "Runs in your terminal with your full permissions. You won't be asked again unless this command changes.",
        ].join("\n\n"),
      },
      RUN,
      OPEN_TASKS_FILE,
    );
    if (choice === OPEN_TASKS_FILE) return "edit";
    if (choice !== RUN) return "cancel";

    const approved = state.get<string[]>(APPROVED_TASKS_KEY, []);
    await state.update(
      APPROVED_TASKS_KEY,
      [...approved.filter((existing) => existing !== key), key].slice(
        -MAX_APPROVED_TASKS,
      ),
    );
    return "run";
  };
}
