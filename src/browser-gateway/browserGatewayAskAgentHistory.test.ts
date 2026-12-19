import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import { describe, expect, it } from "vitest";

import { BrowserGatewayAskAgentHistoryStore } from "./browserGatewayAskAgentHistory.js";

async function makeHistoryPath(): Promise<string> {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), "agentlink-ask-agent-history-"),
  );
  return path.join(dir, "history.json");
}

describe("BrowserGatewayAskAgentHistoryStore", () => {
  it("persists Ask Agent sessions and active session id", async () => {
    const filePath = await makeHistoryPath();
    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });

    expect(await store.read()).toEqual({ sessions: [] });

    await store.write({
      activeSessionId: "session-2",
      sessions: [
        {
          id: "session-1",
          title: "First chat",
          createdAt: 100,
          lastActiveAt: 110,
          nextMessageSequence: 2,
          generateImageApproved: true,
          messages: [
            {
              id: "message-1",
              role: "user",
              content: "Hello",
              timestamp: 100,
              blocks: [{ type: "text", text: "Hello" }],
            },
          ],
        },
        {
          id: "session-2",
          title: "Second chat",
          createdAt: 200,
          lastActiveAt: 210,
          nextMessageSequence: 1,
          messages: [],
          queuedMessages: [
            {
              id: "queued-1",
              text: "Follow up after restart",
              instanceId: "desktop-owner",
              source: "browser",
              images: [
                {
                  name: "queued.png",
                  mimeType: "image/png",
                  base64: "cG5n",
                },
              ],
            },
          ],
        },
      ],
    });

    const reloaded = new BrowserGatewayAskAgentHistoryStore({ filePath });
    await expect(reloaded.read()).resolves.toMatchObject({
      activeSessionId: "session-2",
      sessions: [
        {
          id: "session-1",
          title: "First chat",
          generateImageApproved: true,
          messages: [{ content: "Hello" }],
        },
        {
          id: "session-2",
          title: "Second chat",
          messages: [],
          queuedMessages: [
            {
              id: "queued-1",
              text: "Follow up after restart",
              instanceId: "desktop-owner",
              source: "browser",
              images: [
                {
                  name: "queued.png",
                  mimeType: "image/png",
                  base64: "cG5n",
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("persists valid private replay and discards malformed or oversized turns atomically", async () => {
    const filePath = await makeHistoryPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({
        activeSessionId: "session-1",
        sessions: [
          {
            id: "session-1",
            title: "Replay chat",
            createdAt: 100,
            lastActiveAt: 110,
            nextMessageSequence: 3,
            messages: [
              {
                id: "user-1",
                role: "user",
                content: "Search",
                timestamp: 100,
                blocks: [{ type: "text", text: "Search" }],
              },
              {
                id: "assistant-valid",
                role: "assistant",
                content: "Answer",
                timestamp: 110,
                blocks: [{ type: "text", text: "Answer" }],
              },
            ],
            privateModelHistory: {
              schemaVersion: 1,
              assistantTurns: [
                {
                  messageId: "assistant-valid",
                  messages: [
                    {
                      role: "assistant",
                      content: [{ type: "text", text: "Answer" }],
                      providerReplay: {
                        providerId: "anthropic",
                        codecVersion: 1,
                        payload: { content: ["PRIVATE_REPLAY_SENTINEL"] },
                        serializedBytes: 64,
                      },
                    },
                  ],
                },
                {
                  messageId: "assistant-partial-invalid",
                  messages: [
                    { role: "assistant", content: "must not survive" },
                    { role: "system", content: "invalid role" },
                  ],
                },
                {
                  messageId: "assistant-oversized",
                  messages: [
                    {
                      role: "assistant",
                      content: "oversized",
                      providerReplay: {
                        providerId: "anthropic",
                        codecVersion: 1,
                        payload: null,
                        serializedBytes: 5_242_881,
                      },
                    },
                  ],
                },
              ],
            },
          },
        ],
      }),
      "utf-8",
    );

    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });
    const history = await store.read();
    expect(history.sessions[0]?.messages).toHaveLength(2);
    expect(history.sessions[0]?.privateModelHistory).toEqual({
      schemaVersion: 1,
      assistantTurns: [
        {
          messageId: "assistant-valid",
          messages: [
            expect.objectContaining({
              role: "assistant",
              providerReplay: expect.objectContaining({
                payload: { content: ["PRIVATE_REPLAY_SENTINEL"] },
              }),
            }),
          ],
        },
      ],
    });
    expect(JSON.stringify(history)).not.toContain("must not survive");
    expect(JSON.stringify(history)).not.toContain("oversized");
  });

  it("serializes concurrent whole-snapshot writes in call order", async () => {
    const filePath = await makeHistoryPath();
    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });

    await Promise.all([
      store.write({
        activeSessionId: "session-1",
        sessions: [
          {
            id: "session-1",
            title: "First",
            createdAt: 100,
            lastActiveAt: 100,
            nextMessageSequence: 1,
            messages: [],
          },
        ],
      }),
      store.write({
        activeSessionId: "session-2",
        sessions: [
          {
            id: "session-2",
            title: "Second",
            createdAt: 200,
            lastActiveAt: 200,
            nextMessageSequence: 1,
            messages: [],
          },
        ],
      }),
    ]);

    await expect(store.read()).resolves.toMatchObject({
      activeSessionId: "session-2",
      sessions: [{ id: "session-2", title: "Second" }],
    });
  });

  it("sanitizes malformed history files", async () => {
    const filePath = await makeHistoryPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(
      filePath,
      JSON.stringify({
        activeSessionId: "missing",
        sessions: [
          { id: "", title: "Invalid" },
          { id: "session-1", messages: "bad" },
        ],
      }),
      "utf-8",
    );

    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });
    await expect(store.read()).resolves.toMatchObject({
      activeSessionId: "session-1",
      sessions: [
        {
          id: "session-1",
          title: "Ask Agent",
          messages: [],
          nextMessageSequence: 1,
        },
      ],
    });
  });

  it("stores an index plus per-session files and skips rewriting unchanged sessions", async () => {
    const filePath = await makeHistoryPath();
    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });

    const session1 = {
      id: "browser-gateway:ask-agent:1",
      title: "First chat",
      createdAt: 100,
      lastActiveAt: 110,
      nextMessageSequence: 2,
      messages: [
        {
          id: "m1",
          role: "user" as const,
          content: "Keep me untouched",
          timestamp: 100,
          blocks: [{ type: "text" as const, text: "Keep me untouched" }],
        },
      ],
    };
    const session2 = {
      id: "browser-gateway:ask-agent:2",
      title: "Second chat",
      createdAt: 200,
      lastActiveAt: 210,
      nextMessageSequence: 1,
      messages: [],
    };

    await store.write({
      activeSessionId: session1.id,
      sessions: [session1, session2],
    });

    const rawIndex = JSON.parse(await fs.readFile(filePath, "utf-8")) as {
      schemaVersion: number;
      activeSessionId: string;
      sessions: Array<{ id: string; file: string; messages?: unknown }>;
    };
    expect(rawIndex.schemaVersion).toBe(2);
    expect(rawIndex.activeSessionId).toBe(session1.id);
    expect(rawIndex.sessions).toHaveLength(2);
    expect(rawIndex.sessions[0]?.messages).toBeUndefined();

    const session1Path = path.join(
      store.getSessionsDir(),
      rawIndex.sessions[0]!.file,
    );
    const session2Path = path.join(
      store.getSessionsDir(),
      rawIndex.sessions[1]!.file,
    );
    const stat1Before = await fs.stat(session1Path);
    const stat2Before = await fs.stat(session2Path);

    // Modify only session 2: session 1's file must not be rewritten (inode unchanged).
    await store.write({
      activeSessionId: session2.id,
      sessions: [
        session1,
        {
          ...session2,
          lastActiveAt: 220,
          nextMessageSequence: 2,
          messages: [
            {
              id: "m2",
              role: "user",
              content: "Updated second chat",
              timestamp: 220,
              blocks: [{ type: "text", text: "Updated second chat" }],
            },
          ],
        },
      ],
    });

    const stat1After = await fs.stat(session1Path);
    const stat2After = await fs.stat(session2Path);
    expect(stat1After.ino).toBe(stat1Before.ino);
    expect(stat1After.mtimeMs).toBe(stat1Before.mtimeMs);
    expect(stat2After.ino).not.toBe(stat2Before.ino);

    // Switching activeSessionId alone does not rewrite either session file.
    const stat2BeforeSwitch = await fs.stat(session2Path);
    await store.write({
      activeSessionId: session1.id,
      sessions: [
        session1,
        {
          ...session2,
          lastActiveAt: 220,
          nextMessageSequence: 2,
          messages: [
            {
              id: "m2",
              role: "user",
              content: "Updated second chat",
              timestamp: 220,
              blocks: [{ type: "text", text: "Updated second chat" }],
            },
          ],
        },
      ],
    });
    expect((await fs.stat(session1Path)).ino).toBe(stat1After.ino);
    expect((await fs.stat(session2Path)).ino).toBe(stat2BeforeSwitch.ino);

    // Deleting session 1 removes its per-session file.
    await store.write({
      activeSessionId: session2.id,
      sessions: [
        {
          ...session2,
          lastActiveAt: 220,
          nextMessageSequence: 2,
          messages: [
            {
              id: "m2",
              role: "user",
              content: "Updated second chat",
              timestamp: 220,
              blocks: [{ type: "text", text: "Updated second chat" }],
            },
          ],
        },
      ],
    });
    await expect(fs.stat(session1Path)).rejects.toMatchObject({
      code: "ENOENT",
    });
    const remaining = await fs.readdir(store.getSessionsDir());
    expect(remaining).toEqual([rawIndex.sessions[1]!.file]);
  });

  it("migrates legacy monolithic files to v2 index plus per-session files on write", async () => {
    const filePath = await makeHistoryPath();
    await fs.writeFile(
      filePath,
      JSON.stringify({
        activeSessionId: "legacy-1",
        sessions: [
          {
            id: "legacy-1",
            title: "Legacy chat",
            createdAt: 10,
            lastActiveAt: 20,
            nextMessageSequence: 2,
            messages: [
              {
                id: "m1",
                role: "user",
                content: "From v1",
                timestamp: 10,
                blocks: [{ type: "text", text: "From v1" }],
              },
            ],
          },
        ],
      }),
      "utf-8",
    );

    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });
    const loaded = await store.read();
    expect(loaded.activeSessionId).toBe("legacy-1");
    expect(loaded.sessions).toHaveLength(1);
    expect(loaded.sessions[0]?.messages[0]?.content).toBe("From v1");

    await store.write(loaded);
    const migratedIndex = JSON.parse(await fs.readFile(filePath, "utf-8")) as {
      schemaVersion: number;
      sessions: Array<{ id: string; file: string }>;
    };
    expect(migratedIndex.schemaVersion).toBe(2);
    expect(migratedIndex.sessions).toHaveLength(1);

    const reloaded = new BrowserGatewayAskAgentHistoryStore({ filePath });
    await expect(reloaded.read()).resolves.toMatchObject({
      activeSessionId: "legacy-1",
      sessions: [{ id: "legacy-1", title: "Legacy chat" }],
    });
  });

  it("skips missing or corrupt per-session files without dropping valid sessions", async () => {
    const filePath = await makeHistoryPath();
    const store = new BrowserGatewayAskAgentHistoryStore({ filePath });
    await store.write({
      activeSessionId: "session-bad",
      sessions: [
        {
          id: "session-good",
          title: "Good",
          createdAt: 100,
          lastActiveAt: 100,
          nextMessageSequence: 1,
          messages: [],
        },
        {
          id: "session-bad",
          title: "Bad",
          createdAt: 200,
          lastActiveAt: 200,
          nextMessageSequence: 1,
          messages: [],
        },
      ],
    });

    const rawIndex = JSON.parse(await fs.readFile(filePath, "utf-8")) as {
      sessions: Array<{ id: string; file: string }>;
    };
    const badEntry = rawIndex.sessions.find((s) => s.id === "session-bad")!;
    await fs.writeFile(
      path.join(store.getSessionsDir(), badEntry.file),
      "{not-valid-json",
      "utf-8",
    );

    const reloaded = new BrowserGatewayAskAgentHistoryStore({ filePath });
    await expect(reloaded.read()).resolves.toMatchObject({
      activeSessionId: "session-good",
      sessions: [{ id: "session-good", title: "Good" }],
    });
  });
});
