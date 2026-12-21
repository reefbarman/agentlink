import { randomUUID, X509Certificate } from "node:crypto";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { pinFeedbackNode } from "../util/feedbackNode.js";
import type { ProjectScopeResolver } from "../core/workspaceProjects.js";
import {
  feedbackOrigin,
  startFeedbackForwarder,
  type FeedbackDestination,
} from "../util/feedbackForwarder.js";

const command = "agentlink.configureFeedbackForwarding";

/** Consent and credentials come only from interactive UI and SecretStorage,
 * never from a repository setting, a command argument or an agent prompt. */
export async function registerFeedbackForwarding(
  context: vscode.ExtensionContext,
  projects: ProjectScopeResolver,
) {
  const project = () => {
    const all = projects.listProjects();
    return vscode.workspace.isTrusted &&
      !vscode.env.remoteName &&
      !vscode.workspace.workspaceFile &&
      all.length === 1 &&
      all[0]?.rootPath
      ? all[0]
      : undefined;
  };
  const selected = project();
  const storage = context.storageUri;
  const warn = (message: string) => {
    void vscode.window.showWarningMessage(message);
  };
  if (!selected || !storage) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, () =>
        warn("Open one trusted local folder to configure feedback forwarding."),
      ),
    );
    return;
  }
  const key = `feedbackForwarding.v1.${selected.id}`;
  const root = path.join(storage.fsPath, "feedback-outbox");
  let worker: ReturnType<typeof startFeedbackForwarder> | undefined;
  let current: FeedbackDestination | undefined;
  let revision = 0;
  const active = () => project()?.id === selected.id;
  const stop = () => {
    revision++;
    worker?.dispose();
    worker = undefined;
    current = undefined;
  };
  const reload = async () => {
    stop();
    const expected = revision;
    try {
      const raw = await context.secrets.get(key);
      if (!raw || expected !== revision || !active()) return;
      const destination = JSON.parse(raw) as FeedbackDestination;
      worker = startFeedbackForwarder({
        root,
        projectId: selected.id,
        destination,
        active,
        warn,
      });
      current = destination;
    } catch {
      warn(
        "Feedback is local only. Could not open Assistant forwarding configuration or queue.",
      );
    }
  };
  const configure = async () => {
    if (!active()) return;
    const action = await vscode.window.showQuickPick(
      current
        ? [
            "Update connection",
            ...(current.ca ? ["Choose Node fallback"] : []),
            ...(current.node ? ["Remove Node fallback"] : []),
            "Disable forwarding",
          ]
        : ["Enable forwarding"],
      {
        title: `Feedback for ${selected.name}: ${current?.origin ?? "local only"}`,
      },
    );
    if (!action) return;
    const previous = current;
    if (
      previous?.ca &&
      (action === "Choose Node fallback" || action === "Remove Node fallback")
    ) {
      let node: FeedbackDestination["node"];
      if (action === "Choose Node fallback") {
        const [file] =
          (await vscode.window.showOpenDialog({
            canSelectMany: false,
            openLabel: "Select trusted standalone Node executable",
          })) ?? [];
        if (!file || file.scheme !== "file") return;
        const executable = await fs.realpath(file.fsPath);
        const relative = path.relative(
          await fs.realpath(selected.rootPath!),
          executable,
        );
        if (!path.isAbsolute(relative) && !relative.startsWith(`..${path.sep}`))
          return warn(
            "Choose a trusted standalone Node executable outside the project.",
          );
        node = await pinFeedbackNode(executable);
        const consent = await vscode.window.showWarningMessage(
          `Use ${node.executable} for feedback to ${previous.origin}?`,
          {
            modal: true,
            detail: `Only if VS Code cannot process the CA name constraints. This program receives the submit token and filtered report via stdin. Choose a trusted Node installation outside your workspace. SHA-256: ${node.sha256}`,
          },
          "Use Node fallback",
        );
        if (consent !== "Use Node fallback") return;
      }
      if (!active() || previous !== current) return;
      await context.secrets.store(key, JSON.stringify({ ...previous, node }));
      await reload();
      return;
    }
    if (action === "Disable forwarding") {
      stop();
      await context.secrets.delete(key);
      void vscode.window.showInformationMessage(
        "Feedback forwarding disabled. Pending reports will not be sent.",
      );
      return;
    }
    const input = await vscode.window.showInputBox({
      title: "Assistant HTTPS origin",
      placeHolder: "https://assistant.example:8443",
      value: previous?.origin,
      validateInput: (value) =>
        feedbackOrigin(value)
          ? undefined
          : "Enter an HTTPS origin without a path, credentials, query or fragment.",
    });
    const origin = input && feedbackOrigin(input);
    if (!origin) return;
    const trust = await vscode.window.showQuickPick(
      ["Use trusted certificates", "Choose Assistant CA certificate (PEM)"],
      { title: "Verify the Assistant server certificate" },
    );
    if (!trust) return;
    let ca: string | undefined;
    if (trust.startsWith("Choose")) {
      const [file] =
        (await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: "Use verified Assistant CA",
        })) ?? [];
      if (!file || file.scheme !== "file") return;
      const cert = new X509Certificate(await fs.readFile(file.fsPath));
      if (!cert.ca)
        return warn("Choose a CA certificate, not the server certificate.");
      ca = cert.toString();
    }
    const token = await vscode.window.showInputBox({
      title: "Assistant submit-only feedback token",
      password: true,
      validateInput: (value) =>
        /^[\x21-\x7e]{32,512}$/.test(value)
          ? undefined
          : "Enter a 32 to 512 character token without spaces.",
    });
    if (!token) return;
    const reuse = previous && previous.origin === origin && previous.ca === ca;
    const consent = await vscode.window.showWarningMessage(
      `Forward new feedback from ${selected.rootPath} to ${origin}?`,
      {
        modal: true,
        detail:
          "Sends a report ID, tool name, category and redacted summary. Text may still contain sensitive information. Raw tool inputs and results stay local. " +
          (reuse
            ? "Pending reports for this connection will retry."
            : "Previously recorded reports won't be forwarded."),
      },
      "Enable forwarding",
    );
    if (consent !== "Enable forwarding" || !active() || previous !== current)
      return;
    const destination: FeedbackDestination = {
      origin,
      token,
      ca,
      queueId: reuse ? previous.queueId : randomUUID(),
      ...(reuse && previous.node ? { node: previous.node } : {}),
    };
    await context.secrets.store(key, JSON.stringify(destination));
    await reload();
  };
  context.subscriptions.push(
    { dispose: stop },
    context.secrets.onDidChange((event) => {
      if (event.key === key) void reload();
    }),
    vscode.commands.registerCommand(command, () =>
      configure().catch(() =>
        warn(
          "Could not update feedback forwarding. Check the certificate and VS Code secret storage.",
        ),
      ),
    ),
  );
  await reload();
}
