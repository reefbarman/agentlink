// @vitest-environment jsdom

import type {
  PostCommand,
  SidebarState,
} from "@agentlink/protocol/sidebar-transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";

import type { ContextHealthSnapshot } from "@agentlink/protocol/context-health";
import { INITIAL_CONTEXT_HEALTH } from "@agentlink/protocol/context-health";
import { IndexStatus } from "./IndexStatus.js";

afterEach(cleanup);

function renderStatus(embeddings: ContextHealthSnapshot["embeddings"]) {
  const postCommand = vi.fn();
  render(
    <IndexStatus
      state={
        {
          contextHealth: { ...INITIAL_CONTEXT_HEALTH, embeddings },
          indexStatus: { state: "idle" },
        } as SidebarState
      }
      postCommand={postCommand as unknown as PostCommand}
    />,
  );
  return postCommand;
}

describe("IndexStatus semantic search", () => {
  it("offers the opt-in with what it sends, and the guide", () => {
    const postCommand = renderStatus({ status: "disabled", enabled: false });
    expect(
      screen.getByText(/to OpenAI and uses your OpenAI API key/),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Turn On\u2026"));
    fireEvent.click(screen.getByText("Learn More"));
    expect(postCommand.mock.calls).toEqual([
      ["enableSemanticEmbeddings"],
      ["openSemanticEmbeddingsHelp"],
    ]);
    expect(screen.queryByText("Turn Off")).toBeNull();
  });

  it("asks for a key before anything else", () => {
    const postCommand = renderStatus({
      status: "unavailable",
      enabled: true,
      reason: "Add an OpenAI API key to create embeddings.",
    });
    fireEvent.click(screen.getByText("Set API Key"));
    expect(postCommand).toHaveBeenCalledWith("setOpenaiApiKey");
    expect(screen.queryByText("Embed Missing Chunks")).toBeNull();
  });

  it("offers to embed only the missing chunks for partial coverage", () => {
    const postCommand = renderStatus({
      status: "degraded",
      enabled: true,
      embeddedChunkCount: 4,
      chunkCount: 10,
      reason: "Some indexed code has no embedding.",
    });
    expect(screen.getByText(/4 of 10 chunks embedded/)).toBeTruthy();
    fireEvent.click(screen.getByText("Embed Missing Chunks"));
    fireEvent.click(screen.getByText("Turn Off"));
    expect(postCommand.mock.calls).toEqual([
      ["embedMissingChunks"],
      ["disableSemanticEmbeddings"],
    ]);
  });

  it("shows the API error that stopped embedding, with ways to fix it", () => {
    const postCommand = renderStatus({
      status: "unavailable",
      enabled: true,
      embeddedChunkCount: 0,
      chunkCount: 10,
      reason: "Embedding stopped because OpenAI rejected the request.",
      error:
        "OpenAI embeddings failed with HTTP 429: the OpenAI account has no remaining quota.",
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "no remaining quota",
    );
    fireEvent.click(screen.getByText("Set API Key"));
    fireEvent.click(screen.getByText("Embed Missing Chunks"));
    fireEvent.click(screen.getByText("Open Output"));
    expect(postCommand.mock.calls).toEqual([
      ["setOpenaiApiKey"],
      ["embedMissingChunks"],
      ["openOutput"],
    ]);
  });

  it.each([
    ["working", "indexing"],
    ["disabled", "off"],
    ["degraded", "warning"],
    ["unavailable", "error"],
  ] as const)(
    "does not show %s as a failure unless it is one",
    (status, dot) => {
      renderStatus({ status, enabled: status !== "disabled" });
      expect(
        document
          .querySelector(".embedding-status .dot")
          ?.classList.contains(dot),
      ).toBe(true);
      expect(Boolean(screen.queryByText(/indexing/))).toBe(
        status === "working",
      );
    },
  );

  it("has nothing to fix when ready, and hides when not provided", () => {
    renderStatus({
      status: "ready",
      enabled: true,
      embeddedChunkCount: 10,
      chunkCount: 10,
    });
    expect(screen.queryByText("Embed Missing Chunks")).toBeNull();
    cleanup();
    renderStatus(undefined);
    expect(screen.queryByText("Learn More")).toBeNull();
  });
});

describe("IndexStatus disk usage", () => {
  function renderIndex(indexStatus: SidebarState["indexStatus"]) {
    render(
      <IndexStatus
        state={{ indexStatus } as SidebarState}
        postCommand={vi.fn() as unknown as PostCommand}
      />,
    );
  }

  it("shows how much disk the index uses when idle", () => {
    renderIndex({ state: "idle", storeBytes: 14.2 * 1024 ** 3 });
    expect(screen.getByText("Using 14.2 GB on disk")).toBeTruthy();
  });

  it("hides the size while indexing or before it is measured", () => {
    renderIndex({ state: "indexing", storeBytes: 1024 });
    expect(screen.queryByText(/on disk/)).toBeNull();
    cleanup();
    renderIndex({ state: "idle" });
    expect(screen.queryByText(/on disk/)).toBeNull();
  });
});
