import { describe, expect, it } from "vitest";
import { buildWebSearchConversation } from "./webSearchConversation.js";
import type { AgentMessage } from "./types.js";

describe("buildWebSearchConversation", () => {
  it("keeps the last two typed user requests and assistant text between them", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "oldest request" },
      { role: "assistant", content: "oldest answer" },
      { role: "user", content: "previous request" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Looking into it." },
          {
            type: "tool_use",
            id: "tool-1",
            name: "read_file",
            input: { path: "secret.txt" },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tool-1", content: "file body" },
        ],
      },
      { role: "user", content: "injected data", externalData: true },
      {
        role: "user",
        content: "background question",
        hostCoordination: true,
      },
      { role: "user", content: "current request" },
    ];

    expect(buildWebSearchConversation(messages)).toEqual([
      { role: "user", text: "previous request" },
      { role: "assistant", text: "Looking into it." },
      { role: "user", text: "current request" },
    ]);
  });

  it("returns nothing for an empty transcript", () => {
    expect(buildWebSearchConversation([])).toEqual([]);
  });
});
