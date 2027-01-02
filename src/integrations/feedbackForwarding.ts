import { randomUUID } from "node:crypto";
import * as path from "node:path";
import * as vscode from "vscode";
import type { FeedbackDecision } from "@agentlink/protocol/sidebar-transport";
import type { ProjectScopeResolver } from "../core/workspaceProjects.js";
import {
  feedbackOrigin,
  sendableFeedback,
  startFeedbackForwarder,
  type FeedbackDestination,
} from "../util/feedbackForwarder.js";

const command = "agentlink.configureFeedbackForwarding";
const SEEN_DECISIONS = "feedbackDecisions.seen.v1";

function validateAddress(value: string) {
  if (/^https:/i.test(value))
    return "Use http:// for LAN feedback, not https://. The Assistant web address is separate.";
  return value.startsWith("http://") && feedbackOrigin(value)
    ? undefined
    : "Enter a private IPv4 address with http:// and the feedback port, without a path.";
}

/** Only the dev-mode UI can opt a trusted local folder into LAN submission. */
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
  if (!selected || !storage) {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, () =>
        vscode.window.showWarningMessage(
          "Open one trusted local folder to configure feedback forwarding.",
        ),
      ),
    );
    return;
  }
  const warn = (message: string) => {
    void vscode.window.showWarningMessage(message);
  };
  const key = `feedbackForwarding.v1.${selected.id}`;
  const root = path.join(storage.fsPath, "feedback-outbox");
  let worker: ReturnType<typeof startFeedbackForwarder> | undefined;
  let current: FeedbackDestination | undefined;
  let revision = 0;
  const active = () => project()?.id === selected.id;
  /** Say once that Assistant is waiting for an answer. */
  const announce = async (decisions: readonly FeedbackDecision[]) => {
    const seen = context.workspaceState.get<string[]>(SEEN_DECISIONS, []);
    const keyOf = ({ id, askedAt }: FeedbackDecision) => `${id}:${askedAt}`;
    const fresh = decisions.filter((item) => !seen.includes(keyOf(item)));
    if (!fresh.length) return;
    await context.workspaceState.update(SEEN_DECISIONS, decisions.map(keyOf));
    const review = "Review";
    const [first] = fresh;
    const picked = await vscode.window.showInformationMessage(
      fresh.length === 1
        ? `AgentLink Assistant needs your decision: ${(first!.question ?? first!.title).slice(0, 200)}`
        : `AgentLink Assistant needs ${fresh.length} decisions from you.`,
      review,
    );
    if (picked === review)
      await vscode.commands.executeCommand("agentLink.statusView.focus");
  };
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
      const destination: FeedbackDestination = JSON.parse(raw);
      current = destination;
      // Retain old credentials and queue for explicit migration, never retry or downgrade them silently.
      if (destination.lanHttp !== true || validateAddress(destination.origin))
        return;
      worker = startFeedbackForwarder({
        root,
        projectId: selected.id,
        destination,
        active,
        warn,
        onDecisions: (decisions) =>
          void announce(decisions).catch(() => undefined),
      });
    } catch {
      warn(
        "Feedback is local only. Could not open Assistant forwarding configuration or queue.",
      );
    }
  };
  const sendEarlier = async () => {
    const chosenWorker = worker;
    const origin = current?.origin;
    const reports = sendableFeedback(selected.id);
    if (!reports.length) {
      void vscode.window.showInformationMessage(
        "There are no complete local reports to send.",
      );
      return;
    }
    const picked = await vscode.window.showQuickPick(
      reports.map(({ payload, timestamp, local }) => ({
        label: payload.summary.replace(/\s+/g, " "),
        description: `${payload.tool} · ${timestamp.slice(0, 10)}${local ? "" : " · another project"}`,
        // What leaves this machine.
        detail: [
          payload.detail,
          payload.suggestion && `Suggested change: ${payload.suggestion}`,
        ]
          .filter(Boolean)
          .join(" "),
        id: payload.id,
        local,
      })),
      {
        canPickMany: true,
        matchOnDescription: true,
        matchOnDetail: true,
        title: "Send earlier feedback reports to Assistant",
        placeHolder:
          "Shown as they will be sent. A report Assistant already has is completed, not duplicated.",
      },
    );
    if (!picked?.length) return;
    const others = picked.filter((report) => !report.local).length;
    const accept = "Send reports";
    const consent = await vscode.window.showWarningMessage(
      `Send ${picked.length} feedback ${picked.length === 1 ? "report" : "reports"} to ${origin}?`,
      {
        modal: true,
        detail: `HTTP is unencrypted. ${others ? `${others} from other projects: check that nothing private is left in the text. ` : ""}Raw tool inputs and results stay local.`,
      },
      accept,
    );
    if (consent !== accept) return;
    if (!active() || !chosenWorker || worker !== chosenWorker) {
      warn("The feedback connection changed. Nothing was sent.");
      return;
    }
    chosenWorker.send(picked.map((report) => report.id));
  };
  const setAllProjects = async (
    { allProjects: _allProjects, ...previous }: FeedbackDestination,
    enable: boolean,
  ) => {
    const expected = revision;
    if (enable) {
      const accept = "Send from every project";
      const consent = await vscode.window.showWarningMessage(
        `Send feedback from every project on this computer to ${previous.origin}?`,
        {
          modal: true,
          detail:
            "HTTP is unencrypted. Includes reports already recorded, and new ones while this folder is open. Reports are sent as written, including any file paths and project names in them. Only recognisable credentials are removed. Raw tool inputs and results stay local. Status checks send every report’s ID and clear reports when pull requests merge or close.",
        },
        accept,
      );
      if (consent !== accept) return;
    }
    if (expected !== revision || !active()) {
      warn("The feedback connection changed. Nothing was saved.");
      return;
    }
    await context.secrets.store(
      key,
      JSON.stringify({ ...previous, ...(enable ? { allProjects: true } : {}) }),
    );
    await reload();
  };
  const configure = async () => {
    if (!active()) return;
    const previous = current;
    if (previous?.lanHttp) {
      const allProjects = previous.allProjects
        ? "Send only this project's reports"
        : "Send reports from every project";
      const action = await vscode.window.showQuickPick(
        [
          "Send earlier reports",
          allProjects,
          "Update connection",
          "Disable forwarding",
        ],
        { title: `Feedback for ${selected.name}: ${previous.origin}` },
      );
      if (!action || previous !== current || !active()) return;
      if (action === "Send earlier reports") return sendEarlier();
      if (action === allProjects)
        return setAllProjects(previous, !previous.allProjects);
      if (action === "Disable forwarding") {
        stop();
        await context.secrets.delete(key);
        void vscode.window.showInformationMessage(
          "Feedback forwarding disabled. Pending reports will not be sent.",
        );
        return;
      }
    }
    const input = await vscode.window.showInputBox({
      title: "LAN feedback address (HTTP only)",
      placeHolder: "http://192.168.1.10:8445",
      value: previous?.lanHttp ? previous.origin : undefined,
      validateInput: validateAddress,
    });
    if (!input || validateAddress(input)) return;
    const origin = feedbackOrigin(input)!;
    const migrate =
      previous !== undefined &&
      previous.origin.startsWith("https:") &&
      new URL(previous.origin).hostname === new URL(origin).hostname;
    const token = migrate
      ? previous.token
      : await vscode.window.showInputBox({
          title: "Assistant feedback token",
          password: true,
          validateInput: (value) =>
            /^[\x21-\x7e]{32,512}$/.test(value)
              ? undefined
              : "Enter a 32 to 512 character token without spaces.",
        });
    if (!token) return;
    const reuse = previous && (migrate || previous.origin === origin);
    const accept = "Enable unencrypted LAN forwarding";
    const consent = await vscode.window.showWarningMessage(
      `Forward feedback from ${selected.rootPath} to ${origin}?`,
      {
        modal: true,
        detail:
          `HTTP is unencrypted. Anyone observing this network can read the ${migrate ? "saved " : ""}feedback token and the reports, and use the token to answer questions Assistant asks you about improvements. Use only on a trusted LAN. Reports are sent as written, including any file paths and project names in them. Only recognisable credentials are removed. Raw tool inputs and results stay local. Status checks send this folder’s report IDs and clear reports when pull requests merge or close. ` +
          (reuse
            ? "Pending reports will retry."
            : "Previous report text stays local."),
      },
      accept,
    );
    if (consent !== accept || !active() || previous !== current) return;
    const destination: FeedbackDestination = {
      origin,
      token,
      lanHttp: true,
      queueId: reuse ? previous.queueId : randomUUID(),
      // Consent was for that address only.
      ...(reuse && previous.allProjects ? { allProjects: true } : {}),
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
          "Could not update feedback forwarding. Check VS Code secret storage.",
        ),
      ),
    ),
  );
  await reload();
}
