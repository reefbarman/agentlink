// @vitest-environment jsdom

import {
  buildContextLedger,
  ORDINARY_TURN_RETRIEVED_MEMORY_TOKEN_BUDGET,
} from "@agentlink/protocol/context-ledger";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/preact";

import { ApiRequestBlock } from "./ApiRequestBlock.js";

afterEach(() => cleanup());

describe("ApiRequestBlock", () => {
  it.each([
    [
      { requested: "fast", sent: "priority", actual: "priority" },
      "Fast (confirmed)",
    ],
    [{ requested: "fast", sent: "priority" }, "Fast requested (unconfirmed)"],
    [{ requested: "fast", sent: "default" }, "Standard (Fast not used)"],
    [
      { requested: "fast", sent: "priority", actual: "default" },
      "Standard (confirmed)",
    ],
    [
      { requested: "ultrafast", sent: "ultrafast", actual: "ultrafast" },
      "Ultrafast (confirmed)",
    ],
    [{ requested: "fast" }, "Fast selected (not recorded)"],
  ])(
    "reports speed evidence without claiming the selection was used (%#)",
    (speedTier, status) => {
      render(
        <ApiRequestBlock
          requestId="speed"
          model="test"
          inputTokens={1}
          outputTokens={1}
          durationMs={1}
          timeToFirstToken={1}
          speedTier={speedTier}
        />,
      );
      expect(screen.getByRole("button").textContent).toContain(
        `Speed: ${status}`,
      );
      fireEvent.click(screen.getByRole("button"));
      expect(screen.getByText(status)).toBeTruthy();
      expect(
        screen.getByText("Provider service tier").nextElementSibling
          ?.textContent,
      ).toBe(
        ("actual" in speedTier ? speedTier.actual : undefined) ??
          "Not reported",
      );
    },
  );

  it("does not infer speed for historical requests", () => {
    render(
      <ApiRequestBlock
        requestId="old"
        model="test"
        inputTokens={1}
        outputTokens={1}
        durationMs={1}
        timeToFirstToken={1}
      />,
    );
    expect(screen.getByRole("button").textContent).not.toContain("Speed:");
  });
  it.each([
    ["websocket", "WebSocket"],
    ["http", "HTTP/SSE"],
    [undefined, "Not recorded"],
  ] as const)(
    "shows actual transport %s without guessing old requests",
    (transport, label) => {
      render(
        <ApiRequestBlock
          requestId="r"
          model="test"
          inputTokens={1}
          outputTokens={1}
          durationMs={1}
          timeToFirstToken={1}
          transport={transport}
        />,
      );
      fireEvent.click(screen.getByRole("button"));
      expect(screen.getByText("Transport")).toBeTruthy();
      expect(screen.getByText(label)).toBeTruthy();
    },
  );

  it.each([
    [13_001, true],
    [13_000, false],
  ] as const)(
    "explains memory omissions with %i history tokens",
    (historyTokens, omitted) => {
      const requestedTokens = 800;
      const contextLedger = buildContextLedger({
        capabilities: { contextWindow: 16_000, maxOutputTokens: 2_000 },
        safetyBufferRatio: 0,
        layers: [
          { layer: "system_prompt", requestedTokens: 200 },
          { layer: "conversation_history", requestedTokens: historyTokens },
          {
            layer: "retrieved_context",
            requestedTokens,
            required: false,
            budgetTokens: ORDINARY_TURN_RETRIEVED_MEMORY_TOKEN_BUDGET,
            allOrNothing: true,
          },
        ],
      });
      render(
        <ApiRequestBlock
          requestId="memory"
          model="test"
          inputTokens={1}
          outputTokens={1}
          durationMs={1}
          timeToFirstToken={1}
          contextBreakdown={{
            prompt: { totalChars: 0, estimatedTokens: 0, sections: [] },
            contextLedger,
          }}
        />,
      );
      const header = screen.getByRole("button");
      expect(header.textContent?.includes("Retrieved memory omitted")).toBe(
        omitted,
      );
      fireEvent.click(header);
      if (omitted) {
        const detail = screen.getByText("/context-doctor").parentElement;
        expect(detail?.textContent).toContain("remaining input space");
        expect(detail?.textContent).toContain("/condense");
        expect(detail?.textContent).toContain(`${requestedTokens} estimated`);
      } else {
        expect(screen.queryByText("/context-doctor")).toBeNull();
      }
    },
  );

  it("renders context breakdown details when expanded", () => {
    render(
      <ApiRequestBlock
        requestId="req-1"
        model="test-model"
        reasoningEffort="high"
        inputTokens={1_000}
        uncachedInputTokens={100}
        cacheReadTokens={800}
        cacheCreationTokens={100}
        outputTokens={200}
        durationMs={1_500}
        timeToFirstToken={250}
        contextBreakdown={{
          prompt: {
            totalChars: 4_000,
            estimatedTokens: 1_000,
            sections: [
              { label: "base", chars: 2_000, estimatedTokens: 500 },
              {
                label: "skills toc",
                chars: 400,
                estimatedTokens: 100,
                count: 2,
              },
            ],
          },
          tools: {
            totalToolCount: 5,
            totalChars: 2_000,
            estimatedTokens: 500,
            native: {
              label: "native+meta tools",
              chars: 1_200,
              estimatedTokens: 300,
              count: 3,
            },
            mcp: {
              totalServerCount: 1,
              totalToolCount: 2,
              totalChars: 800,
              estimatedTokens: 200,
              servers: [
                {
                  serverName: "linear",
                  chars: 800,
                  estimatedTokens: 200,
                  toolCount: 2,
                },
              ],
            },
          },
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button"));

    expect(screen.getByText(/Thinking: high/)).toBeTruthy();
    expect(screen.getByText("Thinking level")).toBeTruthy();
    expect(screen.getByText("high")).toBeTruthy();
    expect(screen.getByText("Prompt estimate")).toBeTruthy();
    expect(screen.getByText("1,000 tokens · 4,000 chars")).toBeTruthy();
    expect(screen.getByText(/base: 500 tokens/)).toBeTruthy();
    expect(screen.getByText(/skills toc: 100 tokens · 2 items/)).toBeTruthy();
    expect(screen.getByText("Tool schemas")).toBeTruthy();
    expect(screen.getByText("500 tokens · 5 tools")).toBeTruthy();
    expect(screen.getByText(/linear: 200 tokens · 2 tools/)).toBeTruthy();
  });
});
