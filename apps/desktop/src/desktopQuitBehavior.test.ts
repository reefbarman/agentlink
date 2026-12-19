import * as path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildQuitMenuItems,
  DEFAULT_KEEP_RUNNING_ON_QUIT_SHORTCUT,
  readKeepRunningOnQuitShortcut,
  setKeepRunningOnQuitShortcut,
} from "./desktopQuitBehavior.js";
import {
  readDesktopPreferences,
  updateDesktopPreferences,
} from "./desktopPreferences.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true })));
});

async function preferencesPath(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "agentlink-quit-behavior-"));
  dirs.push(dir);
  return path.join(dir, "desktop-preferences.json");
}

describe("desktop quit behavior", () => {
  it("defaults to keeping AgentLink running on Cmd+Q / Ctrl+Q", async () => {
    const prefs = await preferencesPath();
    expect(DEFAULT_KEEP_RUNNING_ON_QUIT_SHORTCUT).toBe(true);
    expect(await readKeepRunningOnQuitShortcut(prefs)).toBe(true);
  });

  it("falls back to default when stored preference is invalid", async () => {
    const prefs = await preferencesPath();
    await writeFile(
      prefs,
      JSON.stringify({ keepRunningOnQuitShortcut: "yes" }),
      "utf-8",
    );
    expect(await readKeepRunningOnQuitShortcut(prefs)).toBe(true);
  });

  it("persists toggling keepRunningOnQuitShortcut without disturbing other preferences", async () => {
    const prefs = await preferencesPath();
    await updateDesktopPreferences(prefs, { quickAskShortcut: "Alt+Space" });

    expect(await setKeepRunningOnQuitShortcut(prefs, false)).toEqual({
      enabled: false,
    });
    expect(await readKeepRunningOnQuitShortcut(prefs)).toBe(false);
    expect(await readDesktopPreferences(prefs)).toMatchObject({
      quickAskShortcut: "Alt+Space",
      keepRunningOnQuitShortcut: false,
    });

    expect(await setKeepRunningOnQuitShortcut(prefs, true)).toEqual({
      enabled: true,
    });
    expect(await readKeepRunningOnQuitShortcut(prefs)).toBe(true);
  });

  it("binds CommandOrControl+Q to hiding to the menu bar and Alt+CommandOrControl+Q to quitting when enabled", () => {
    const onHideToMenuBar = vi.fn();
    const onQuit = vi.fn();

    const items = buildQuitMenuItems({
      appName: "AgentLink",
      keepRunningOnQuitShortcut: true,
      onHideToMenuBar,
      onQuit,
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      label: "Close to Menu Bar",
      accelerator: "CommandOrControl+Q",
    });
    expect(items[1]).toMatchObject({
      label: "Quit AgentLink",
      accelerator: "Alt+CommandOrControl+Q",
    });

    items[0]?.click?.({} as never, undefined, {} as never);
    expect(onHideToMenuBar).toHaveBeenCalledTimes(1);
    expect(onQuit).not.toHaveBeenCalled();

    items[1]?.click?.({} as never, undefined, {} as never);
    expect(onQuit).toHaveBeenCalledTimes(1);
  });

  it("restores the standard quit role when disabled", () => {
    const items = buildQuitMenuItems({
      appName: "AgentLink",
      keepRunningOnQuitShortcut: false,
      onHideToMenuBar: vi.fn(),
      onQuit: vi.fn(),
    });

    expect(items).toEqual([{ role: "quit" }]);
  });
});
