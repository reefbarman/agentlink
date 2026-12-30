/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MarkdownImageResolution } from "../../../shared/markdownImageSource";
import { MarkdownImageProvider } from "./MarkdownImage";
import { StreamingText } from "./StreamingText";
import { ToolCallBlock } from "./ToolCallBlock";

const READY: MarkdownImageResolution = {
  status: "ready",
  src: `data:audio/wav;base64,${btoa("RIFF")}`,
  mimeType: "audio/wav",
  name: "door.wav",
};

describe("Markdown audio", () => {
  const play = vi.fn(async () => undefined);
  const createObjectURL = vi.fn((_blob: Blob) => "blob:clip");
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
      () => undefined,
    );
    Object.assign(URL, { createObjectURL, revokeObjectURL });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function view(
    resolve: () => Promise<MarkdownImageResolution>,
    text = "![Door slam](sfx/door.wav)",
  ) {
    return (
      <MarkdownImageProvider
        scopeKey="s"
        sessionId="session-1"
        resolve={resolve}
      >
        <StreamingText text={text} streaming={false} />
      </MarkdownImageProvider>
    );
  }

  it("plays a saved generate_audio result on demand from the correct workspace root", async () => {
    const resolve = vi.fn(async () => READY);
    const src = "/second root/sfx/door.wav";
    const toolCall = {
      type: "tool_call" as const,
      id: "clip",
      name: "generate_audio",
      inputJson: "{}",
      complete: true,
      result: JSON.stringify({
        status: "accepted",
        path: "sfx/door.wav",
        show_in_chat: `Put ![short description](<${src}>) in your reply to give the user a player.`,
      }),
    };
    render(
      <MarkdownImageProvider
        scopeKey="s"
        sessionId="session-1"
        resolve={resolve}
      >
        <ToolCallBlock toolCall={toolCall} />
      </MarkdownImageProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /generate_audio/ }));
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Play door.wav" }));
    expect((await screen.findByLabelText("door.wav")).tagName).toBe("AUDIO");
    expect(resolve).toHaveBeenCalledWith({ src, sessionId: "session-1" });
    expect(play).toHaveBeenCalledOnce();
  });

  it("loads the file only when played, then starts it", async () => {
    const resolve = vi.fn(async () => READY);
    render(view(resolve));
    const button = screen.getByRole("button", { name: "Play Door slam" });
    expect(resolve).not.toHaveBeenCalled();

    fireEvent.click(button);
    const player = await screen.findByLabelText("Door slam");
    expect(player.tagName).toBe("AUDIO");
    expect(player.getAttribute("src")).toBe("blob:clip");
    expect(createObjectURL.mock.calls[0]![0]).toMatchObject({
      size: 4,
      type: "audio/wav",
    });
    expect(resolve).toHaveBeenCalledWith({
      src: "sfx/door.wav",
      sessionId: "session-1",
    });
    expect(play).toHaveBeenCalledOnce();
    expect(
      screen
        .getByRole("link", { name: "Download Door slam" })
        .getAttribute("download"),
    ).toBe("door.wav");
  });

  it("keeps the same player when later text re-renders the message", async () => {
    const resolve = vi.fn(async () => READY);
    const { rerender } = render(view(resolve));
    fireEvent.click(screen.getByRole("button", { name: "Play Door slam" }));
    const player = await screen.findByLabelText("Door slam");

    rerender(view(resolve, "![Door slam](sfx/door.wav)\n\nMore text."));
    await screen.findByText("More text.");
    expect(screen.getByLabelText("Door slam")).toBe(player);
    expect(resolve).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledOnce();
  });

  it("shows why a file cannot be played and allows another try", async () => {
    const resolve = vi
      .fn<() => Promise<MarkdownImageResolution>>()
      .mockResolvedValueOnce({
        status: "unavailable",
        message: "Audio file not found: sfx/door.wav",
      })
      .mockResolvedValueOnce(READY);
    render(view(resolve));
    fireEvent.click(screen.getByRole("button", { name: "Play Door slam" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Audio file not found",
    );
    fireEvent.click(screen.getByRole("button", { name: "Play Door slam" }));
    expect((await screen.findByLabelText("Door slam")).tagName).toBe("AUDIO");
  });

  it("frees loaded clips when the chat closes", async () => {
    const { unmount } = render(view(async () => READY));
    fireEvent.click(screen.getByRole("button", { name: "Play Door slam" }));
    await screen.findByLabelText("Door slam");
    unmount();
    await waitFor(() =>
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:clip"),
    );
  });
});
