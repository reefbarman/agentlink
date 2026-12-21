import { expect, it, vi } from "vitest";
import type { ExtensionContext } from "vscode";
import type { ProjectScopeResolver } from "../core/workspaceProjects.js";
import { registerFeedbackForwarding } from "./feedbackForwarding.js";

const ui = vi.hoisted(() => ({
  showQuickPick: vi.fn(),
  showOpenDialog: vi.fn(),
  showWarningMessage: vi.fn(),
  showInputBox: vi.fn(),
  showInformationMessage: vi.fn(),
  registerCommand: vi.fn(),
  start: vi.fn(),
}));
vi.mock("vscode", () => ({
  workspace: { isTrusted: true },
  env: {},
  window: ui,
  commands: ui,
}));
vi.mock("../util/feedbackForwarder.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../util/feedbackForwarder.js")>()),
  startFeedbackForwarder: ui.start,
}));

it("only starts after interactive consent, retains the queue for token rotation and stops on disable", async () => {
  const secrets = new Map<string, string>();
  const context = {
    storageUri: { fsPath: "/storage" },
    subscriptions: [],
    secrets: {
      onDidChange: vi.fn(),
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => secrets.set(key, value),
      delete: async (key: string) => secrets.delete(key),
    },
  } as unknown as ExtensionContext;
  const project = { id: "project-1234", name: "Project", rootPath: "/project" };
  const catalog = {
    listProjects: () => [project],
  } as unknown as ProjectScopeResolver;
  const dispose = vi.fn();
  ui.start.mockReturnValue({ dispose });
  await registerFeedbackForwarding(context, catalog);
  expect(ui.start).not.toHaveBeenCalled();
  const configure = ui.registerCommand.mock.calls[0]![1];
  const change = async (origin: string, confirm: boolean) => {
    ui.showQuickPick
      .mockResolvedValueOnce("Enable forwarding")
      .mockResolvedValueOnce("Use trusted certificates");
    ui.showInputBox
      .mockResolvedValueOnce(origin)
      .mockResolvedValueOnce("a".repeat(32));
    ui.showWarningMessage.mockResolvedValueOnce(
      confirm ? "Enable forwarding" : undefined,
    );
    await configure();
  };
  await change("https://example.invalid", false);
  expect(secrets.size).toBe(0);
  expect(ui.start).not.toHaveBeenCalled();
  await change("https://example.invalid", true);
  expect(ui.start).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: project.id,
      destination: expect.objectContaining({
        origin: "https://example.invalid",
      }),
    }),
  );
  const queue = () => ui.start.mock.calls.at(-1)![0].destination.queueId;
  const original = queue();
  await change("https://example.invalid", true);
  expect(queue()).toBe(original);
  await change("https://new.invalid", true);
  expect(queue()).not.toBe(original);
  ui.showQuickPick.mockResolvedValueOnce("Disable forwarding");
  await configure();
  expect(dispose).toHaveBeenCalledTimes(3);
  expect(secrets.size).toBe(0);

  const key = `feedbackForwarding.v1.${project.id}`;
  const saved = {
    origin: "https://example.invalid",
    queueId: original,
    ca: "test-ca",
    token: "a".repeat(32),
  };
  secrets.set(key, JSON.stringify(saved));
  project.rootPath = process.cwd();
  await registerFeedbackForwarding(context, catalog);
  const update = ui.registerCommand.mock.calls.at(-1)![1];
  for (const choice of [undefined, "Use Node fallback"]) {
    ui.showQuickPick.mockResolvedValueOnce("Choose Node fallback");
    ui.showOpenDialog.mockResolvedValueOnce([
      { scheme: "file", fsPath: process.execPath },
    ]);
    ui.showWarningMessage.mockResolvedValueOnce(choice);
    await update();
    const stored = JSON.parse(secrets.get(key)!);
    expect(stored).toMatchObject(saved);
    if (choice) expect(stored.node.sha256).toMatch(/^[a-f0-9]{64}$/);
    else expect(stored.node).toBeUndefined();
  }
  ui.showQuickPick.mockResolvedValueOnce("Remove Node fallback");
  await update();
  expect(JSON.parse(secrets.get(key)!)).toEqual(saved);
});
