import type * as vscode from "vscode";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

import type { ReleaseUpdateService } from "../updates/ReleaseUpdateService.js";
import type { downloadReleaseUpdate } from "../updates/releaseInstall.js";
import os from "node:os";
import path from "node:path";
import { registerVscodeReleaseInstall } from "./vscodeReleaseInstall.js";

const mocks = vi.hoisted(() => ({
  commands: new Map<string, () => Promise<void>>(),
  execute: vi.fn(async () => {}),
  confirm: vi.fn(async () => "Install"),
  error: vi.fn(),
  download: vi.fn<typeof downloadReleaseUpdate>(),
  dispose: vi.fn(),
  subscribe: vi.fn<(cancel: () => void) => vscode.Disposable>(),
  release: vi.fn(async () => {}),
  lock: vi.fn(),
  env: { remoteName: undefined as string | undefined },
}));
vi.mock("vscode", () => ({
  env: mocks.env,
  Uri: { file: (file: string) => ({ scheme: "file", fsPath: file }) },
  ProgressLocation: { Notification: 1 },
  commands: {
    registerCommand: (id: string, fn: () => Promise<void>) => {
      mocks.commands.set(id, fn);
      return { dispose() {} };
    },
    executeCommand: mocks.execute,
  },
  window: {
    showWarningMessage: mocks.confirm,
    showInformationMessage: vi.fn(),
    showErrorMessage: mocks.error,
    onDidChangeWindowState: () => ({ dispose() {} }),
    withProgress: async (
      _options: unknown,
      task: (progress: unknown, token: unknown) => Promise<void>,
    ) => task({ report() {} }, { onCancellationRequested: mocks.subscribe }),
  },
}));
vi.mock("../updates/releaseInstall.js", () => ({
  downloadReleaseUpdate: mocks.download,
  acquireInstallLock: async () => {
    mocks.lock();
    return mocks.release;
  },
}));
let directory: string;
beforeEach(async () => {
  vi.clearAllMocks();
  mocks.env.remoteName = undefined;
  directory = await mkdtemp(path.join(os.tmpdir(), "vscode-update-"));
  mocks.confirm.mockResolvedValue("Install");
  mocks.subscribe.mockReturnValue({ dispose: mocks.dispose });
  mocks.download.mockResolvedValue("/tmp/update.vsix");
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});
function setup(development = false, version = "1.0.0") {
  const state = {
    identity: {
      product: "vscode",
      version,
      target: "darwin-arm64",
      development,
    },
    candidate: { version: "1.1.0", tag: "v1.1.0" },
  };
  const service = {
    snapshot: () => state,
    check: vi.fn(async () => state),
  } as unknown as ReleaseUpdateService;
  const publish = vi.fn();
  registerVscodeReleaseInstall(
    { globalStorageUri: { fsPath: directory } } as vscode.ExtensionContext,
    service,
    publish,
  );
  return { publish, service };
}
describe("VS Code self-update", () => {
  it("installs a verified VSIX and does not reload without separate consent", async () => {
    const { publish } = setup();
    await mocks.commands.get("agentlink.installUpdate")!();
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
      "workbench.extensions.installExtension",
      { scheme: "file", fsPath: "/tmp/update.vsix" },
    );
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "ready_to_restart", version: "1.1.0" }),
    );
    expect(
      JSON.parse(
        await readFile(path.join(directory, "updates/installed.json"), "utf8"),
      ).version,
    ).toBe("1.1.0");
  });
  it("reloads only after Reload Window is selected", async () => {
    setup();
    mocks.confirm
      .mockResolvedValueOnce("Install")
      .mockResolvedValueOnce("Reload Window");
    await mocks.commands.get("agentlink.installUpdate")!();
    expect(mocks.execute).toHaveBeenLastCalledWith(
      "workbench.action.reloadWindow",
    );
  });
  it.each(["source", "remote"])(
    "blocks %s installs without downloads",
    async (kind) => {
      const { publish } = setup(kind === "source");
      if (kind === "remote") mocks.env.remoteName = "ssh-remote";
      await mocks.commands.get("agentlink.installUpdate")!();
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({ phase: "blocked" }),
      );
      expect(mocks.download).not.toHaveBeenCalled();
    },
  );
  it("leaves the install untouched when confirmation is cancelled", async () => {
    setup();
    mocks.confirm.mockResolvedValue("");
    await mocks.commands.get("agentlink.installUpdate")!();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.lock).not.toHaveBeenCalled();
  });
  it("discards a VSIX returned after progress cancellation and allows retry", async () => {
    setup();
    const install = mocks.commands.get("agentlink.installUpdate")!;
    const artifact = path.join(directory, "update.vsix");
    await writeFile(artifact, "verified update");
    let finish!: (file: string) => void;
    const download = new Promise<string>((resolve) => {
      finish = resolve;
    });
    mocks.download.mockReturnValueOnce(download);

    const pending = install();
    await vi.waitFor(() => expect(mocks.download).toHaveBeenCalledOnce());
    const { signal } = mocks.download.mock.calls[0][2];
    expect(signal?.aborted).toBe(false);
    mocks.subscribe.mock.calls[0][0]();
    expect(signal?.aborted).toBe(true);

    finish(artifact);
    await pending;

    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledOnce();
    expect(mocks.release).toHaveBeenCalledOnce();
    const record = path.join(directory, "updates/installed.json");
    for (const file of [artifact, record]) {
      await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    }

    await writeFile(artifact, "retried update");
    mocks.download.mockResolvedValueOnce(artifact);
    await install();
    expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(
      "workbench.extensions.installExtension",
      { scheme: "file", fsPath: artifact },
    );
  });
  it("does not install or reload on a download failure", async () => {
    const { publish } = setup();
    mocks.download.mockRejectedValueOnce(new Error("checksum mismatch"));
    await mocks.commands.get("agentlink.installUpdate")!();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "failed",
        message: "checksum mismatch",
      }),
    );
  });
  it("skips installation when another window updates during confirmation", async () => {
    const { publish } = setup();
    mocks.confirm
      .mockImplementationOnce(async () => {
        const updates = path.join(directory, "updates");
        await mkdir(updates, { recursive: true });
        await writeFile(
          path.join(updates, "installed.json"),
          JSON.stringify({ version: "1.2.0", target: "darwin-arm64" }),
        );
        return "Install";
      })
      .mockResolvedValueOnce("");
    await mocks.commands.get("agentlink.installUpdate")!();
    expect(mocks.lock).toHaveBeenCalledOnce();
    expect(mocks.release).toHaveBeenCalledOnce();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "ready_to_restart", version: "1.2.0" }),
    );
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.anything(),
      "Reload Window",
    );
  });
  it("ignores an older install record when running a local build", async () => {
    const updates = path.join(directory, "updates");
    await mkdir(updates, { recursive: true });
    await writeFile(
      path.join(updates, "installed.json"),
      JSON.stringify({ version: "1.1.0", target: "darwin-arm64" }),
    );
    const { publish } = setup(false, "1.1.0+dev.1798767376892.3e8e26fe");
    await mocks.commands.get("agentlink.restartForUpdate")!();
    expect(publish).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
  it("does not reinstall the same version from another window", async () => {
    setup();
    await mocks.commands.get("agentlink.installUpdate")!();
    const { publish } = setup();
    await mocks.commands.get("agentlink.installUpdate")!();
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ phase: "ready_to_restart" }),
    );
  });
});
