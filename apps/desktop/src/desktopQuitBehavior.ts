import type { MenuItemConstructorOptions } from "electron";

import {
  readDesktopPreferences,
  updateDesktopPreferences,
} from "./desktopPreferences.js";

export const DEFAULT_KEEP_RUNNING_ON_QUIT_SHORTCUT = true;

export interface KeepRunningOnQuitStatus {
  enabled: boolean;
}

export interface QuitMenuItemOptions {
  appName: string;
  keepRunningOnQuitShortcut: boolean;
  onHideToMenuBar: () => void;
  onQuit: () => void;
}

export async function readKeepRunningOnQuitShortcut(
  preferencesPath: string,
): Promise<boolean> {
  const preferences = await readDesktopPreferences(preferencesPath);
  return typeof preferences.keepRunningOnQuitShortcut === "boolean"
    ? preferences.keepRunningOnQuitShortcut
    : DEFAULT_KEEP_RUNNING_ON_QUIT_SHORTCUT;
}

export async function setKeepRunningOnQuitShortcut(
  preferencesPath: string,
  enabled: boolean,
): Promise<KeepRunningOnQuitStatus> {
  await updateDesktopPreferences(preferencesPath, {
    keepRunningOnQuitShortcut: enabled,
  });
  return { enabled };
}

/**
 * Builds the quit section of the application menu. When keeping AgentLink
 * running on Cmd+Q / Ctrl+Q is enabled, the standard quit accelerator hides
 * windows to the menu bar so Quick Ask stays available, while Option+Cmd+Q /
 * Alt+Ctrl+Q (and the tray menu / Dock Quit) still performs a full quit.
 */
export function buildQuitMenuItems(
  options: QuitMenuItemOptions,
): MenuItemConstructorOptions[] {
  if (!options.keepRunningOnQuitShortcut) {
    return [{ role: "quit" }];
  }
  return [
    {
      label: "Close to Menu Bar",
      accelerator: "CommandOrControl+Q",
      click: options.onHideToMenuBar,
    },
    {
      label: `Quit ${options.appName}`,
      accelerator: "Alt+CommandOrControl+Q",
      click: options.onQuit,
    },
  ];
}
