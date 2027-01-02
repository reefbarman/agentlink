import { ipcMain, type BrowserWindow, type IpcMainEvent } from "electron";
import type { DesktopRemoteLayout } from "../../../src/shared/desktopBridge.js";

export function isDesktopRemoteLayout(
  value: unknown,
): value is DesktopRemoteLayout {
  if (!value || typeof value !== "object") return false;
  const layout = value as DesktopRemoteLayout;
  return (
    (layout.mode === "ask" ||
      layout.mode === "vscode" ||
      layout.mode === "assistant") &&
    !!layout.bounds &&
    [
      layout.bounds.x,
      layout.bounds.y,
      layout.bounds.width,
      layout.bounds.height,
    ].every((part) => typeof part === "number" && Number.isFinite(part)) &&
    layout.bounds.width >= 0 &&
    layout.bounds.height >= 0
  );
}

export function isTrustedDesktopSender(
  event: IpcMainEvent,
  window: BrowserWindow,
  origin: string,
): boolean {
  try {
    return (
      !window.isDestroyed() &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame &&
      new URL(event.senderFrame.url).origin === origin
    );
  } catch {
    return false;
  }
}

export function bindShellLayout(
  window: BrowserWindow,
  origin: string,
  handlers: {
    report: (previousMode: DesktopRemoteLayout["mode"]) => void;
    resize: () => void;
    reset: () => void;
    close: () => void;
  },
) {
  const contents = window.webContents;
  let layout: DesktopRemoteLayout = {
    mode: "ask",
    bounds: { x: 0, y: 0, width: 0, height: 0 },
  };
  function onLayout(event: IpcMainEvent, value: unknown): void {
    if (
      !isTrustedDesktopSender(event, window, origin) ||
      !isDesktopRemoteLayout(value)
    )
      return;
    const previousMode = layout.mode;
    layout = value;
    handlers.report(previousMode);
  }
  function onNavigation(
    _event: unknown,
    _url: string,
    isInPlace: boolean,
    isMainFrame: boolean,
  ): void {
    if (!isMainFrame || isInPlace) return;
    layout = { ...layout, mode: "ask" };
    handlers.reset();
  }

  ipcMain.on("agentlink:remote:layout", onLayout);
  window.on("resize", handlers.resize);
  window.on("closed", handlers.close);
  contents.on("zoom-changed", handlers.resize);
  contents.on("did-start-navigation", onNavigation);

  return {
    get mode() {
      return layout.mode;
    },
    get bounds() {
      return layout.bounds;
    },
    dispose() {
      ipcMain.removeListener("agentlink:remote:layout", onLayout);
      window.removeListener("resize", handlers.resize);
      window.removeListener("closed", handlers.close);
      contents.removeListener("zoom-changed", handlers.resize);
      contents.removeListener("did-start-navigation", onNavigation);
    },
  };
}
