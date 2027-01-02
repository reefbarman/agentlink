import * as vscode from "vscode";
import { createHash } from "crypto";

import {
  MIN_MASKABLE_SECRET_LENGTH,
  SecretClipboard,
} from "@agentlink/node-host";

import {
  SecretToolHost,
  type SecretPromptRequest,
} from "../tools/secretTools.js";

const STORAGE_KEY_PREFIX = "agentlink.heldSecrets.v1.";
const PAUSED_BROWSERS_KEY = "agentlink.secretPausedBrowsers.v1";

/**
 * Held secrets belong to one workspace, so another project cannot use them.
 * Empty windows have no workspace identity and would overwrite each other's
 * storage, so they hold secrets in memory only.
 */
export function createVscodeSecretToolHost(
  context: Pick<
    vscode.ExtensionContext,
    "secrets" | "storageUri" | "workspaceState"
  >,
): SecretToolHost {
  const workspace = context.storageUri?.toString();
  const key = `${STORAGE_KEY_PREFIX}${createHash("sha256")
    .update(workspace ?? "")
    .digest("hex")
    .slice(0, 32)}`;
  return new SecretToolHost({
    clipboard: new SecretClipboard(
      workspace === undefined
        ? undefined
        : {
            get: async () => context.secrets.get(key),
            set: async (value) => context.secrets.store(key, value),
            delete: async () => context.secrets.delete(key),
          },
    ),
    isEnabled: () =>
      vscode.workspace
        .getConfiguration("agentlink")
        .get<boolean>("secrets.enabled", true),
    promptForSecret,
    pausedBrowsers: {
      get: () => context.workspaceState.get<string[]>(PAUSED_BROWSERS_KEY, []),
      set: (servers) =>
        context.workspaceState.update(PAUSED_BROWSERS_KEY, [...servers]),
    },
  });
}

/** The value goes straight to the store: no chat message, setting or log. */
function promptForSecret(
  request: SecretPromptRequest,
): Promise<string | undefined> {
  const pasteButton: vscode.QuickInputButton = {
    iconPath: new vscode.ThemeIcon("clippy"),
    tooltip: "Use the clipboard as it is (for keys with several lines)",
  };
  const input = vscode.window.createInputBox();
  input.title = `AgentLink: ${request.replaces ? "replace" : "enter"} the secret ${request.name}`;
  input.prompt = `${request.agentMessage ? `The agent says: ${request.agentMessage} · ` : ""}The agent will not see this value, only its name.`;
  input.placeholder = "Paste or type the value";
  input.password = true;
  input.ignoreFocusOut = true;
  input.buttons = [pasteButton];
  return new Promise((resolve) => {
    const finish = (value: string | undefined) => {
      request.signal?.removeEventListener("abort", cancel);
      resolve(value);
      input.dispose();
    };
    const cancel = () => finish(undefined);
    const accept = (value: string) => {
      if (value.length < MIN_MASKABLE_SECRET_LENGTH) {
        input.validationMessage = `The value must have at least ${MIN_MASKABLE_SECRET_LENGTH} characters, so it can be masked reliably.`;
        return;
      }
      finish(value);
    };
    input.onDidChangeValue(() => {
      input.validationMessage = undefined;
    });
    input.onDidAccept(() => accept(input.value.trim()));
    input.onDidTriggerButton(async () =>
      accept(await vscode.env.clipboard.readText()),
    );
    input.onDidHide(cancel);
    if (request.signal?.aborted) {
      cancel();
      return;
    }
    request.signal?.addEventListener("abort", cancel, { once: true });
    input.show();
  });
}

/** Lets the user see, copy or discard held secrets without an agent. */
export function registerHeldSecretsCommand(
  host: SecretToolHost,
): vscode.Disposable {
  return vscode.commands.registerCommand(
    "agentlink.manageHeldSecrets",
    async () => {
      const secrets = await host.clipboard.list();
      if (secrets.length === 0) {
        void vscode.window.showInformationMessage(
          "AgentLink is not holding any secrets for this workspace.",
        );
        return;
      }
      const picked = await vscode.window.showQuickPick(
        secrets.map((secret) => ({
          id: secret.id,
          label: secret.name,
          description: secret.source,
          detail: `${secret.deliveredAt ? "Sent" : "Not sent yet"} · expires ${new Date(secret.expiresAt).toLocaleString()}`,
        })),
        { title: "Secrets AgentLink is holding for this workspace" },
      );
      if (!picked) return;
      const copy = "Copy to clipboard";
      const discard = "Discard";
      const action = await vscode.window.showQuickPick([copy, discard], {
        title: picked.label,
      });
      if (action === copy) {
        const secret = await host.clipboard.read(picked.label);
        if (secret) await vscode.env.clipboard.writeText(secret.value);
      } else if (action === discard) {
        const answer = await vscode.window.showWarningMessage(
          `Discard ${picked.label}? AgentLink may have the only copy.`,
          { modal: true },
          discard,
        );
        if (answer === discard) {
          await host.clipboard.discard(picked.label, picked.id);
        }
      }
    },
  );
}
