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
  executeCommand: vi.fn(),
  start: vi.fn(),
  sendable: vi.fn(),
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
  sendableFeedback: ui.sendable,
}));

it("shows earlier reports as they will be sent, and sends only the confirmed selection", async () => {
  const saved = {
    origin: "http://192.168.50.160:8445",
    token: "a".repeat(64),
    lanHttp: true,
    queueId: "queue",
  };
  const context = {
    storageUri: { fsPath: "/storage" },
    subscriptions: [],
    secrets: { onDidChange: vi.fn(), get: async () => JSON.stringify(saved) },
  } as unknown as ExtensionContext;
  const catalog = {
    listProjects: () => [
      { id: "project-1234", name: "Project", rootPath: "/project" },
    ],
  } as unknown as ProjectScopeResolver;
  const send = vi.fn();
  ui.start.mockReturnValue({ dispose: vi.fn(), send });
  const report = (id: string, local: boolean) => ({
    payload: {
      id,
      tool: "read_file",
      category: "bug",
      summary: `Impact ${id}`,
      detail: `Detail ${id}`,
      suggestion: "Do it",
    },
    timestamp: "2026-12-21T07:47:59.882Z",
    local,
  });
  ui.sendable.mockReturnValue([report("one", true), report("two", false)]);
  await registerFeedbackForwarding(context, catalog);
  const configure = ui.registerCommand.mock.calls.at(-1)![1];
  for (const consent of [undefined, "Send reports"]) {
    ui.showQuickPick
      .mockResolvedValueOnce("Send earlier reports")
      .mockImplementationOnce(async (items: unknown[]) => [items[1]]);
    ui.showWarningMessage.mockResolvedValueOnce(consent);
    await configure();
    expect(send).toHaveBeenCalledTimes(consent ? 1 : 0);
  }
  expect(ui.sendable).toHaveBeenCalledWith("project-1234");
  expect(ui.showQuickPick.mock.calls.at(-1)![0]).toMatchObject([
    { label: "Impact one", description: "read_file · 2026-12-21" },
    {
      label: "Impact two",
      description: "read_file · 2026-12-21 · another project",
      detail: "Detail two Suggested change: Do it",
    },
  ]);
  expect(ui.showWarningMessage.mock.calls.at(-1)![1].detail).toContain(
    "1 from other projects",
  );
  expect(send).toHaveBeenCalledWith(["two"]);
  for (const mock of Object.values(ui)) mock.mockReset();
});

it("announces each decision once, across restarts, and opens the sidebar", async () => {
  const saved = {
    origin: "http://192.168.50.160:8445",
    token: "a".repeat(64),
    lanHttp: true,
    queueId: "queue",
  };
  const state = new Map<string, unknown>();
  const context = {
    storageUri: { fsPath: "/storage" },
    subscriptions: [],
    secrets: { onDidChange: vi.fn(), get: async () => JSON.stringify(saved) },
    workspaceState: {
      get: (key: string, fallback: unknown) => state.get(key) ?? fallback,
      update: async (key: string, value: unknown) => state.set(key, value),
    },
  } as unknown as ExtensionContext;
  const catalog = {
    listProjects: () => [
      { id: "project-1234", name: "Project", rootPath: "/project" },
    ],
  } as unknown as ProjectScopeResolver;
  ui.start.mockReturnValue({ dispose: vi.fn() });
  const start = async () => {
    await registerFeedbackForwarding(context, catalog);
    return ui.start.mock.calls.at(-1)![0].onDecisions;
  };
  const first = {
    id: "one",
    askedAt: 1,
    title: "A report",
    question: "Which?",
  };
  const onDecisions = await start();
  onDecisions([]);
  ui.showInformationMessage.mockResolvedValueOnce("Review");
  onDecisions([first]);
  await vi.waitFor(() =>
    expect(ui.executeCommand).toHaveBeenCalledWith(
      "agentLink.statusView.focus",
    ),
  );
  expect(ui.showInformationMessage.mock.calls).toEqual([
    ["AgentLink Assistant needs your decision: Which?", "Review"],
  ]);
  const restarted = await start();
  restarted([first]);
  // Asked again after an answer: that is a new decision.
  restarted([
    { ...first, askedAt: 2 },
    { ...first, id: "two" },
  ]);
  await vi.waitFor(() =>
    expect(ui.showInformationMessage).toHaveBeenCalledTimes(2),
  );
  expect(ui.showInformationMessage.mock.calls.at(-1)![0]).toContain(
    "2 decisions",
  );
  for (const mock of Object.values(ui)) mock.mockReset();
});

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
  const origin = "http://192.168.50.160:8445";
  const accept = "Enable unencrypted LAN forwarding";
  ui.showInputBox.mockResolvedValueOnce("https://192.168.50.160:8445");
  await configure();
  expect(
    ui.showInputBox.mock.calls[0]![0].validateInput(
      "https://192.168.50.160:8445",
    ),
  ).toContain("not https://");
  expect(ui.showOpenDialog).not.toHaveBeenCalled();
  expect(ui.showQuickPick).not.toHaveBeenCalled();
  expect(secrets.size).toBe(0);
  const token = "a".repeat(64);
  ui.showInputBox.mockResolvedValueOnce(origin).mockResolvedValueOnce(token);
  ui.showWarningMessage.mockResolvedValueOnce(accept);
  await configure();
  const key = `feedbackForwarding.v1.${project.id}`;
  const saved = JSON.parse(secrets.get(key)!);
  expect(saved).toMatchObject({ origin, token, lanHttp: true });
  ui.showQuickPick.mockResolvedValueOnce("Update connection");
  ui.showInputBox
    .mockResolvedValueOnce(origin)
    .mockResolvedValueOnce("b".repeat(64));
  ui.showWarningMessage.mockResolvedValueOnce(accept);
  await configure();
  expect(JSON.parse(secrets.get(key)!).queueId).toBe(saved.queueId);
  // Every project needs its own consent, and stays with this address only.
  for (const consent of [undefined, "Send from every project"]) {
    ui.showQuickPick.mockResolvedValueOnce("Send reports from every project");
    ui.showWarningMessage.mockResolvedValueOnce(consent);
    await configure();
    expect(JSON.parse(secrets.get(key)!).allProjects).toBe(
      consent ? true : undefined,
    );
  }
  expect(ui.start.mock.calls.at(-1)![0].destination).toMatchObject({
    queueId: saved.queueId,
    allProjects: true,
  });
  const updateTo = async (address: string) => {
    ui.showQuickPick.mockResolvedValueOnce("Update connection");
    ui.showInputBox.mockResolvedValueOnce(address).mockResolvedValueOnce(token);
    ui.showWarningMessage.mockResolvedValueOnce(accept);
    await configure();
    return JSON.parse(secrets.get(key)!).allProjects;
  };
  expect(await updateTo(origin)).toBe(true);
  ui.showQuickPick.mockResolvedValueOnce("Send only this project's reports");
  await configure();
  expect(JSON.parse(secrets.get(key)!)).not.toHaveProperty("allProjects");
  ui.showQuickPick.mockResolvedValueOnce("Send reports from every project");
  ui.showWarningMessage.mockResolvedValueOnce("Send from every project");
  await configure();
  expect(await updateTo("http://192.168.50.161:8445")).toBeUndefined();
  dispose.mockClear();
  ui.showQuickPick.mockResolvedValueOnce("Disable forwarding");
  await configure();
  expect(dispose).toHaveBeenCalledOnce();
  expect(secrets.size).toBe(0);
  const legacy = {
    origin: "https://192.168.50.160:8443",
    token,
    queueId: saved.queueId,
    ca: "old",
    node: { executable: "old" },
  };
  secrets.set(key, JSON.stringify(legacy));
  ui.start.mockClear();
  await registerFeedbackForwarding(context, catalog);
  expect(ui.start).not.toHaveBeenCalled();
  const migrate = ui.registerCommand.mock.calls.at(-1)![1];
  for (const consent of [undefined, accept]) {
    ui.showInputBox.mockResolvedValueOnce(origin);
    ui.showWarningMessage.mockResolvedValueOnce(consent);
    await migrate();
    expect(JSON.parse(secrets.get(key)!)).toEqual(consent ? saved : legacy);
  }
  expect(ui.start).toHaveBeenCalledOnce();
  expect(ui.showOpenDialog).not.toHaveBeenCalled();
});
