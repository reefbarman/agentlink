import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: class {},
  globalShortcut: {
    register: vi.fn(() => true),
    unregister: vi.fn(),
  },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  screen: {},
}));

vi.mock("./desktopPreferences.js", () => ({
  readDesktopPreferences: async () => ({ quickAskShortcut: "F8" }),
  updateDesktopPreferences: vi.fn(async () => {}),
}));

const { globalShortcut } = await import("electron");
const { updateDesktopPreferences } = await import("./desktopPreferences.js");
const { DesktopQuickAsk, normalizeQuickAskSubmission } =
  await import("./DesktopQuickAsk.js");

describe("DesktopQuickAsk.setShortcut", () => {
  async function setup() {
    vi.clearAllMocks();
    const onShortcutChanged = vi.fn();
    const ask = new DesktopQuickAsk({
      preferencesPath: "prefs",
      createWindow: vi.fn(),
      openChat: vi.fn(),
      canAsk: vi.fn(),
      openSetup: vi.fn(),
      onShortcutChanged,
      log: vi.fn(),
    });
    await ask.initialize();
    const save = vi.mocked(updateDesktopPreferences);
    save.mockRejectedValueOnce(new Error("read-only"));
    return { ask, save, onShortcutChanged };
  }

  it("persists a retried disable after restoring the previous shortcut", async () => {
    const { ask, save, onShortcutChanged } = await setup();
    await expect(ask.setShortcut(null)).rejects.toThrow("read-only");
    const restored = ask.getShortcutStatus();
    expect(onShortcutChanged).not.toHaveBeenCalled();
    const disabled = await ask.setShortcut(null);
    expect(save).toHaveBeenNthCalledWith(2, "prefs", {
      quickAskShortcut: null,
    });
    expect(restored).toMatchObject({ shortcut: "F8", registered: true });
    expect(globalShortcut.register).toHaveBeenNthCalledWith(
      2,
      "F8",
      expect.any(Function),
    );
    expect(globalShortcut.unregister).toHaveBeenNthCalledWith(2, "F8");
    expect(disabled).toMatchObject({ shortcut: null, registered: false });
    expect(onShortcutChanged).toHaveBeenCalledOnce();
  });

  it("reports an unavailable previous shortcut after a failed replacement", async () => {
    const { ask, onShortcutChanged } = await setup();
    vi.mocked(globalShortcut.register)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    await expect(ask.setShortcut("F9")).rejects.toThrow("read-only");
    expect(globalShortcut.unregister).toHaveBeenCalledWith("F9");
    expect(onShortcutChanged).toHaveBeenCalledOnce();
    expect(ask.getShortcutStatus()).toMatchObject({
      shortcut: "F8",
      registered: false,
    });
  });

  it("runs a queued change after the failed save rolls back", async () => {
    const { ask, save } = await setup();
    const first = ask.setShortcut("F9");
    const second = ask.setShortcut(null);
    await expect(first).rejects.toThrow("read-only");
    await second;
    expect(save).toHaveBeenLastCalledWith("prefs", { quickAskShortcut: null });
    expect(globalShortcut.unregister).toHaveBeenLastCalledWith("F8");
    expect(ask.getShortcutStatus()).toMatchObject({
      shortcut: null,
      registered: false,
    });
  });
});

describe("normalizeQuickAskSubmission", () => {
  it("keeps text, display text, slash label, and media", () => {
    expect(
      normalizeQuickAskSubmission({
        text: "/remember tea over coffee",
        displayText: "[1 image attached]\n/remember tea over coffee",
        slashCommandLabel: "/remember",
        media: [
          {
            name: "a.png",
            mimeType: "image/png",
            base64: "AAAA",
            kind: "image",
          },
        ],
        extra: "dropped",
      }),
    ).toEqual({
      text: "/remember tea over coffee",
      displayText: "[1 image attached]\n/remember tea over coffee",
      slashCommandLabel: "/remember",
      media: [
        { name: "a.png", mimeType: "image/png", base64: "AAAA", kind: "image" },
      ],
    });
  });

  it("accepts media-only messages but rejects empty ones", () => {
    expect(
      normalizeQuickAskSubmission({
        text: "  ",
        media: [
          {
            name: "notes.pdf",
            mimeType: "application/pdf",
            base64: "AAAA",
            kind: "document",
          },
        ],
      }),
    ).not.toBeNull();
    expect(normalizeQuickAskSubmission({ text: "   " })).toBeNull();
  });

  it("rejects malformed payloads", () => {
    expect(normalizeQuickAskSubmission(null)).toBeNull();
    expect(normalizeQuickAskSubmission({ text: 1 })).toBeNull();
    expect(
      normalizeQuickAskSubmission({
        text: "hi",
        media: [
          { name: "x", mimeType: "image/png", base64: "A", kind: "video" },
        ],
      }),
    ).toBeNull();
  });
});
