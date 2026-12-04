import { describe, expect, it } from "vitest";

import { BrowserGatewayAskAgentSessionStore } from "./browserGatewayAskAgentSessionStore.js";
import { BrowserGatewayCoreOwnerRegistry } from "./coreOwnerRegistry.js";
import type { BrowserGatewayModelCredentialStatus } from "./browserGatewayModelCredentialCache.js";
import type { BrowserGatewayThemeSnapshot } from "@agentlink/protocol/browser-gateway-theme";
import type { ChatModelInfo } from "@agentlink/protocol/chat-catalog";

const theme: BrowserGatewayThemeSnapshot = {
  cssVariables: {},
  colorScheme: "dark",
  themeLabel: "Dark",
  source: "vscode-theme-api",
};

function createStore(): BrowserGatewayAskAgentSessionStore {
  return new BrowserGatewayAskAgentSessionStore(
    new BrowserGatewayCoreOwnerRegistry({ heartbeatTtlMs: 30_000 }),
  );
}

describe("BrowserGatewayAskAgentSessionStore", () => {
  it("starts without a static ready message and emits credential errors only after a turn", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "missing",
      reason:
        "Open a VS Code AgentLink window to grant model credentials to the browser gateway.",
    };

    const initial = store.getOrCreate({
      now: 50,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    expect(initial.snapshot.session.foreground.statusOverride).toBeNull();
    expect(initial.snapshot.session.foreground.projectedMessages).toEqual([]);

    const response = store.sendMessage({
      id: "ask-user-1",
      text: "Hello",
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });

    expect(response.snapshot.session.foreground.statusOverride).toBeNull();
    expect(response.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "user",
          content: "Hello",
        }),
        expect.objectContaining({
          role: "assistant",
          content: expect.stringContaining("needs model credentials"),
        }),
      ]),
    );
    const userMessage =
      response.snapshot.session.foreground.projectedMessages.find(
        (message) => message.role === "user",
      );
    expect(userMessage).not.toHaveProperty("origin");
  });

  it("persists generate_image approval per Ask Agent session", () => {
    const store = createStore();
    store.sendMessage({
      now: 100,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "Create an image",
    });

    expect(store.isGenerateImageApproved()).toBe(false);
    store.approveGenerateImageForSession({ now: 110 });
    expect(store.isGenerateImageApproved()).toBe(true);
    expect(store.isGenerateImageApproved(true)).toBe(false);

    const history = store.getHistorySnapshot();
    const reloaded = createStore();
    reloaded.loadHistory(history);
    expect(reloaded.isGenerateImageApproved()).toBe(true);
    expect(reloaded.isGenerateImageApproved(true)).toBe(false);

    reloaded.approveGenerateImageForSession({ advanced: true, now: 120 });
    expect(reloaded.isGenerateImageApproved(true)).toBe(true);
    const advancedReloaded = createStore();
    advancedReloaded.loadHistory(reloaded.getHistorySnapshot());
    expect(advancedReloaded.isGenerateImageApproved(true)).toBe(true);
    expect(advancedReloaded.isGenerateImageApproved()).toBe(true);

    reloaded.createSession(200);
    reloaded.sendMessage({
      now: 200,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "A different session",
    });
    expect(reloaded.isGenerateImageApproved()).toBe(false);
  });

  it("does not accumulate empty sessions when creating new sessions repeatedly", () => {
    const store = createStore();

    store.createSession(100);
    const firstSessionId = store.getActiveSessionId();
    store.createSession(200);
    store.createSession(300);

    expect(store.getActiveSessionId()).toBe(firstSessionId);
    expect(store.listSessions()).toEqual([]);
    const history = store.getHistorySnapshot();
    expect(history.sessions).toHaveLength(1);
    expect(history.activeSessionId).toBe(firstSessionId);
    expect(history.sessions[0]?.messages).toEqual([]);
  });

  it("persists a freshly created empty session as the active session", () => {
    const store = createStore();
    store.sendMessage({
      now: 100,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "First conversation",
    });
    const previousSessionId = store.getActiveSessionId();
    store.createSession(200);
    const newSessionId = store.getActiveSessionId();
    expect(newSessionId).not.toBe(previousSessionId);

    const history = store.getHistorySnapshot();
    expect(history.activeSessionId).toBe(newSessionId);
    expect(history.sessions.map((session) => session.id)).toEqual([
      newSessionId,
      previousSessionId,
    ]);

    // A helper restart reloads the persisted history: the new chat must stay
    // active instead of falling back to the previous conversation.
    const reloaded = createStore();
    reloaded.loadHistory(history);
    expect(reloaded.getActiveSessionId()).toBe(newSessionId);
    expect(reloaded.getTranscriptMessages()).toEqual([]);
  });

  it("keeps writing a reply to its own chat after switching to another", () => {
    const store = createStore();
    store.createSession(100);
    const working = store.getActiveSessionId();
    store.appendUserMessage({ text: "long job", now: 110 });
    const reply = store.startAssistantMessage({ now: 120 });
    store.createSession(200);
    const other = store.getActiveSessionId();
    expect(other).not.toBe(working);

    store.appendAssistantDelta(reply.id, "done");
    store.finishAssistantMessage(reply.id);
    expect(store.getTranscriptMessages()).toEqual([]);

    expect(store.loadSession(working, { streaming: true })).toBe(true);
    expect(store.getTranscriptMessages().at(-1)).toMatchObject({
      id: reply.id,
      role: "assistant",
      content: "done",
    });
  });

  it("records reasoning as Thinking blocks in stream order without touching model history", () => {
    const store = createStore();
    store.appendUserMessage({ text: "explain", now: 100 });
    const reply = store.startAssistantMessage({ now: 110 });

    store.startAssistantThinking({ messageId: reply.id, thinkingId: "t-1" });
    store.appendAssistantThinkingDelta({
      messageId: reply.id,
      thinkingId: "t-1",
      text: "Checking ",
    });
    store.appendAssistantThinkingDelta({
      messageId: reply.id,
      thinkingId: "t-1",
      text: "the docs",
    });
    store.finishAssistantThinking({ messageId: reply.id, thinkingId: "t-1" });
    store.startAssistantToolCall({
      messageId: reply.id,
      toolCallId: "call-1",
      toolName: "read_file",
      input: { path: "a.md" },
    });
    // A delta whose start was missed still creates its block.
    store.appendAssistantThinkingDelta({
      messageId: reply.id,
      thinkingId: "t-2",
      text: "Next step",
    });
    // Empty reasoning is dropped once settled.
    store.startAssistantThinking({ messageId: reply.id, thinkingId: "t-3" });
    store.appendAssistantDelta(reply.id, "Answer");
    store.finishAssistantMessage(reply.id);

    const message = store.getTranscriptMessages().at(-1);
    expect(message?.blocks).toEqual([
      {
        type: "thinking",
        id: "t-1",
        text: "Checking the docs",
        complete: true,
      },
      expect.objectContaining({ type: "tool_call", id: "call-1" }),
      { type: "thinking", id: "t-2", text: "Next step", complete: true },
      { type: "text", text: "Answer" },
    ]);
    expect(message?.content).toBe("Answer");
    expect(JSON.stringify(store.getModelTranscriptMessages())).not.toContain(
      "Checking the docs",
    );
  });

  it("keeps the open chat streaming when a reply in another chat finishes", () => {
    const store = createStore();
    const streaming = () =>
      store.getOrCreate({
        now: 300,
        theme,
        modelCredentialStatus: { state: "not_required", providerId: "test" },
      }).snapshot.session.foreground.streaming;
    store.createSession(100);
    store.appendUserMessage({ text: "long job", now: 110 });
    const background = store.startAssistantMessage({ now: 120 });
    store.createSession(200);
    store.appendUserMessage({ text: "quick question", now: 210 });
    const open = store.startAssistantMessage({ now: 220 });
    expect(streaming()).toBe(true);

    // The other chat's reply ends: this chat is still answering.
    store.finishAssistantMessage(background.id, "done");
    expect(streaming()).toBe(true);
    store.finishAssistantErrorMessage({
      messageId: background.id,
      text: "Stopped.",
      code: "model_stopped",
      retryable: false,
    });
    expect(streaming()).toBe(true);
    // Its own reply ending does stop it.
    store.finishAssistantMessage(open.id, "answer");
    expect(streaming()).toBe(false);
  });

  it("resumes streaming only for an assistant reply in the open chat", () => {
    const store = createStore();
    const streaming = () =>
      store.getOrCreate({
        now: 300,
        theme,
        modelCredentialStatus: { state: "not_required", providerId: "test" },
      }).snapshot.session.foreground.streaming;
    store.createSession(100);
    const user = store.appendUserMessage({ text: "ask me", now: 110 });
    const reply = store.startAssistantMessage({ now: 120 });
    store.finishAssistantMessage(reply.id, "question");
    expect(streaming()).toBe(false);

    expect(store.resumeAssistantMessage(user.id, 130)).toBe(false);
    expect(store.resumeAssistantMessage("missing", 130)).toBe(false);
    expect(streaming()).toBe(false);

    expect(store.resumeAssistantMessage(reply.id, 130)).toBe(true);
    expect(streaming()).toBe(true);
    expect(store.getTranscriptMessages()).toHaveLength(2);
    store.finishAssistantMessage(reply.id);
    expect(streaming()).toBe(false);

    // A reply that belongs to another chat does not mark this one streaming.
    store.createSession(200);
    store.appendUserMessage({ text: "other", now: 210 });
    expect(store.resumeAssistantMessage(reply.id, 220)).toBe(false);
    expect(streaming()).toBe(false);
  });

  it("upserts a host-projected session without switching chats", () => {
    const store = createStore();
    store.createSession(100);
    const active = store.getActiveSessionId();
    store.appendUserMessage({ text: "hello", now: 110 });
    const template = store.getHistorySnapshot().sessions[0]!;

    const projected = {
      ...template,
      id: "run-chat",
      title: "Daily check in",
      messages: [...template.messages],
      lastActiveAt: 120,
    };
    store.upsertSession(projected);
    expect(store.getActiveSessionId()).toBe(active);
    expect(store.listSessions().map((session) => session.id)).toContain(
      "run-chat",
    );

    // The kept object receives later message updates from the store.
    store.appendSessionMessage("run-chat", {
      role: "assistant",
      content: "run update",
      blocks: [{ type: "text", text: "run update" }],
      now: 130,
    });
    expect(projected.messages.at(-1)).toMatchObject({ content: "run update" });

    // Replacing by id swaps in the new object without duplicating it.
    const replacement = { ...projected, title: "Replaced" };
    store.upsertSession(replacement);
    const matches = store
      .getHistorySnapshot()
      .sessions.filter((session) => session.id === "run-chat");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.title).toBe("Replaced");
    expect(store.getActiveSessionId()).toBe(active);
  });

  it("drops non-active empty sessions from the history snapshot", () => {
    const store = createStore();
    store.createSession(100);
    store.sendMessage({
      now: 150,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "Only conversation",
    });
    const conversationId = store.getActiveSessionId();
    store.createSession(200);
    const emptyId = store.getActiveSessionId();
    store.loadSession(conversationId);

    const history = store.getHistorySnapshot();
    expect(history.activeSessionId).toBe(conversationId);
    expect(history.sessions.map((session) => session.id)).not.toContain(
      emptyId,
    );
  });

  it("adopts a client-minted session id when creating a session", () => {
    const store = createStore();
    store.sendMessage({
      now: 100,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "First conversation",
    });
    const mintedId = "browser-gateway:ask-agent:client-minted-1";
    store.createSession(200, undefined, mintedId);
    expect(store.getActiveSessionId()).toBe(mintedId);

    // Reusing an empty active session adopts the newly minted id too.
    const secondMintedId = "browser-gateway:ask-agent:client-minted-2";
    store.createSession(300, undefined, secondMintedId);
    expect(store.getActiveSessionId()).toBe(secondMintedId);
    expect(store.hasSession(mintedId)).toBe(false);

    // Creating again with a known id just switches to it.
    store.sendMessage({
      now: 400,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "Second conversation",
    });
    store.createSession(500, undefined, secondMintedId);
    expect(store.getActiveSessionId()).toBe(secondMintedId);
  });

  it("targets an unknown session id by re-creating it for the send", () => {
    const store = createStore();
    store.sendMessage({
      now: 100,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
      text: "Previous conversation",
    });
    const previousSessionId = store.getActiveSessionId();

    const lostId = "browser-gateway:ask-agent:lost-after-restart";
    expect(store.targetSession(lostId, 200)).toEqual({ created: true });
    expect(store.getActiveSessionId()).toBe(lostId);
    expect(store.getTranscriptMessages()).toEqual([]);

    expect(store.targetSession(previousSessionId, 300)).toEqual({
      created: false,
    });
    expect(store.getActiveSessionId()).toBe(previousSessionId);
  });

  it("queues helper-owned sends FIFO and projects only the active session queue", () => {
    const store = createStore();
    expect(
      store.enqueueMessage({
        id: "queued-1",
        text: "First queued message",
        instanceId: "owner-1",
        source: "browser",
      }),
    ).toBe(true);
    expect(
      store.enqueueMessage({
        id: "queued-2",
        text: "Second queued message",
        source: "browser",
      }),
    ).toBe(true);
    expect(store.hasQueuedMessageId("queued-1")).toBe(true);

    const snapshot = store.getOrCreate({
      now: 100,
      theme,
      modelCredentialStatus: { state: "not_required", providerId: "test" },
    }).snapshot;
    expect(snapshot.session.foreground.messageQueue).toEqual([
      {
        id: "queued-1",
        text: "First queued message",
        instanceId: "owner-1",
        source: "browser",
      },
      {
        id: "queued-2",
        text: "Second queued message",
        source: "browser",
      },
    ]);
    expect(store.dequeueMessage()).toMatchObject({ id: "queued-1" });
    expect(store.dequeueMessage()).toMatchObject({ id: "queued-2" });
    expect(store.dequeueMessage()).toBeNull();
  });

  it("removes, edits, and promotes queued messages by id", () => {
    const store = createStore();
    for (const id of ["q-1", "q-2", "q-3"]) {
      store.enqueueMessage({ id, text: `Message ${id}`, source: "browser" });
    }

    expect(store.updateQueuedMessageText("q-2", "  Edited  ")).toBe(true);
    expect(store.updateQueuedMessageText("q-2", "   ")).toBe(false);
    expect(store.updateQueuedMessageText("missing", "x")).toBe(false);
    expect(store.promoteQueuedMessage("q-3")).toBe(true);
    expect(store.promoteQueuedMessage("missing")).toBe(false);
    expect(store.removeQueuedMessage("q-1")).toBe(true);
    expect(store.removeQueuedMessage("q-1")).toBe(false);

    expect(store.dequeueMessage()).toMatchObject({ id: "q-3" });
    expect(store.dequeueMessage()).toMatchObject({ id: "q-2", text: "Edited" });
    expect(store.dequeueMessage()).toBeNull();
  });

  it("treats repeated client message ids as idempotent sends", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "missing",
      reason: "No cached model credentials.",
    };

    const first = store.sendMessage({
      id: "ask-user-duplicate",
      text: "Going forward, always ask me before switching modes.",
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    const repeated = store.sendMessage({
      id: "ask-user-duplicate",
      text: "Going forward, always ask me before switching modes.",
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });

    expect(first.snapshot.session.foreground.projectedMessages).toHaveLength(2);
    expect(repeated.snapshot.session.foreground.projectedMessages).toHaveLength(
      2,
    );
    expect(
      repeated.snapshot.session.foreground.projectedMessages.filter(
        (message) => message.role === "user",
      ),
    ).toHaveLength(1);
    expect(store.getHistorySnapshot().sessions[0]?.messages).toHaveLength(2);
  });

  it("projects display media without leaking raw base64 media payloads", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "missing",
      reason: "No cached model credentials.",
    };

    const response = store.sendMessage({
      id: "ask-user-media",
      text: "Inspect this",
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
      media: {
        images: [
          { name: "screenshot.png", mimeType: "image/png", base64: "abc123" },
        ],
        documents: [
          { name: "notes.txt", mimeType: "text/plain", base64: "bm90ZXM=" },
        ],
      },
    });

    const userMessage =
      response.snapshot.session.foreground.projectedMessages.find(
        (message) => message.role === "user",
      );
    expect(userMessage).toMatchObject({
      content: "Inspect this",
      displayMedia: {
        images: [
          {
            name: "screenshot.png",
            mimeType: "image/png",
            src: "data:image/png;base64,abc123",
          },
        ],
        documents: [{ name: "notes.txt", mimeType: "text/plain" }],
      },
    });
    expect(userMessage).not.toHaveProperty("media");

    const storedUserMessage = store
      .getTranscriptMessages()
      .find((message) => message.role === "user");
    expect(storedUserMessage?.media).toEqual({
      images: [
        { name: "screenshot.png", mimeType: "image/png", base64: "abc123" },
      ],
      documents: [
        { name: "notes.txt", mimeType: "text/plain", base64: "bm90ZXM=" },
      ],
    });
  });

  it("promotes generated image tool results to assistant display media", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    const assistant = store.startAssistantMessage({ now: 100 });
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "generate-image-live",
      toolName: "generate_image",
      input: { prompt: "teal icon" },
    });
    store.completeAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "generate-image-live",
      toolName: "generate_image",
      input: { prompt: "teal icon" },
      result: JSON.stringify({ status: "accepted", generated_count: 1 }),
      resultImages: [{ mimeType: "image/png", data: "YWJjZA==" }],
      durationMs: 42,
    });

    const response = store.getOrCreate({
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    const assistantMessage =
      response.snapshot.session.foreground.projectedMessages.find(
        (message) => message.id === assistant.id,
      );

    expect(assistantMessage?.displayMedia).toEqual({
      images: [
        {
          name: "generated-image-1.png",
          mimeType: "image/png",
          src: "data:image/png;base64,YWJjZA==",
        },
      ],
      documents: [],
    });
    expect(assistantMessage?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "generate-image-live",
          resultImages: [{ mimeType: "image/png", data: "YWJjZA==" }],
        }),
      ]),
    );
  });

  it("collects session images and promotes only explicit presentations", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };
    store.appendUserMessage({
      id: "user-reference",
      text: "Use this reference",
      now: 100,
      media: {
        images: [
          { name: "reference.jpg", mimeType: "image/jpeg", base64: "first" },
        ],
        documents: [],
      },
    });
    const assistant = store.startAssistantMessage({ now: 101 });
    store.completeAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "screenshot-live",
      toolName: "browser__screenshot",
      input: {},
      result: "[image]",
      resultImages: [{ mimeType: "image/png", data: "second" }],
      durationMs: 10,
    });

    expect(store.getSessionImages()).toEqual([
      expect.objectContaining({
        id: "image_1",
        name: "reference.jpg",
        mimeType: "image/jpeg",
        base64: "first",
      }),
      expect.objectContaining({
        id: "image_2",
        name: "image_2.png",
        mimeType: "image/png",
        base64: "second",
      }),
    ]);

    store.completeAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "present-live",
      toolName: "present_images",
      input: { image_ids: ["image_2"] },
      result: JSON.stringify({ status: "presented", count: 1 }),
      resultImages: [{ mimeType: "image/png", data: "second" }],
      durationMs: 1,
    });

    const response = store.getOrCreate({
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    const projectedAssistant =
      response.snapshot.session.foreground.projectedMessages.find(
        (message) => message.id === assistant.id,
      );
    expect(projectedAssistant?.displayMedia).toEqual({
      images: [
        {
          name: "presented-image-1.png",
          mimeType: "image/png",
          src: "data:image/png;base64,second",
        },
      ],
      documents: [],
    });
  });

  it("keeps read_file images scoped to the tool result", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    const assistant = store.startAssistantMessage({ now: 100 });
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "read-image-live",
      toolName: "read_file",
      input: { path: "Captures/layout-check.png" },
    });
    store.completeAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "read-image-live",
      toolName: "read_file",
      input: { path: "Captures/layout-check.png" },
      result: "[image]",
      resultImages: [{ mimeType: "image/png", data: "YWJjZA==" }],
      durationMs: 42,
    });

    const response = store.getOrCreate({
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    const assistantMessage =
      response.snapshot.session.foreground.projectedMessages.find(
        (message) => message.id === assistant.id,
      );

    expect(assistantMessage?.displayMedia).toBeUndefined();
    expect(assistantMessage?.blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          id: "read-image-live",
          resultImages: [{ mimeType: "image/png", data: "YWJjZA==" }],
        }),
      ]),
    );
  });

  it("marks assistant model failures with structured error metadata", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    store.appendUserMessage({ id: "ask-user-1", text: "Hello", now: 100 });
    const assistant = store.startAssistantMessage({ now: 100 });
    store.finishAssistantErrorMessage({
      messageId: assistant.id,
      text: "I tried to call the model, but the request failed before a response was available. Please try again.",
      code: "model_error",
      retryable: true,
    });

    const response = store.getOrCreate({
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });

    expect(response.snapshot.session.foreground.projectedMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: assistant.id,
          role: "assistant",
          content: "",
          blocks: [],
          error: {
            message: expect.stringContaining("request failed"),
            retryable: true,
            code: "model_error",
          },
        }),
      ]),
    );
    expect(response.snapshot.session.foreground.streaming).toBe(false);
  });

  it("maps fallback GPT/Codex models to the browser Codex credential family", () => {
    const store = createStore();

    expect(store.getModel()).toBe("gpt-6-luna");
    expect(store.getModelProvider()).toBe("openai-codex");
  });

  it("leaves unknown non-Codex model providers unavailable to browser credentials", () => {
    const store = createStore();

    store.updateAvailableModels([
      {
        id: "future-model",
        displayName: "Future Model",
        provider: "browser-gateway",
        contextWindow: 200_000,
        maxInputTokens: 180_000,
        reasoningEfforts: ["none", "low"],
        defaultReasoningEffort: "low",
        authenticated: true,
      },
    ]);

    expect(store.setModel("future-model")).toBe(true);
    expect(store.getModelProvider()).toBe("browser-gateway");
  });

  it("maps VS Code Codex provider IDs to the browser Codex credential family", () => {
    const store = createStore();

    store.updateAvailableModels([
      {
        id: "gpt-5.5",
        displayName: "GPT-5.5",
        provider: "codex",
        contextWindow: 1_000_000,
        maxInputTokens: 900_000,
        reasoningEfforts: ["none", "low", "medium", "high", "xhigh"],
        defaultReasoningEffort: "medium",
        authenticated: true,
      },
    ]);

    expect(store.setModel("gpt-5.5")).toBe(true);
    expect(store.getModelProvider()).toBe("openai-codex");
  });

  it("restores saved selections after partial catalogs and reconnects", () => {
    const preferences = {
      model: "desktop-model",
      reasoningEffort: "max" as const,
    };
    const store = createStore();
    store.applyPreferences(preferences);
    const limitedModel: ChatModelInfo = {
      id: "temporary-model",
      displayName: "Temporary model",
      provider: "test",
      contextWindow: 100_000,
      authenticated: true,
      reasoningEfforts: ["low", "medium"],
      defaultReasoningEffort: "medium" as const,
    };
    const preferredModel: ChatModelInfo = {
      ...limitedModel,
      id: preferences.model,
      reasoningEfforts: ["low", "max"],
      defaultReasoningEffort: "low",
    };

    store.updateAvailableModels([limitedModel]);
    expect(store.getModel()).toBe(limitedModel.id);
    expect(store.getReasoningEffort()).toBe("medium");
    expect(store.getPreferencesSnapshot()).toEqual(preferences);

    // Repeated publications must not turn a temporary fallback into a choice.
    store.updateAvailableModels([]);
    expect(store.getPreferencesSnapshot()).toEqual(preferences);
    store.updateAvailableModels([preferredModel]);
    expect(store.getModel()).toBe(preferences.model);
    expect(store.getReasoningEffort()).toBe("max");

    store.updateAvailableModels([]);
    const reloaded = new BrowserGatewayAskAgentSessionStore(
      new BrowserGatewayCoreOwnerRegistry({ heartbeatTtlMs: 30_000 }),
      store.getPreferencesSnapshot(),
    );
    reloaded.updateAvailableModels([preferredModel]);
    expect(reloaded.getModel()).toBe(preferences.model);
    expect(reloaded.getReasoningEffort()).toBe("max");
  });

  it("preserves thinking preference through capability changes until explicitly changed", () => {
    const store = createStore();
    const model: ChatModelInfo = {
      id: "desktop-model",
      displayName: "Desktop model",
      provider: "test",
      contextWindow: 100_000,
      authenticated: true,
      reasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "low" as const,
    };
    store.updateAvailableModels([model]);
    expect(store.setModel(model.id)).toBe(true);
    expect(store.setReasoningEffort("high")).toBe(true);
    store.updateAvailableModels([{ ...model, reasoningEfforts: ["low"] }]);
    expect(store.getReasoningEffort()).toBe("low");
    expect(store.getPreferencesSnapshot().reasoningEffort).toBe("high");
    store.updateAvailableModels([model]);
    expect(store.getReasoningEffort()).toBe("high");

    store.updateAvailableModels([{ ...model, id: "other-model" }]);
    expect(store.setModel("other-model")).toBe(true);
    expect(store.setReasoningEffort("low")).toBe(true);
    store.updateAvailableModels([model, { ...model, id: "other-model" }]);
    expect(store.getModel()).toBe("other-model");
    expect(store.getPreferencesSnapshot()).toEqual({
      model: "other-model",
      reasoningEffort: "low",
    });
  });

  it("applies persisted model preferences when the published catalog arrives", () => {
    const store = new BrowserGatewayAskAgentSessionStore(
      new BrowserGatewayCoreOwnerRegistry({ heartbeatTtlMs: 30_000 }),
      { model: "claude-sonnet-4-5", reasoningEffort: "high" },
    );
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    expect(store.getModel()).toBe("gpt-6-luna");
    expect(store.getReasoningEffort()).toBe("high");

    store.updateAvailableModels([
      {
        id: "claude-sonnet-4-5",
        displayName: "Claude Sonnet 4.5",
        provider: "anthropic",
        contextWindow: 200_000,
        maxInputTokens: 180_000,
        reasoningEfforts: ["none", "low", "medium", "high"],
        defaultReasoningEffort: "medium",
        authenticated: true,
      },
      {
        id: "gpt-5.3-codex",
        displayName: "GPT-5.3 Codex",
        provider: "openai-codex",
        contextWindow: 200_000,
        maxInputTokens: 200_000,
        reasoningEfforts: ["none", "minimal", "low", "medium", "high"],
        defaultReasoningEffort: "low",
        authenticated: true,
      },
    ]);

    const response = store.getOrCreate({
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });

    expect(response.snapshot.session.foreground.model).toBe(
      "claude-sonnet-4-5",
    );
    expect(response.snapshot.session.foreground.reasoningEffort).toBe("high");
    expect(store.getPreferencesSnapshot()).toEqual({
      model: "claude-sonnet-4-5",
      reasoningEffort: "high",
    });
  });

  it("creates, loads, renames, deletes, and snapshots Ask Agent sessions", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "missing",
      reason: "Missing credentials.",
    };

    const first = store.sendMessage({
      id: "ask-user-1",
      text: "First durable chat",
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    const firstSessionId = first.snapshot.session.foreground.sessionId;
    expect(first.snapshot.session.foreground.title).toBe("First durable chat");

    store.createSession(200);
    const second = store.getOrCreate({
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    const secondSessionId = second.snapshot.session.foreground.sessionId;
    expect(secondSessionId).not.toBe(firstSessionId);
    expect(second.snapshot.session.foreground.projectedMessages).toEqual([]);

    expect(store.listSessions().map((session) => session.id)).toEqual([
      firstSessionId,
    ]);

    expect(store.loadSession(firstSessionId)).toBe(true);
    expect(
      store.getOrCreate({
        now: 300,
        theme,
        modelCredentialStatus: credentialStatus,
      }).snapshot.session.foreground.projectedMessages,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ content: "First durable chat" }),
      ]),
    );

    expect(store.renameSession(firstSessionId, "Renamed chat", 400)).toBe(true);
    expect(store.getFirstPrompt(firstSessionId)).toBe("First durable chat");
    expect(store.deleteSession(firstSessionId, 500)).toBe(true);
    expect(store.getActiveSessionId()).toBe(secondSessionId);
    expect(store.listSessions()).toEqual([]);

    const history = store.getHistorySnapshot();
    const reloaded = createStore();
    reloaded.loadHistory(history);
    expect(reloaded.listSessions()).toEqual([]);
  });

  it("reconstructs exact private model turns without exposing replay in public snapshots", () => {
    const store = createStore();
    store.appendUserMessage({
      id: "ask-user-private-replay",
      text: "Search privately",
      now: 100,
    });
    const assistant = store.startAssistantMessage({ now: 101 });
    store.appendAssistantDelta(assistant.id, "Public answer");
    store.finishAssistantMessage(assistant.id);
    const exactAssistantMessage = {
      role: "assistant" as const,
      content: [{ type: "text" as const, text: "Public answer" }],
      providerReplay: {
        providerId: "anthropic",
        codecVersion: 1,
        payload: {
          content: [{ type: "encrypted", data: "PRIVATE_REPLAY_SENTINEL" }],
        },
        serializedBytes: 64,
      },
    };
    store.appendPrivateModelTurn(assistant.id, [exactAssistantMessage]);

    expect(store.getModelTranscriptMessages()).toEqual([
      { role: "user", content: "Search privately" },
      exactAssistantMessage,
    ]);
    expect(store.getModelTranscriptMessages(assistant.id)).toEqual([
      { role: "user", content: "Search privately" },
    ]);

    const history = store.getHistorySnapshot();
    expect(JSON.stringify(history)).toContain("PRIVATE_REPLAY_SENTINEL");
    const reloaded = createStore();
    reloaded.loadHistory(history);
    expect(reloaded.getModelTranscriptMessages()).toEqual(
      store.getModelTranscriptMessages(),
    );

    const publicResponse = reloaded.getOrCreate({
      now: 102,
      theme,
      modelCredentialStatus: {
        state: "ready",
        providerId: "anthropic",
        method: "apiKey",
        modelScopes: ["chat"],
        grantedByOwnerId: "vscode-owner",
        grantedAt: 100,
      },
    });
    expect(JSON.stringify(publicResponse)).not.toContain("privateModelHistory");
    expect(JSON.stringify(publicResponse)).not.toContain("providerReplay");
    expect(JSON.stringify(publicResponse)).not.toContain(
      "PRIVATE_REPLAY_SENTINEL",
    );
  });

  it("records assistant tool calls using shared transcript block shape", () => {
    const store = createStore();
    store.appendUserMessage({ id: "ask-user-1", text: "Use a tool", now: 100 });
    const assistant = store.startAssistantMessage({ now: 101 });

    store.appendAssistantDelta(assistant.id, "Checking...");
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "call_todos",
      toolName: "todo_write",
      input: {
        todos: [
          {
            id: "audit",
            content: "Audit parity",
            activeForm: "Auditing parity",
            status: "in_progress",
          },
        ],
      },
    });
    store.completeAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "call_todos",
      toolName: "todo_write",
      input: {
        todos: [
          {
            id: "audit",
            content: "Audit parity",
            activeForm: "Auditing parity",
            status: "in_progress",
          },
        ],
      },
      result: JSON.stringify({ ok: true }),
      durationMs: 12,
    });
    store.appendAssistantDelta(assistant.id, "done.");

    const response = store.getOrCreate({
      now: 102,
      theme,
      modelCredentialStatus: {
        state: "ready",
        providerId: "openai-codex",
        method: "oauth",
        modelScopes: ["chat"],
        grantedByOwnerId: "vscode-owner",
        grantedAt: 100,
      },
    });
    const projectedAssistant =
      response.snapshot.session.foreground.projectedMessages.find(
        (message) => message.id === assistant.id,
      );

    expect(projectedAssistant?.content).toBe("Checking...done.");
    expect(projectedAssistant?.blocks).toEqual([
      { type: "text", text: "Checking..." },
      expect.objectContaining({
        type: "tool_call",
        id: "call_todos",
        name: "todo_write",
        result: JSON.stringify({ ok: true }),
        complete: true,
        durationMs: 12,
      }),
      { type: "text", text: "done." },
    ]);
  });

  it("snapshots structured question, progress, and todo state and clears it on session switches", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    const assistant = store.startAssistantMessage({ now: 99 });
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "ask-question-1",
      toolName: "ask_user",
      input: {},
    });

    store.setQuestionRequest({
      id: "ask-question-1",
      context: "Need a read-only decision.",
      questions: [
        {
          id: "continue",
          type: "yes_no",
          question: "Continue?",
          recommended: "Yes",
        },
      ],
    });
    expect(
      store.setQuestionProgress({
        id: "ask-question-1",
        step: 0,
        answers: { continue: true },
        notes: { continue: "Looks good." },
        origin: "browser-a",
      }),
    ).toBe(true);
    store.setTodos([
      {
        id: "audit",
        content: "Audit parity",
        activeForm: "Auditing parity",
        status: "in_progress",
      },
    ]);
    const handoff = store.proposeProjectHandoff({
      id: "handoff-1",
      sessionId: store.getActiveSessionId(),
      createdAt: 100,
      targetInstanceId: "vscode-instance-1",
      targetWorkspaceName: "AgentLink",
      targetWorkspacePath: "/workspace/agentlink",
      mode: "code",
      instruction: "Continue the approved plan.",
    });
    expect(handoff.status).toBe("pending");
    store.addReadGrant({
      id: "read-grant-1",
      createdAt: 100,
      rootPath: "/workspace/agentlink",
      label: "agentlink",
      kind: "directory",
    });

    const response = store.getOrCreate({
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    expect(response.snapshot.ui.question?.id).toBe("ask-question-1");
    expect(response.snapshot.ui.questionProgress).toMatchObject({
      id: "ask-question-1",
      answers: { continue: true },
    });
    expect(response.snapshot.session.foreground.questionRequest?.id).toBe(
      "ask-question-1",
    );
    expect(response.snapshot.session.foreground.todos).toEqual([
      expect.objectContaining({ id: "audit", status: "in_progress" }),
    ]);
    expect(response.snapshot.ui.projectHandoff).toMatchObject({
      id: "handoff-1",
      status: "pending",
      instruction: "Continue the approved plan.",
    });
    expect(response.snapshot.ui.readGrants).toEqual([
      {
        id: "read-grant-1",
        createdAt: 100,
        rootPath: "/workspace/agentlink",
        label: "agentlink",
        kind: "directory",
      },
    ]);
    expect(store.removeReadGrant("read-grant-1")).toBe(true);
    expect(store.getReadGrants()).toEqual([]);
    expect(store.markProjectHandoffLaunching("handoff-1")?.status).toBe(
      "launching",
    );
    expect(store.failProjectHandoff("handoff-1", "target unavailable")).toBe(
      true,
    );
    expect(store.getProjectHandoff()).toMatchObject({
      id: "handoff-1",
      status: "failed",
      error: "target unavailable",
    });

    expect(store.answerQuestion("ask-question-1")).toMatchObject({
      toolCallId: "ask-question-1",
    });
    const answered = store.getOrCreate({
      now: 101,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    expect(answered.snapshot.ui.question).toBeNull();
    expect(answered.snapshot.ui.questionProgress).toBeNull();

    store.setQuestionRequest({
      id: "ask-question-2",
      context: "Another decision.",
      questions: [
        { id: "again", type: "yes_no", question: "Again?", recommended: "No" },
      ],
    });
    store.createSession(200);
    const nextSession = store.getOrCreate({
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    expect(nextSession.snapshot.ui.question).toBeNull();
    expect(nextSession.snapshot.session.foreground.todos).toEqual([]);
    expect(nextSession.snapshot.ui.projectHandoff).toBeNull();
  });

  it("answers against the provider tool-call ID when the UI request ID differs", () => {
    const store = createStore();
    const assistant = store.startAssistantMessage({ now: 100 });
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "tool-ask-provider",
      toolName: "ask_user",
      input: {},
    });
    store.setQuestionRequest({
      id: "question-ui-request",
      toolCallId: "tool-ask-provider",
      context: "Need a decision.",
      questions: [{ id: "continue", type: "yes_no", question: "Continue?" }],
    });

    const result = store.answerQuestion("question-ui-request", {
      continue: true,
    });

    expect(result).toMatchObject({
      messageId: assistant.id,
      toolCallId: "tool-ask-provider",
      responses: [{ question: "Continue?", answer: true }],
    });
  });

  it("returns ordered question attachment metadata and media", () => {
    const store = createStore();
    store.appendUserMessage({ id: "ask-user-1", text: "Ask me", now: 100 });
    const assistant = store.startAssistantMessage({ now: 101 });
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "ask-question-media",
      toolName: "ask_user",
      input: {},
    });
    store.setQuestionRequest({
      id: "ask-question-media",
      context: "Need context.",
      questions: [{ id: "first", type: "text", question: "What happened?" }],
    });

    const result = store.answerQuestion(
      "ask-question-media",
      {},
      { first: "See attachments" },
      {
        first: [
          {
            kind: "image",
            name: "screen.png",
            mimeType: "image/png",
            base64: "image-data",
          },
          {
            kind: "document",
            name: "brief.pdf",
            mimeType: "application/pdf",
            base64: "pdf-data",
          },
        ],
      },
    );

    expect(result).toEqual({
      messageId: assistant.id,
      toolCallId: "ask-question-media",
      responses: [
        {
          question: "What happened?",
          answer: null,
          note: "See attachments",
          attachments: [
            { kind: "image", name: "screen.png", mimeType: "image/png" },
            {
              kind: "document",
              name: "brief.pdf",
              mimeType: "application/pdf",
            },
          ],
        },
      ],
      media: [
        {
          kind: "image",
          name: "screen.png",
          mimeType: "image/png",
          base64: "image-data",
        },
        {
          kind: "document",
          name: "brief.pdf",
          mimeType: "application/pdf",
          base64: "pdf-data",
        },
      ],
    });
  });

  it("prepares the latest retryable assistant error without duplicating the user prompt", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    store.appendUserMessage({ id: "ask-user-1", text: "Retry me", now: 100 });
    const sessionId = store.getActiveSessionId();
    const assistant = store.startAssistantMessage({ now: 101 });
    store.finishAssistantErrorMessage({
      messageId: assistant.id,
      text: "I tried to call the model, but the request failed before a response was available. Please try again.",
      code: "model_error",
      retryable: true,
    });

    const retryableTurn = store.prepareLatestRetryableTurn({
      sessionId,
      now: 200,
    });
    expect(retryableTurn?.userMessage.id).toBe("ask-user-1");
    expect(retryableTurn?.toolResults).toEqual([]);

    const response = store.getOrCreate({
      now: 200,
      theme,
      modelCredentialStatus: credentialStatus,
    });
    expect(response.snapshot.session.foreground.projectedMessages).toEqual([
      expect.objectContaining({
        id: "ask-user-1",
        role: "user",
        content: "Retry me",
      }),
    ]);
    expect(
      store.prepareLatestRetryableTurn({ sessionId, now: 201 }),
    ).toBeNull();
  });

  it("prepares the latest retryable turn in a multi-turn transcript", () => {
    const store = createStore();
    store.appendUserMessage({ id: "ask-user-1", text: "First turn", now: 100 });
    const firstAssistant = store.startAssistantMessage({ now: 101 });
    store.finishAssistantMessage(firstAssistant.id, "First answer");
    store.appendUserMessage({
      id: "ask-user-2",
      text: "Second turn",
      now: 200,
    });
    const secondAssistant = store.startAssistantMessage({ now: 201 });
    store.finishAssistantErrorMessage({
      messageId: secondAssistant.id,
      text: "I tried to call the model, but the request failed before a response was available. Please try again.",
      code: "model_error",
      retryable: true,
    });
    const sessionId = store.getActiveSessionId();

    const retryableTurn = store.prepareLatestRetryableTurn({
      sessionId,
      now: 300,
    });

    expect(retryableTurn?.userMessage.id).toBe("ask-user-2");
    expect(retryableTurn?.toolResults).toEqual([]);
    const messages = store.getOrCreate({
      now: 300,
      theme,
      modelCredentialStatus: {
        state: "ready",
        providerId: "openai-codex",
        method: "oauth",
        modelScopes: ["chat"],
        grantedByOwnerId: "vscode-owner",
        grantedAt: 100,
      },
    }).snapshot.session.foreground.projectedMessages;
    expect(messages.map((message) => message.id)).toEqual([
      "ask-user-1",
      firstAssistant.id,
      "ask-user-2",
    ]);
  });

  it("captures completed ask_user tool results while preparing a retryable answer-resume failure", () => {
    const store = createStore();
    store.appendUserMessage({ id: "ask-user-1", text: "Ask me", now: 100 });
    const assistant = store.startAssistantMessage({ now: 101 });
    store.startAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "call_question",
      toolName: "ask_user",
      input: { context: "Need input.", questions: [] },
    });
    store.completeAssistantToolCall({
      messageId: assistant.id,
      toolCallId: "call_question",
      toolName: "ask_user",
      input: { context: "Need input.", questions: [] },
      result: JSON.stringify({
        ok: true,
        responses: [{ question: "Continue?", answer: true }],
      }),
      resultImages: [{ mimeType: "image/png", data: "image-data" }],
      resultDocuments: [
        {
          name: "brief.pdf",
          mimeType: "application/pdf",
          data: "pdf-data",
        },
      ],
      durationMs: 0,
    });
    store.finishAssistantErrorMessage({
      messageId: assistant.id,
      text: "Retryable failure after answer.",
      code: "model_error",
      retryable: true,
      preserveCompletedAskUserBlocks: true,
    });

    const retryableTurn = store.prepareLatestRetryableTurn({
      sessionId: store.getActiveSessionId(),
      now: 200,
    });

    expect(retryableTurn?.userMessage.id).toBe("ask-user-1");
    expect(retryableTurn?.toolResults).toEqual([
      {
        toolCallId: "call_question",
        toolName: "ask_user",
        input: { context: "Need input.", questions: [] },
        result: JSON.stringify({
          ok: true,
          responses: [{ question: "Continue?", answer: true }],
        }),
        resultImages: [{ mimeType: "image/png", data: "image-data" }],
        resultDocuments: [
          {
            name: "brief.pdf",
            mimeType: "application/pdf",
            data: "pdf-data",
          },
        ],
      },
    ]);
  });

  it("does not create an implicit session when retry has no explicit match", () => {
    const store = createStore();

    expect(
      store.prepareLatestRetryableTurn({
        sessionId: "browser-gateway:ask-agent:missing",
        now: 200,
      }),
    ).toBeNull();
    expect(store.getHistorySnapshot()).toEqual({ sessions: [] });
  });

  it("leaves retryable assistant errors without resendable user prompts untouched", () => {
    const store = createStore();
    const assistant = store.startAssistantMessage({ now: 100 });
    store.finishAssistantErrorMessage({
      messageId: assistant.id,
      text: "I tried to call the model, but the request failed before a response was available. Please try again.",
      retryable: true,
      code: "model_error",
    });
    const sessionId = store.getActiveSessionId();

    expect(
      store.prepareLatestRetryableTurn({ sessionId, now: 200 }),
    ).toBeNull();
    expect(
      store.getOrCreate({
        now: 200,
        theme,
        modelCredentialStatus: { state: "missing", reason: "Missing." },
      }).snapshot.session.foreground.projectedMessages,
    ).toEqual([
      expect.objectContaining({
        id: assistant.id,
        error: expect.objectContaining({ retryable: true }),
      }),
    ]);
  });

  it("does not prepare non-retryable assistant errors", () => {
    const store = createStore();
    store.appendUserMessage({ id: "ask-user-1", text: "Stopped", now: 100 });
    const assistant = store.startAssistantMessage({ now: 101 });
    store.finishAssistantErrorMessage({
      messageId: assistant.id,
      text: "Response stopped.",
      code: "model_stopped",
      retryable: false,
    });

    expect(
      store.prepareLatestRetryableTurn({
        sessionId: store.getActiveSessionId(),
        now: 200,
      }),
    ).toBeNull();
  });

  it("updates helper-owned model and reasoning state", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
    };

    expect(store.getModel()).toBe("gpt-6-luna");
    expect(store.getReasoningEffort()).toBe("low");
    expect(store.getAvailableModels().map((model) => model.id)).toEqual([
      "gpt-6-luna",
      "gpt-6.1-terra",
      "gpt-6.2-sol",
      "gpt-6.1-sol",
    ]);
    expect(
      store.getAvailableModels().map(({ contextWindow, maxInputTokens }) => ({
        contextWindow,
        maxInputTokens,
      })),
    ).toEqual([
      { contextWindow: 1_050_000, maxInputTokens: undefined },
      { contextWindow: 1_050_000, maxInputTokens: undefined },
      { contextWindow: 872_000, maxInputTokens: undefined },
      { contextWindow: 872_000, maxInputTokens: undefined },
    ]);
    expect(store.setReasoningEffort("high")).toBe(true);
    expect(store.setModel("gpt-6-luna")).toBe(true);

    const response = store.getOrCreate({
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });

    expect(response.snapshot.session.foreground.model).toBe("gpt-6-luna");
    expect(response.snapshot.session.foreground.reasoningEffort).toBe("high");
    expect(response.snapshot.session.foreground.thinkingEnabled).toBe(true);
  });

  it("does not advertise streaming as a future slice once credentials are ready", () => {
    const store = createStore();
    const credentialStatus: BrowserGatewayModelCredentialStatus = {
      state: "ready",
      providerId: "openai-codex",
      method: "oauth",
      modelScopes: ["chat"],
      grantedByOwnerId: "vscode-owner",
      grantedAt: 100,
      accountLabel: "acct@example.com",
    };

    const response = store.sendMessage({
      id: "ask-user-1",
      text: "Hello",
      now: 100,
      theme,
      modelCredentialStatus: credentialStatus,
    });

    const assistantText = response.snapshot.session.foreground.projectedMessages
      .filter((message) => message.role === "assistant")
      .map((message) => message.content)
      .join("\n");

    expect(assistantText).toContain("cached model credentials");
    expect(assistantText).not.toContain("next Phase 3B slice");
    expect(assistantText).not.toContain("streaming real model turns");
  });
});
