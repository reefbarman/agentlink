import { readFile } from "node:fs/promises";
import { writeTextFileAtomic } from "../../../src/browser-gateway/atomicFile.js";

const pendingUpdates = new Map<string, Promise<void>>();

export interface DesktopPreferences {
  quickAskShortcut?: string | null;
  /** Records that the first-run login-item default was applied. */
  openAtLoginInitialized?: boolean;
  /** Keep running in the menu bar on Cmd+Q / Ctrl+Q (defaults to true). */
  keepRunningOnQuitShortcut?: boolean;
  automaticUpdateChecks?: boolean;
  /** The AgentLink Assistant's HTTPS origin for the Assistant tab. */
  assistantOrigin?: string;
  /** The Assistant's local CA certificate; `null` once removed. */
  assistantCaPem?: string | null;
}

export async function readDesktopPreferences(
  filePath: string,
): Promise<DesktopPreferences> {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, "utf-8"));
    return parsed && typeof parsed === "object"
      ? (parsed as DesktopPreferences)
      : {};
  } catch {
    return {};
  }
}

export async function updateDesktopPreferences(
  filePath: string,
  update: DesktopPreferences,
): Promise<void> {
  const previous = pendingUpdates.get(filePath) ?? Promise.resolve();
  const save = async () => {
    const current = await readDesktopPreferences(filePath);
    await writeTextFileAtomic(
      filePath,
      `${JSON.stringify({ ...current, ...update }, null, 2)}\n`,
      { mode: 0o600 },
    );
  };
  // A failed save rejects its own caller, not the next update in line.
  const pending = previous.then(save, save);
  pendingUpdates.set(filePath, pending);
  try {
    await pending;
  } finally {
    if (pendingUpdates.get(filePath) === pending) {
      pendingUpdates.delete(filePath);
    }
  }
}
