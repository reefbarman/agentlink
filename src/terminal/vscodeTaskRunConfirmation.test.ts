import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ showWarningMessage: vi.fn() }));
vi.mock("vscode", () => ({
  window: { showWarningMessage: mocks.showWarningMessage },
}));

import { createVscodeTaskRunConfirmation } from "./vscodeTaskRunConfirmation.js";

function memento() {
  const values = new Map<string, unknown>();
  return {
    get: <T>(key: string, fallback?: T) => (values.get(key) as T) ?? fallback!,
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  };
}

function request(command: string, cwd?: string, projectRoot = "/workspace") {
  return {
    projectRoot,
    task: { id: "task-0", label: "Test", command, ...(cwd ? { cwd } : {}) },
  };
}

describe("toolbar task confirmation", () => {
  beforeEach(() => {
    mocks.showWarningMessage.mockReset();
  });

  it("asks once per command and folder, including after a restart", async () => {
    const state = memento();
    mocks.showWarningMessage.mockResolvedValue("Run");
    const confirm = createVscodeTaskRunConfirmation(state);

    expect(await confirm(request("npm test"))).toBe("run");
    expect(
      await createVscodeTaskRunConfirmation(state)(request("npm test")),
    ).toBe("run");
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(1);

    await confirm(request("npm run changed"));
    await confirm(request("npm test", "packages/app"));
    await confirm(request("npm test", undefined, "/other"));
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(4);
  });

  it("asks when a button takes over a command approved for another", async () => {
    mocks.showWarningMessage.mockResolvedValue("Run");
    const confirm = createVscodeTaskRunConfirmation(memento());
    const deploy = request("npm run deploy");
    await confirm({ ...deploy, task: { ...deploy.task, label: "Deploy" } });
    await confirm(deploy);
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(2);
  });

  it("does not remember a dismissed or edited request", async () => {
    const confirm = createVscodeTaskRunConfirmation(memento());
    mocks.showWarningMessage.mockResolvedValueOnce(undefined);
    expect(await confirm(request("npm test"))).toBe("cancel");
    mocks.showWarningMessage.mockResolvedValueOnce("Open tasks.json");
    expect(await confirm(request("npm test"))).toBe("edit");
    mocks.showWarningMessage.mockResolvedValueOnce("Run");
    expect(await confirm(request("npm test"))).toBe("run");
    expect(mocks.showWarningMessage).toHaveBeenCalledTimes(3);
  });

  it("shows hidden characters and says when a command is shortened", async () => {
    const confirm = createVscodeTaskRunConfirmation(memento());
    await confirm(request(`echo \u202Esafe ${"x".repeat(2_000)}`, "app"));
    const { modal, detail } = mocks.showWarningMessage.mock.calls[0][1];
    expect(modal).toBe(true);
    expect(detail).toContain("echo \\u{202e}safe");
    expect(detail).toContain("Command shortened");
    expect(detail).toContain("Folder: app");
  });
});
