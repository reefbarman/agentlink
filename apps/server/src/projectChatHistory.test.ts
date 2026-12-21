import type { WorkspaceHost } from "@agentlink/workspace-host";
import { describe, expect, it, vi } from "vitest";
import {
  chatHistoryMessages,
  projectChatHistory,
} from "./projectChatHistory.js";
import { AUTO_CONTINUE_PROMPT } from "./sessionProgress.js";

describe("Assistant project chat history", () => {
  it("keeps original conversation and final cards, not private tool data or generated context", () => {
    expect(
      chatHistoryMessages([
        { role: "user", content: "What shipped?", condenseParent: "c" },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "call",
              name: "read_file",
              input: { path: "internal" },
            },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "call",
              content: "raw tool data",
            },
          ],
        },
        { role: "assistant", content: "not the original", isSummary: true },
        { role: "user", content: "internal resume", isResumeContext: true },
        { role: "user", content: AUTO_CONTINUE_PROMPT },
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              name: "set_task_status",
              id: "done",
              input: {
                status: "completed",
                summary: "A new feature",
                continuePrompt: "hidden",
              },
            },
          ],
        },
        { role: "user", content: `Bearer ${"a".repeat(32)}` },
      ]),
    ).toEqual([
      { role: "user", content: "What shipped?" },
      { role: "assistant", content: "A new feature" },
      { role: "user", content: "[Sensitive message omitted]" },
    ]);
  });

  it("uses the project principal and checks visibility again on reads", async () => {
    const principal = { tenantId: "local", subjectId: "home" };
    const summary = {
      sessionId: "report",
      revision: "r1",
      createdAt: 1,
      updatedAt: 2,
    };
    const sessions = {
      list: vi.fn(async () => [
        summary,
        { ...summary, sessionId: "child" },
        { ...summary, sessionId: "hidden" },
      ]),
      hydrate: vi.fn(async () => ({
        summary,
        record: {
          ...summary,
          messages: [{ role: "assistant", content: "Feature launch" }],
        },
      })),
    };
    const host = {
      principal,
      engine: { sessions },
      isBackgroundSession: (id: string) => id === "child",
    } as unknown as WorkspaceHost;
    let visible = true;
    const source = projectChatHistory(host, (id) =>
      visible && id !== "hidden" ? { title: "Feature check" } : undefined,
    );
    expect(await source.listSessions()).toEqual([
      expect.objectContaining({ sessionId: "report", title: "Feature check" }),
    ]);
    expect(sessions.list).toHaveBeenCalledWith({ principal });
    for (const id of ["child", "hidden", "../other"])
      expect(await source.readSession(id)).toBeUndefined();
    expect(sessions.hydrate).not.toHaveBeenCalled();
    expect(await source.readSession("report")).toMatchObject({
      messages: [{ content: "Feature launch" }],
    });
    expect(sessions.hydrate).toHaveBeenCalledWith({
      principal,
      sessionId: "report",
    });
    visible = false;
    expect(await source.readSession("report")).toBeUndefined();
  });
});
