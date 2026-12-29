import {
  describeProjectMcpServer,
  type ProjectMcpReviewRow,
} from "@agentlink/node-host";
import * as vscode from "vscode";

export type ProjectMcpReviewChoice = "approve" | "ignore" | "inspect";

/**
 * Ask the person at this computer whether a `.mcp.json` server may start.
 * Everything from the file is shown as bounded plain text.
 */
export async function askProjectMcpReview(
  row: ProjectMcpReviewRow,
  projectName: string,
): Promise<ProjectMcpReviewChoice | undefined> {
  const choices = new Map<string, ProjectMcpReviewChoice>([
    ["Approve and Connect", "approve"],
    ["Ignore This Version", "ignore"],
    ["Inspect Source", "inspect"],
  ]);
  const picked = await vscode.window.showWarningMessage(
    `Allow "${row.name}" from ${projectName}'s .mcp.json to start?`,
    {
      modal: true,
      detail: describeProjectMcpServer(
        row,
        "Use Inspect Source to see the full definition.",
      ),
    },
    ...choices.keys(),
  );
  return picked ? choices.get(picked) : undefined;
}
