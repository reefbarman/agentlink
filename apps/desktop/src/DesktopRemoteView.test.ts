import {
  DesktopRemoteView,
  clampDesktopRemoteBounds,
} from "./DesktopRemoteView.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { BrowserWindow } from "electron";
import { EventEmitter } from "node:events";

const electron = vi.hoisted(() => ({
  views: [] as any[],
  ipc: null as any,
  remoteSession: null as any,
  openExternal: vi.fn(),
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  electron.ipc = new EventEmitter();
  electron.remoteSession = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
  });
  return {
    ipcMain: electron.ipc,
    shell: { openExternal: electron.openExternal },
    session: { fromPartition: vi.fn(() => electron.remoteSession) },
    WebContentsView: class {
      webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: "http://127.0.0.1:47137/?desktopWorkspace=1" },
        send: vi.fn(),
        loadURL: vi.fn(async () => undefined),
        stop: vi.fn(),
        close: vi.fn(),
        isDestroyed: () => false,
        setWindowOpenHandler: vi.fn(),
      });
      setVisible = vi.fn();
      setBounds = vi.fn();
      constructor(public options: unknown) {
        electron.views.push(this);
      }
    },
  };
});

const target = {
  url: "http://127.0.0.1:47137/?desktopWorkspace=1",
  generation: "one",
};
function fixture() {
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: { url: "http://127.0.0.1:47138/?surface=desktop" },
    send: vi.fn(),
    isDestroyed: () => false,
    getZoomFactor: () => 1.5,
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: (): boolean => false,
    isVisible: () => true,
    getContentSize: () => [1200, 800],
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });
  const discover = vi.fn(async () => target as typeof target | null);
  const remote = new DesktopRemoteView(
    window as unknown as BrowserWindow,
    "http://127.0.0.1:47138",
    discover,
  );
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  const layout = (mode: "ask" | "vscode") =>
    electron.ipc.emit("agentlink:remote:layout", sender, {
      mode,
      bounds: { x: 100, y: 40, width: 900, height: 700 },
    });
  return {
    window,
    contents,
    discover,
    remote,
    sender,
    layout,
    view: electron.views.at(-1),
  };
}
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("native desktop remote composition", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    electron.views.length = 0;
  });
  afterEach(() => {
    electron.ipc.removeAllListeners();
    vi.useRealTimers();
  });

  it("pauses hidden polling and reloads only a changed generation on show", async () => {
    const f = fixture();
    f.layout("vscode");
    await flush();
    f.window.emit("hide");
    f.discover.mockClear();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(f.discover).toHaveBeenCalledTimes(0);
    f.window.emit("show");
    await flush();
    expect(f.discover).toHaveBeenCalledOnce();
    expect(f.view.webContents.loadURL).toHaveBeenCalledOnce();
    f.window.emit("hide");
    f.discover.mockResolvedValue({ ...target, generation: "two" });
    f.window.emit("show");
    await flush();
    expect(f.view.webContents.loadURL).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.discover).toHaveBeenCalledTimes(3);
    f.remote.dispose();
  });

  it("does not rearm a pending check while hidden or poll in Ask on show", async () => {
    const f = fixture();
    f.layout("vscode");
    f.window.emit("hide");
    await flush();
    await vi.advanceTimersByTimeAsync(6000);
    expect(f.discover).toHaveBeenCalledOnce();
    f.layout("ask");
    f.window.emit("show");
    expect(f.discover).toHaveBeenCalledOnce();
    f.remote.dispose();
  });

  it("checks again after an outstanding discovery without loading its stale result", async () => {
    const f = fixture();
    f.layout("vscode");
    f.window.emit("hide");
    const next = { ...target, generation: "two", url: target.url + "&new" };
    f.discover.mockResolvedValue(next);
    f.window.emit("show");
    expect(f.discover).toHaveBeenCalledOnce();
    await flush();
    expect(f.discover).toHaveBeenCalledTimes(2);
    expect(f.view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith(
      next.url,
    );
    f.remote.dispose();
  });

  it("cleans up after the native window is already destroyed", () => {
    const f = fixture();
    f.window.isDestroyed = () => true;
    Object.defineProperty(f.window, "webContents", {
      get: () => {
        throw new Error("Object has been destroyed");
      },
    });
    expect(() => f.window.emit("closed")).not.toThrow();
    expect(f.view.webContents.close).toHaveBeenCalledOnce();
    expect(() => f.remote.dispose()).not.toThrow();
  });

  it("composes an unprivileged view, reuses it across switches, and reloads retry/new generation only", async () => {
    const f = fixture();
    expect(f.view.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      session: electron.remoteSession,
    });
    expect(f.view.options.webPreferences.preload).toMatch(
      /workspace-preload\.cjs$/,
    );
    f.layout("vscode");
    await flush();
    expect(f.view.webContents.loadURL).toHaveBeenCalledExactlyOnceWith(
      target.url,
    );
    expect(f.view.setBounds).toHaveBeenLastCalledWith({
      x: 150,
      y: 60,
      width: 1050,
      height: 740,
    });
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    f.layout("ask");
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    f.layout("vscode");
    await flush();
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.view.webContents.loadURL).toHaveBeenCalledTimes(1);
    electron.ipc.emit("agentlink:remote:retry", f.sender);
    await flush();
    expect(f.view.webContents.loadURL).toHaveBeenCalledTimes(2);
    f.discover.mockResolvedValue({ ...target, generation: "two" });
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.view.webContents.loadURL).toHaveBeenCalledTimes(3);
    f.window.emit("closed");
    expect(f.view.webContents.close).toHaveBeenCalledOnce();
    expect(electron.ipc.listenerCount("agentlink:remote:layout")).toBe(0);
  });

  it("rejects foreign contents, child frames, wrong origins and malformed layouts on every channel", async () => {
    const f = fixture();
    const valid = {
      mode: "vscode",
      bounds: { x: 0, y: 0, width: 100, height: 100 },
    };
    for (const sender of [
      { sender: {}, senderFrame: f.contents.mainFrame },
      { sender: f.contents, senderFrame: { url: f.contents.mainFrame.url } },
      { sender: f.contents, senderFrame: null },
    ]) {
      electron.ipc.emit("agentlink:remote:layout", sender, valid);
      electron.ipc.emit("agentlink:remote:retry", sender);
    }
    f.contents.mainFrame.url = "https://evil.test/";
    electron.ipc.emit("agentlink:remote:layout", f.sender, valid);
    electron.ipc.emit("agentlink:remote:retry", f.sender);
    f.contents.mainFrame.url = "http://127.0.0.1:47138/";
    electron.ipc.emit("agentlink:remote:layout", f.sender, {
      ...valid,
      bounds: { ...valid.bounds, x: NaN },
    });
    await flush();
    expect(f.discover).not.toHaveBeenCalled();
    f.remote.dispose();
  });

  it("denies permissions, popups, redirects and unsafe navigation", async () => {
    electron.openExternal.mockClear();
    const f = fixture();
    f.layout("vscode");
    await flush();
    const openWindow = f.view.webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(openWindow({ url: "https://example.com/popup" })).toEqual({
      action: "deny",
    });
    expect(openWindow({ url: "http://127.0.0.1:47137/" })).toEqual({
      action: "deny",
    });
    expect(electron.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/popup",
    );
    electron.openExternal.mockClear();
    const permission = vi.fn();
    electron.remoteSession.setPermissionRequestHandler.mock.calls.at(-1)[0](
      null,
      "media",
      permission,
    );
    expect(permission).toHaveBeenCalledWith(false);
    expect(
      electron.remoteSession.setPermissionCheckHandler.mock.calls.at(-1)[0](),
    ).toBe(false);
    for (const eventName of ["will-redirect", "will-attach-webview"]) {
      const event = { preventDefault: vi.fn() };
      f.view.webContents.emit(eventName, event, target.url);
      expect(event.preventDefault).toHaveBeenCalled();
    }
    for (const url of [
      "https://example.com",
      "file:///tmp/a",
      "http://127.0.0.1:47138/",
      "http://127.0.0.1:47137/health",
    ]) {
      const event = { preventDefault: vi.fn() };
      f.view.webContents.emit("will-navigate", event, url);
      expect(event.preventDefault).toHaveBeenCalled();
    }
    expect(electron.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://example.com/",
    );
    const event = { preventDefault: vi.fn() };
    f.view.webContents.emit("will-navigate", event, target.url);
    expect(event.preventDefault).not.toHaveBeenCalled();
    f.remote.dispose();
  });

  it("falls back when unavailable and reconnects without reloading a live generation", async () => {
    const f = fixture();
    f.layout("vscode");
    await flush();
    f.discover.mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    expect(f.contents.send).toHaveBeenLastCalledWith("agentlink:remote:state", {
      status: "unavailable",
    });
    f.discover.mockResolvedValue(target);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    expect(f.view.webContents.loadURL).toHaveBeenCalledTimes(1);
    f.layout("ask");
    const calls = f.discover.mock.calls.length;
    await vi.advanceTimersByTimeAsync(9000);
    expect(f.discover).toHaveBeenCalledTimes(calls);
    f.remote.dispose();
  });

  it("keeps failed loads hidden until explicit retry or a new generation", async () => {
    const f = fixture();
    f.view.webContents.loadURL.mockRejectedValueOnce(new Error("failed"));
    f.layout("vscode");
    await flush();
    expect(f.view.setVisible).toHaveBeenLastCalledWith(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.view.webContents.loadURL).toHaveBeenCalledTimes(1);
    electron.ipc.emit("agentlink:remote:retry", f.sender);
    await flush();
    expect(f.view.setVisible).toHaveBeenLastCalledWith(true);
    f.remote.dispose();
  });

  it("relays tabs and actions only between the owning shell and workspace main frames", async () => {
    const f = fixture();
    f.layout("vscode");
    await flush();
    const groups = [
      {
        instanceId: "distinct-window",
        workspaceName: "Project",
        color: "#4ec9b0",
        statusKind: "idle",
        statusLabel: "Completed",
        active: true,
        disconnected: false,
        manageable: true,
        pending: false,
        tabs: [
          {
            tabId: "distinct-tab",
            label: "T2",
            title: "Sidebar chat",
            statusKind: "idle",
            statusLabel: "Completed",
            active: true,
            selectable: true,
            popped: false,
          },
        ],
      },
    ];
    const remoteSender = {
      sender: f.view.webContents,
      senderFrame: f.view.webContents.mainFrame,
    };
    electron.ipc.emit("agentlink:remote:tabs", remoteSender, groups);
    expect(f.view.webContents.send).not.toHaveBeenCalled();
    electron.ipc.emit("agentlink:remote:tabs-subscribe", f.sender);
    expect(f.contents.send).toHaveBeenLastCalledWith(
      "agentlink:remote:tabs",
      groups,
    );
    expect(f.view.webContents.send).toHaveBeenLastCalledWith(
      "agentlink:remote:tabs-hosted",
    );
    for (const action of [
      {
        action: "select",
        instanceId: "distinct-window",
        tabId: "distinct-tab",
      },
      { action: "new", instanceId: "distinct-window" },
      { action: "close", instanceId: "distinct-window", tabId: "distinct-tab" },
    ]) {
      electron.ipc.emit("agentlink:remote:tab-action", f.sender, action);
      expect(f.view.webContents.send).toHaveBeenLastCalledWith(
        "agentlink:remote:tab-action",
        action,
      );
    }
    f.contents.send.mockClear();
    f.view.webContents.send.mockClear();
    electron.ipc.emit("agentlink:remote:tabs", f.sender, groups);
    electron.ipc.emit(
      "agentlink:remote:tabs",
      { ...remoteSender, senderFrame: { url: target.url } },
      groups,
    );
    electron.ipc.emit("agentlink:remote:tabs", remoteSender, [
      { instanceId: "malformed" },
    ]);
    electron.ipc.emit("agentlink:remote:tab-action", remoteSender, {
      action: "new",
      instanceId: "distinct-window",
    });
    expect(f.contents.send).not.toHaveBeenCalled();
    expect(f.view.webContents.send).not.toHaveBeenCalled();
    f.view.webContents.emit(
      "did-start-navigation",
      {},
      target.url,
      false,
      true,
    );
    f.view.webContents.emit(
      "did-fail-load",
      {},
      -3,
      "aborted",
      target.url,
      true,
    );
    expect(f.contents.send).not.toHaveBeenCalled();
    f.view.webContents.emit("did-navigate", {}, target.url);
    expect(f.contents.send).toHaveBeenCalledWith("agentlink:remote:tabs", null);
    electron.ipc.emit("agentlink:remote:tabs", remoteSender, groups);
    f.contents.send.mockClear();
    f.view.webContents.emit("render-process-gone");
    expect(f.contents.send).toHaveBeenCalledWith("agentlink:remote:tabs", null);
    f.remote.dispose();
    expect(electron.ipc.listenerCount("agentlink:remote:tabs")).toBe(0);
  });

  it("clamps zoom-scaled rectangles to content bounds", () => {
    expect(
      clampDesktopRemoteBounds(
        { x: -20, y: -30, width: 2000, height: 1500 },
        [800, 600],
        2,
      ),
    ).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(
      clampDesktopRemoteBounds(
        { x: 900, y: 700, width: 20, height: 20 },
        [800, 600],
        1,
      ),
    ).toEqual({ x: 800, y: 600, width: 0, height: 0 });
  });
});
