// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/preact";

import { App } from "./App.js";
import type { ChatWorkspaceViewSnapshot } from "@agentlink/protocol/chat-workspace";
import { act } from "preact/test-utils";

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

afterEach(() => cleanup());

function createVsCodeApi() {
  return {
    postMessage: vi.fn(),
    getState: vi.fn(() => undefined),
    setState: vi.fn(),
  };
}

function deliver(message: unknown): void {
  fireEvent(window, new MessageEvent("message", { data: message }));
}

function postedCommands(
  postMessage: ReturnType<typeof vi.fn>,
  command: string,
) {
  return postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter((message) => message.command === command);
}

function sessionLoaded(
  sessionId: string,
  message: string,
  transcriptRevision?: number,
) {
  return {
    type: "agentSessionLoaded",
    sessionId,
    transcriptRevision,
    title: `Loaded ${sessionId}`,
    mode: "code",
    model: "claude-opus-5",
    messages: [{ role: "user", content: message }],
    todos: [],
    lastInputTokens: 0,
    lastOutputTokens: 0,
  };
}

function createSnapshot(
  focusedTabId = "tab-1",
  controllerEpoch = "epoch-1",
): ChatWorkspaceViewSnapshot {
  return {
    controllerEpoch,
    focusedTabId,
    tabs: [
      {
        tabId: "tab-1",
        displayNumber: 1,
        label: "T1",
        sessionId: "session-1",
        placement: "docked",
        title: "First chat",
        status: "streaming",
        busy: true,
      },
      {
        tabId: "tab-2",
        displayNumber: 2,
        label: "T2",
        sessionId: "session-2",
        placement: "docked",
        title: "Second chat",
        status: "idle",
        busy: false,
      },
    ],
  };
}

describe("App chat workspace integration", () => {
  it("toggles Fast on and off in the active session composer", () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
    deliver({
      ...sessionLoaded("session-1", "Existing task"),
      model: "gpt-6.1-sol",
    });
    deliver({
      type: "agentModelsUpdate",
      models: [
        {
          id: "gpt-6.1-sol",
          displayName: "GPT-6.1 Sol",
          provider: "codex",
          authenticated: true,
          serviceTiers: ["fast"],
        },
      ],
    });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        model: "gpt-6.1-sol",
        serviceTier: "standard",
      },
    });

    const button = screen.getByRole("button", { name: "Fast" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(
      postedCommands(vscodeApi.postMessage, "agentSetServiceTier"),
    ).toEqual([
      expect.objectContaining({ tier: "fast" }),
      expect.objectContaining({ tier: "standard" }),
    ]);
  });

  it("shows handoff progress and preparation errors without a draft", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
    deliver(sessionLoaded("session-1", "Existing task"));
    deliver({
      type: "agentModelsUpdate",
      models: [
        {
          id: "claude-opus-5",
          displayName: "Claude Opus",
          provider: "anthropic",
          authenticated: true,
          reasoningEfforts: ["none", "low", "high"],
        },
      ],
    });
    deliver({
      type: "agentSlashCommandsUpdate",
      commands: [{ name: "handoff", source: "builtin", builtin: true }],
    });
    const input = container.querySelector(".chat-input") as HTMLTextAreaElement;
    input.value = "/handoff";
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(postedCommands(vscodeApi.postMessage, "agentSlashCommand")).toEqual([
      expect.objectContaining({ name: "handoff" }),
    ]);
    expect(screen.getByRole("status").textContent).toContain(
      "Preparing fresh-session handoff",
    );

    deliver({
      type: "agentHandoffResult",
      ok: false,
      error: "Wait for the session to become idle.",
    });
    expect(screen.queryByText("Preparing fresh-session handoff…")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "Wait for the session to become idle.",
    );

    input.value = "/handoff";
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: "Enter" });
    deliver({
      type: "agentHandoffDraft",
      draft: {
        id: "draft-1",
        sourceTitle: "Existing chat",
        markdown: "Continue this work",
      },
    });
    expect(screen.queryByText("Preparing fresh-session handoff…")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("region", { name: "Continue in a fresh session" }),
    ).toBeTruthy();
  });

  it("starts switched transcripts at the bottom without inheriting upward-scroll detection", () => {
    const animationFrames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 0;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        const id = ++nextFrameId;
        animationFrames.set(id, callback);
        return id;
      }),
    );
    vi.stubGlobal(
      "cancelAnimationFrame",
      vi.fn((id: number) => animationFrames.delete(id)),
    );
    const flushFrames = () => {
      while (animationFrames.size > 0) {
        const frames = [...animationFrames.values()];
        animationFrames.clear();
        frames.forEach((callback) => callback(0));
      }
    };
    const setGeometry = (
      transcript: HTMLElement,
      height: number,
      top: number,
    ) => {
      Object.defineProperties(transcript, {
        clientHeight: { configurable: true, value: 300 },
        scrollHeight: { configurable: true, writable: true, value: height },
        scrollTop: {
          configurable: true,
          get: () => top,
          set: (value: number) => {
            top = Math.max(0, Math.min(value, transcript.scrollHeight - 300));
          },
        },
      });
    };

    try {
      const { container } = render(<App vscodeApi={createVsCodeApi()} />);
      deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
      deliver(sessionLoaded("session-1", "First conversation"));
      const firstTranscript =
        container.querySelector<HTMLElement>(".chat-messages")!;
      setGeometry(firstTranscript, 1500, 0);
      flushFrames();
      expect(firstTranscript.scrollTop).toBe(1200);
      fireEvent.scroll(firstTranscript);

      deliver({
        type: "chatWorkspaceUpdate",
        snapshot: createSnapshot("tab-2"),
      });
      deliver(sessionLoaded("session-2", "Second conversation"));
      const secondTranscript =
        container.querySelector<HTMLElement>(".chat-messages")!;
      // A shorter transcript clamps the old scroll position before layout settles.
      setGeometry(secondTranscript, 900, 600);
      fireEvent.scroll(secondTranscript);
      Object.defineProperty(secondTranscript, "scrollHeight", { value: 1100 });
      flushFrames();
      expect(secondTranscript.scrollTop).toBe(800);

      secondTranscript.scrollTop = 100;
      fireEvent.scroll(secondTranscript);
      deliver({
        type: "chatWorkspaceUpdate",
        snapshot: createSnapshot("tab-1"),
      });
      const returnedTranscript =
        container.querySelector<HTMLElement>(".chat-messages")!;
      setGeometry(returnedTranscript, 1500, 0);
      flushFrames();
      expect(returnedTranscript.scrollTop).toBe(1200);
      expect(returnedTranscript).not.toBe(secondTranscript);

      deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
      expect(container.querySelector(".chat-messages")).toBe(
        returnedTranscript,
      );
      returnedTranscript.scrollTop = 100;
      fireEvent.scroll(returnedTranscript);
      flushFrames();
      expect(returnedTranscript.scrollTop).toBe(100);
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("renders a keyed workspace and addresses focus and New Tab commands", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });

    expect(screen.getByRole("tablist", { name: "Agent chats" })).toBeTruthy();
    expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(
      container.querySelector<HTMLElement>(".chat-session-pane")?.dataset
        .tabKey,
    ).toBe("tab-1:session-1");

    const tabSelectors =
      container.querySelectorAll<HTMLButtonElement>(".chat-tab-select");
    fireEvent.click(tabSelectors[1]!);
    expect(postedCommands(vscodeApi.postMessage, "chatTabFocus")).toEqual([
      {
        command: "chatTabFocus",
        controllerEpoch: "epoch-1",
        tabId: "tab-2",
        sessionId: "session-2",
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "New Tab" }));
    expect(postedCommands(vscodeApi.postMessage, "chatTabNew")).toEqual([
      {
        command: "chatTabNew",
        mode: "code",
        controllerEpoch: "epoch-1",
        tabId: "tab-1",
        sessionId: "session-1",
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "New Chat" }));
    expect(postedCommands(vscodeApi.postMessage, "chatTabNewChat")).toEqual([
      {
        command: "chatTabNewChat",
        mode: "code",
        projectId: undefined,
        controllerEpoch: "epoch-1",
        tabId: "tab-1",
        sessionId: "session-1",
      },
    ]);
  });

  it.each(["", "Keep my existing draft."])(
    "prefills Continue prompts without sending and preserves draft %j",
    async (existingDraft) => {
      const vscodeApi = createVsCodeApi();
      render(<App vscodeApi={vscodeApi} />);
      deliver({
        type: "stateUpdate",
        state: {
          sessionId: "session-1",
          mode: "code",
          model: "claude-opus-5",
          streaming: true,
          projects: [{ projectId: "project-1", displayName: "Project" }],
        },
      });
      deliver({
        type: "agentTextDelta",
        sessionId: "session-1",
        text: "Ready for another slice.",
      });
      deliver({
        type: "agentFinalMarker",
        sessionId: "session-1",
        marker: {
          status: "completed",
          source: "tool",
          summary: "Short final summary.",
          result: { type: "text", text: "Detailed final result." },
          continueAction: {
            label: "Implement next slice",
            prompt: "Please implement the next UI slice, without releasing it.",
          },
        },
      });
      deliver({ type: "agentDone", sessionId: "session-1" });
      deliver({
        type: "agentModelsUpdate",
        models: [
          {
            id: "claude-opus-5",
            displayName: "Claude Opus",
            provider: "anthropic",
            authenticated: true,
            reasoningEfforts: ["none", "low", "high"],
          },
        ],
      });

      const composer = screen.getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.input(composer, { target: { value: existingDraft } });
      const continueButton = screen.getByRole("button", {
        name: "Implement next slice",
      });
      expect(screen.getByText("Short final summary.")).toBeTruthy();
      expect(screen.getByText("Detailed final result.")).toBeTruthy();
      expect(
        screen.getByText(
          "Please implement the next UI slice, without releasing it.",
        ),
      ).toBeTruthy();
      fireEvent.click(continueButton);
      await waitFor(() => {
        expect(composer.value).toBe(
          [
            existingDraft,
            "Please implement the next UI slice, without releasing it.",
          ]
            .filter(Boolean)
            .join("\n\n"),
        );
        expect(document.activeElement).toBe(composer);
      });
      expect(postedCommands(vscodeApi.postMessage, "agentSend")).toHaveLength(
        0,
      );
      expect(screen.getByRole("button", { name: "Implement next slice" })).toBe(
        continueButton,
      );

      fireEvent.input(composer, {
        target: { value: "Only implement the button change." },
      });
      fireEvent.keyDown(composer, { key: "Enter" });
      await waitFor(() => {
        expect(postedCommands(vscodeApi.postMessage, "agentSend")).toEqual([
          expect.objectContaining({
            text: "Only implement the button change.",
          }),
        ]);
      });
    },
  );

  it("restores Auto Continue independently for each tab", async () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: true,
        projects: [{ projectId: "project-1", displayName: "Project" }],
      },
    });

    const autoContinue = screen.getByRole("button", { name: "Auto Continue" });
    fireEvent.click(autoContinue);
    expect(autoContinue.getAttribute("aria-pressed")).toBe("true");

    const tabSelectors =
      container.querySelectorAll<HTMLButtonElement>(".chat-tab-select");
    fireEvent.click(tabSelectors[1]!);
    expect(autoContinue.getAttribute("aria-pressed")).toBe("true");

    deliver({
      type: "chatWorkspaceUpdate",
      snapshot: createSnapshot("tab-2"),
    });
    expect(autoContinue.getAttribute("aria-pressed")).toBe("false");
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-2",
        mode: "code",
        model: "claude-opus-5",
        streaming: false,
        projects: [{ projectId: "project-1", displayName: "Project" }],
      },
    });
    deliver({
      type: "chatWorkspaceUpdate",
      snapshot: createSnapshot("tab-1"),
    });

    await waitFor(() => {
      expect(autoContinue.getAttribute("aria-pressed")).toBe("true");
    });
  });

  it("leaves Auto Continue to the host and mirrors its state for inactive tabs", async () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: true,
        projects: [{ projectId: "project-1", displayName: "Project" }],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Auto Continue" }));
    expect(
      postedCommands(vscodeApi.postMessage, "agentSetAutoContinue"),
    ).toContainEqual(
      expect.objectContaining({ sessionId: "session-1", enabled: true }),
    );

    const tabSelectors =
      container.querySelectorAll<HTMLButtonElement>(".chat-tab-select");
    fireEvent.click(tabSelectors[1]!);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-2",
        mode: "code",
        model: "claude-opus-5",
        streaming: false,
        projects: [{ projectId: "project-1", displayName: "Project" }],
      },
    });
    deliver({
      type: "agentFinalMarker",
      sessionId: "session-1",
      marker: {
        status: "waiting_for_user",
        source: "tool",
        summary: "Need a decision.",
      },
    });
    deliver({
      type: "agentDone",
      sessionId: "session-1",
      transcriptRevision: 2,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });
    // The host decides; the webview never sends a continue prompt itself.
    deliver({
      type: "agentAutoContinueState",
      sessionId: "session-1",
      enabled: false,
      status: "Auto Continue stopped because the agent is waiting for input.",
      transcriptAction: {
        kind: "stopped",
        reason: "Auto Continue stopped because the agent is waiting for input.",
      },
    });
    expect(postedCommands(vscodeApi.postMessage, "agentSend")).toHaveLength(0);

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: false,
        projects: [{ projectId: "project-1", displayName: "Project" }],
      },
    });
    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "Auto Continue" })
          .getAttribute("aria-pressed"),
      ).toBe("false");
    });
    expect(postedCommands(vscodeApi.postMessage, "agentSend")).toHaveLength(0);
  });

  it("keeps the model catalog after closing a restored tab", async () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    const initialSnapshot = createSnapshot("tab-1");
    deliver({ type: "chatWorkspaceUpdate", snapshot: initialSnapshot });
    deliver({
      type: "agentModelsUpdate",
      models: [
        {
          id: "claude-opus-5",
          displayName: "Claude Opus",
          provider: "anthropic",
          authenticated: true,
          reasoningEfforts: ["none", "low", "high"],
        },
      ],
    });
    deliver(sessionLoaded("session-1", "transcript for A"));

    const afterClose = createSnapshot("tab-2");
    afterClose.tabs = [afterClose.tabs[1]!];
    deliver({ type: "chatWorkspaceUpdate", snapshot: afterClose });
    deliver({
      ...sessionLoaded("session-2", "transcript for B"),
      origin: "focus",
    });

    const composer = container.querySelector(
      ".chat-input",
    ) as HTMLTextAreaElement;
    fireEvent.input(composer, { target: { value: "continue the session" } });
    fireEvent.click(screen.getByTitle("Send message (Enter)"));

    expect(screen.queryByText("Checking model setup")).toBeNull();
    expect(postedCommands(vscodeApi.postMessage, "agentSend")).toEqual([
      expect.objectContaining({
        text: "continue the session",
        sessionId: "session-2",
      }),
    ]);
  });

  it("retains model setup while a reloaded tab handoff is batched", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    const initialSnapshot = createSnapshot("tab-1");
    deliver({ type: "chatWorkspaceUpdate", snapshot: initialSnapshot });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: false,
        reasoningEffort: "high",
        thinkingEnabled: true,
      },
    });

    const afterClose = createSnapshot("tab-2");
    afterClose.tabs = [afterClose.tabs[1]!];
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: "agentModelsUpdate",
            models: [
              {
                id: "claude-opus-5",
                displayName: "Claude Opus",
                provider: "anthropic",
                authenticated: true,
                reasoningEfforts: ["none", "low", "high"],
              },
            ],
          },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "chatWorkspaceUpdate", snapshot: afterClose },
        }),
      );
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            ...sessionLoaded("session-2", "transcript for B"),
            origin: "focus",
          },
        }),
      );
    });

    expect(screen.queryByText("Checking model setup")).toBeNull();
    expect(container.querySelector(".chat-input")).not.toBeNull();
  });

  it("uses the target mode's model when switching an empty chat", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: null,
        mode: "code",
        model: "gpt-6-sol",
        streaming: false,
        projects: [{ projectId: "project-1", displayName: "Project" }],
      },
    });
    deliver({
      type: "agentModesUpdate",
      modes: [
        { slug: "code", name: "Code", icon: "code" },
        { slug: "architect", name: "Architect", icon: "symbol-structure" },
      ],
    });
    deliver({
      type: "agentModelsUpdate",
      models: [
        {
          id: "gpt-6-sol",
          displayName: "Sol",
          provider: "codex",
          authenticated: true,
        },
        {
          id: "gpt-6-astra",
          displayName: "Astra",
          provider: "codex",
          authenticated: true,
        },
        {
          id: "other-model",
          displayName: "Other",
          provider: "test",
          authenticated: true,
        },
      ],
    });

    fireEvent.click(screen.getByTitle("Mode: Code"));
    fireEvent.click(screen.getByRole("button", { name: "Architect" }));
    expect(
      postedCommands(
        vscodeApi.postMessage,
        "agentRememberSessionlessSelection",
      ),
    ).toEqual([expect.objectContaining({ mode: "architect" })]);
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: null,
        mode: "architect",
        model: "gpt-6-astra",
        streaming: false,
      },
    });
    expect(screen.getByTitle(/Model: Astra/)).toBeTruthy();
    fireEvent.click(screen.getByTitle(/Model: Astra/));
    fireEvent.click(screen.getByRole("button", { name: /Other/ }));
    expect(screen.getByTitle(/Model: Other/)).toBeTruthy();

    fireEvent.click(screen.getByTitle("Mode: Architect"));
    fireEvent.click(screen.getByRole("button", { name: "Code" }));
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: null,
        mode: "code",
        model: "gpt-6-sol",
        streaming: false,
      },
    });
    expect(screen.getByTitle(/Model: Sol/)).toBeTruthy();
    expect(container.querySelector(".chat-input")).toBeTruthy();
  });

  it("keeps composer selections made before the first message", async () => {
    const vscodeApi = createVsCodeApi();
    const snapshot = createSnapshot("tab-1");
    snapshot.tabs[0] = {
      ...snapshot.tabs[0]!,
      sessionId: null,
      status: "idle",
      busy: false,
    };
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: null,
        mode: "code",
        model: "model-a",
        streaming: false,
        reasoningEffort: "high",
        thinkingEnabled: true,
        agentWriteApproval: "prompt",
        commandApprovalPolicy: "safe",
        configuredCommandApprovalPolicy: "safe",
        projects: [
          {
            projectId: "project-1",
            displayName: "Project",
            availability: "available",
          },
        ],
      },
    });
    deliver({
      type: "agentModesUpdate",
      modes: [
        { slug: "code", name: "Code", icon: "code" },
        { slug: "ask", name: "Ask", icon: "comment-discussion" },
      ],
    });
    deliver({
      type: "agentModelsUpdate",
      models: [
        {
          id: "model-a",
          displayName: "Model A",
          provider: "test",
          authenticated: true,
          reasoningEfforts: ["none", "low", "high"],
        },
        {
          id: "model-b",
          displayName: "Model B",
          provider: "test",
          authenticated: true,
          reasoningEfforts: ["none", "low", "high"],
        },
      ],
    });

    fireEvent.click(screen.getByTitle("Mode: Code"));
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    expect(screen.getByTitle("Mode: Ask")).toBeTruthy();

    fireEvent.click(screen.getByTitle(/Model: Model A/));
    fireEvent.click(screen.getByRole("button", { name: /Model B/ }));
    expect(screen.getByTitle(/Model: Model B/)).toBeTruthy();

    fireEvent.click(screen.getByTitle("Reasoning: High"));
    fireEvent.click(screen.getByRole("button", { name: "Low" }));
    expect(screen.getByTitle("Reasoning: Low")).toBeTruthy();

    fireEvent.click(screen.getByTitle("Writes: Prompt"));
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    expect(screen.getByTitle("Writes: Project")).toBeTruthy();

    fireEvent.click(screen.getByTitle(/Let a separate reviewer approve/));

    deliver({
      type: "stateUpdate",
      state: {
        sessionId: null,
        mode: "code",
        model: "model-a",
        streaming: false,
        reasoningEffort: "high",
        thinkingEnabled: true,
        agentWriteApproval: "prompt",
        commandApprovalPolicy: "safe",
        configuredCommandApprovalPolicy: "safe",
      },
    });
    expect(screen.getByTitle("Mode: Ask")).toBeTruthy();
    expect(screen.getByTitle(/Model: Model B/)).toBeTruthy();
    expect(screen.getByTitle("Reasoning: Low")).toBeTruthy();
    expect(screen.getByTitle("Writes: Project")).toBeTruthy();

    const composer = container.querySelector(
      ".chat-input",
    ) as HTMLTextAreaElement;
    fireEvent.input(composer, { target: { value: "first message" } });
    fireEvent.click(screen.getByTitle("Send message (Enter)"));

    expect(postedCommands(vscodeApi.postMessage, "chatTabNewChat")).toEqual([]);
    expect(postedCommands(vscodeApi.postMessage, "agentSetModel")).toEqual([]);
    expect(
      postedCommands(
        vscodeApi.postMessage,
        "agentRememberSessionlessSelection",
      ),
    ).toEqual([
      expect.objectContaining({ mode: "ask" }),
      expect.objectContaining({ mode: "ask", model: "model-b" }),
      expect.objectContaining({ mode: "ask", effort: "low" }),
    ]);
    expect(
      postedCommands(vscodeApi.postMessage, "agentSetWriteApproval"),
    ).toEqual([]);
    expect(
      postedCommands(vscodeApi.postMessage, "agentSetCommandApprovalPolicy"),
    ).toEqual([]);
    expect(postedCommands(vscodeApi.postMessage, "agentSend")).toEqual([
      expect.objectContaining({
        sessionId: null,
        mode: "ask",
        model: "model-b",
        reasoningEffort: "low",
        thinkingEnabled: true,
        agentWriteApproval: "project",
        commandApprovalPolicy: "approve-for-me",
      }),
    ]);
  });

  it("renders ask_user from an explicitly correlated question request", () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));

    deliver({
      type: "agentQuestionRequest",
      sessionId: "session-1",
      id: "question-a",
      toolCallId: "tool-ask-a",
      context: "Need a decision.",
      questions: [
        {
          id: "continue",
          type: "yes_no",
          question: "Continue?",
        },
      ],
    });

    expect(screen.getByText("Continue?")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^ask_user/ })).toBeTruthy();
  });

  it("routes question cards to their owning tab", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));

    deliver({
      type: "agentQuestionRequest",
      sessionId: "session-2",
      id: "question-b",
      context: "Only T2 should show this question.",
      questions: [
        {
          id: "choice",
          type: "multiple_choice",
          question: "Choose for T2",
          options: ["one", "two"],
          recommended: "one",
        },
      ],
    });

    expect(screen.queryByText("Choose for T2")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));

    await waitFor(() => {
      expect(screen.getByText("Choose for T2")).toBeTruthy();
    });
  });

  it("keeps a separate composer draft for each tab", () => {
    const { container } = render(<App vscodeApi={createVsCodeApi()} />);
    const composer = () =>
      container.querySelector(".chat-input") as HTMLTextAreaElement;
    const focusTab = (tab: 1 | 2) => {
      deliver({
        type: "chatWorkspaceUpdate",
        snapshot: createSnapshot(`tab-${tab}`),
      });
      deliver({
        ...sessionLoaded(`session-${tab}`, `transcript ${tab}`),
        origin: "focus",
      });
    };

    focusTab(1);
    fireEvent.input(composer(), { target: { value: "draft for T1" } });
    focusTab(2);
    expect(composer().value).toBe("");
    fireEvent.input(composer(), { target: { value: "draft for T2" } });
    focusTab(1);
    expect(composer().value).toBe("draft for T1");
    focusTab(2);
    expect(composer().value).toBe("draft for T2");
  });

  it("keeps partial question answers across tab switches", async () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    const focusTab = (tab: 1 | 2) => {
      deliver({
        type: "chatWorkspaceUpdate",
        snapshot: createSnapshot(`tab-${tab}`),
      });
      deliver({
        ...sessionLoaded(`session-${tab}`, `transcript ${tab}`),
        origin: "focus",
      });
    };
    const ask = (tab: 1 | 2) =>
      deliver({
        type: "agentQuestionRequest",
        sessionId: `session-${tab}`,
        id: `question-${tab}`,
        context: "",
        questions: [
          {
            id: "choice",
            type: "multiple_choice",
            question: `Choose for T${tab}`,
            options: ["one", "two"],
          },
          { id: "detail", type: "text", question: `Explain for T${tab}` },
          { id: "last", type: "yes_no", question: `Finish T${tab}?` },
        ],
      });
    const composer = () =>
      container.querySelector(".chat-input") as HTMLTextAreaElement;
    const detail = () =>
      container.querySelector(".question-text-input") as HTMLTextAreaElement;

    focusTab(1);
    ask(1);
    fireEvent.click(await screen.findByRole("button", { name: "two" }));
    fireEvent.input(composer(), { target: { value: "first note" } });
    deliver({ type: "agentInjectAttachment", path: "src/evidence.ts" });
    await waitFor(() => expect(container.textContent).toContain("evidence.ts"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Explain for T1");
    fireEvent.input(detail(), { target: { value: "half an answer" } });
    await waitFor(() =>
      expect(
        postedCommands(vscodeApi.postMessage, "agentQuestionProgress").at(-1),
      ).toMatchObject({ answers: { detail: "half an answer" } }),
    );

    // The other tab has its own pending question, which must start untouched.
    focusTab(2);
    ask(2);
    await screen.findByText("Choose for T2");
    expect(composer().value).toBe("");
    expect(container.textContent).not.toContain("evidence.ts");

    focusTab(1);
    await screen.findByText("Explain for T1");
    expect(detail().value).toBe("half an answer");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByText("Choose for T1");
    expect(
      screen
        .getByRole("button", { name: "two" })
        .classList.contains("selected"),
    ).toBe(true);
    await waitFor(() => expect(composer().value).toBe("first note"));
    expect(container.textContent).toContain("evidence.ts");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Explain for T1");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Yes" }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Submit" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(
      postedCommands(vscodeApi.postMessage, "agentQuestionResponse"),
    ).toEqual([
      expect.objectContaining({
        id: "question-1",
        answers: { choice: "two", detail: "half an answer", last: true },
        notes: expect.objectContaining({ choice: "first note" }),
        attachments: {
          choice: [
            { kind: "file", name: "evidence.ts", path: "src/evidence.ts" },
          ],
        },
      }),
    ]);
  });

  it("routes approval cards and clears to their owning tab and request", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));

    deliver({
      type: "showApproval",
      sessionId: "session-2",
      request: {
        kind: "write",
        id: "approval-b",
        filePath: "src/only-t2.ts",
        writeOperation: "modify",
      },
    });

    expect(screen.queryByText("src/only-t2.ts")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));

    await waitFor(() => {
      expect(screen.getByText("src/only-t2.ts")).toBeTruthy();
    });

    deliver({ type: "idle", sessionId: "session-1", id: "approval-b" });
    deliver({ type: "idle", sessionId: "session-2", id: "approval-other" });
    expect(screen.getByText("src/only-t2.ts")).toBeTruthy();

    deliver({ type: "idle", sessionId: "session-2", id: "approval-b" });
    await waitFor(() => {
      expect(screen.queryByText("src/only-t2.ts")).toBeNull();
    });

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));
    expect(screen.queryByText("src/only-t2.ts")).toBeNull();
  });

  it("keeps background approvals in their owning tab", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));

    deliver({
      type: "showApproval",
      sessionId: "session-1",
      request: {
        kind: "write",
        id: "approval-bg",
        filePath: "src/background-owned.ts",
        writeOperation: "modify",
        backgroundTask: "Detached review",
      },
    });

    expect(screen.queryByText("src/background-owned.ts")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));
    expect(screen.getByText("src/background-owned.ts")).toBeTruthy();
    expect(screen.getByText("Detached review")).toBeTruthy();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));
    expect(screen.queryByText("src/background-owned.ts")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));
    expect(screen.getByText("src/background-owned.ts")).toBeTruthy();

    deliver({ type: "idle", sessionId: "session-1", id: "approval-bg" });
    await waitFor(() => {
      expect(screen.queryByText("src/background-owned.ts")).toBeNull();
    });
  });

  it("keeps coordinator-less background questions globally visible", () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));

    deliver({
      type: "agentQuestionRequest",
      id: "question-bg",
      context: "A detached background agent needs input.",
      questions: [
        {
          id: "continue",
          type: "yes_no",
          question: "Continue background work?",
        },
      ],
      backgroundTask: "Detached review",
    });

    expect(screen.getByText("Continue background work?")).toBeTruthy();
    expect(screen.getByText("Detached review")).toBeTruthy();
  });

  it("keeps BTW cards with their originating chat across tab switches", () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));
    deliver({
      type: "agentBtwLoading",
      sessionId: "session-1",
      requestId: "btw-1",
      question: "Question for A",
    });

    expect(screen.getByText("Question for A")).toBeTruthy();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver({
      ...sessionLoaded("session-2", "transcript for B"),
      origin: "focus",
    });
    expect(screen.queryByText("Question for A")).toBeNull();

    deliver({
      type: "agentBtwProgress",
      sessionId: "session-1",
      requestId: "btw-1",
      answer: "Answer for A while inactive",
      tools: [],
      warnings: [],
      budget: {
        apiTurns: 1,
        maxApiTurns: 5,
        toolCalls: 0,
        maxToolCalls: 10,
      },
    });
    expect(screen.queryByText("Answer for A while inactive")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      ...sessionLoaded("session-1", "transcript for A"),
      origin: "focus",
    });

    expect(screen.getByText("Question for A")).toBeTruthy();
    expect(screen.getByText("Answer for A while inactive")).toBeTruthy();
  });

  it("asks /btw follow-ups and sends the thread to the main chat", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));
    deliver({
      type: "agentBtwLoading",
      sessionId: "session-1",
      requestId: "btw-1",
      question: "First side question",
    });
    deliver({
      type: "agentBtwResponse",
      sessionId: "session-1",
      requestId: "btw-1",
      question: "First side question",
      answer: "First side answer",
    });

    const input = container.querySelector(".btw-input") as HTMLTextAreaElement;
    input.value = "Second side question";
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(postedCommands(vscodeApi.postMessage, "agentBtwAsk")).toEqual([
      expect.objectContaining({
        question: "Second side question",
        history: [
          { question: "First side question", answer: "First side answer" },
        ],
      }),
    ]);

    deliver({
      type: "agentBtwLoading",
      sessionId: "session-1",
      requestId: "btw-2",
      question: "Second side question",
      history: [
        { question: "First side question", answer: "First side answer" },
      ],
    });
    deliver({
      type: "agentBtwResponse",
      sessionId: "session-1",
      requestId: "btw-2",
      question: "Second side question",
      answer: "Second side answer",
    });
    expect(screen.getByText("First side answer")).toBeTruthy();
    expect(screen.getByText("Second side answer")).toBeTruthy();

    input.value = "Please apply this";
    fireEvent.input(input);
    fireEvent.click(screen.getByRole("button", { name: /Send to chat/ }));

    const sends = postedCommands(vscodeApi.postMessage, "agentSend");
    expect(sends).toHaveLength(1);
    const text = String(sends[0]?.text);
    expect(sends[0]?.displayText).toBe(text);
    expect(text.startsWith("Please apply this\n")).toBe(true);
    expect(text).toContain("<btw_side_thread>");
    expect(text).toContain(
      "<question>\nFirst side question\n</question>\n<answer>\nFirst side answer\n</answer>",
    );
    expect(text).toContain(
      "<question>\nSecond side question\n</question>\n<answer>\nSecond side answer\n</answer>",
    );
    expect(container.querySelector(".btw-panel")).toBeNull();
  });

  it("isolates context usage and queued messages across tab switches", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: true,
        thinkingEnabled: true,
        reasoningEffort: "high",
        contextBudget: {
          maxInputTokens: 1_000_000,
          usedInputTokens: 250_000,
          outputReservation: 0,
        },
      },
    });
    deliver({
      type: "agentTokenEstimate",
      sessionId: "session-1",
      estimatedTotalUsed: 250_000,
    });
    deliver({
      type: "agentQueuedMessage",
      sessionId: "session-1",
      queueId: "queue-1",
      text: "queued for the first tab",
      displayText: "queued for the first tab",
      isSlashCommand: false,
    });

    expect(
      container.querySelector(".context-bar-label")?.textContent,
    ).toContain("250.0k");
    expect(screen.getByText("queued for the first tab")).toBeTruthy();

    const unboundSecondTab = createSnapshot("tab-2");
    unboundSecondTab.tabs[1] = {
      ...unboundSecondTab.tabs[1]!,
      sessionId: null,
    };
    deliver({ type: "chatWorkspaceUpdate", snapshot: unboundSecondTab });
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: true,
        contextBudget: {
          maxInputTokens: 1_000_000,
          usedInputTokens: 250_000,
          outputReservation: 0,
        },
      },
    });
    expect(container.querySelector(".context-bar-label")).toBeNull();
    expect(screen.queryByText("queued for the first tab")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    expect(container.querySelector(".context-bar-label")).toBeNull();

    deliver({
      type: "agentDone",
      sessionId: "session-1",
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      type: "agentSessionLoaded",
      sessionId: "session-1",
      title: "First chat",
      mode: "code",
      model: "claude-opus-5",
      messages: [],
      todos: [],
      lastInputTokens: 0,
      lastOutputTokens: 0,
    });

    expect(
      container.querySelector(".context-bar-label")?.textContent,
    ).toContain("250.0k");
    expect(screen.getByText("queued for the first tab")).toBeTruthy();
  });

  it("rejects late session loads without consuming inactive events", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    expect(screen.getAllByText("transcript for A")).not.toHaveLength(0);

    deliver({
      type: "agentQueuedMessage",
      sessionId: "session-2",
      queueId: "queue-b",
      text: "buffered for B",
      displayText: "buffered for B",
      isSlashCommand: false,
    });
    deliver(sessionLoaded("session-2", "late overwrite from B"));
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-2",
        mode: "code",
        model: "claude-opus-5",
        streaming: false,
        contextBudget: {
          maxInputTokens: 1_000_000,
          usedInputTokens: 400_000,
          outputReservation: 0,
        },
      },
    });

    expect(screen.getAllByText("transcript for A")).not.toHaveLength(0);
    expect(screen.queryByText("late overwrite from B")).toBeNull();
    expect(screen.queryByText("buffered for B")).toBeNull();
    expect(document.querySelector(".context-bar-label")).toBeNull();

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));

    await waitFor(() => {
      expect(screen.getAllByText("transcript for B")).not.toHaveLength(0);
      expect(screen.getByText("buffered for B")).toBeTruthy();
    });
  });

  it("does not restore a cached projection from a previous controller epoch", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "pre-reset transcript for A", 1));
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "pre-reset transcript for B", 1));

    deliver({
      type: "chatWorkspaceUpdate",
      snapshot: createSnapshot("tab-1", "epoch-2"),
    });

    expect(screen.queryByText("pre-reset transcript for A")).toBeNull();
    expect(screen.queryByText("pre-reset transcript for B")).toBeNull();

    deliver(
      sessionLoaded("session-1", "post-reset canonical transcript for A", 1),
    );
    await waitFor(() => {
      expect(
        screen.getAllByText("post-reset canonical transcript for A"),
      ).not.toHaveLength(0);
    });
  });

  it("hydrates an uncached tab when an inactive completion has the same revision", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A", 1));
    deliver({
      type: "agentDone",
      sessionId: "session-2",
      transcriptRevision: 2,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "first canonical transcript for B", 2));

    await waitFor(() => {
      expect(
        screen.getAllByText("first canonical transcript for B"),
      ).not.toHaveLength(0);
    });
  });

  it("does not duplicate a turn that completes while its tab is inactive", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "last user message in A", 1));
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: true,
      },
    });

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B", 1));
    deliver({
      type: "agentTextDelta",
      sessionId: "session-1",
      text: "assistant completed while A was inactive",
    });
    deliver({
      type: "agentDone",
      sessionId: "session-1",
      transcriptRevision: 2,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      ...sessionLoaded("session-1", "persisted transcript revision 2", 2),
      origin: "focus",
    });

    await waitFor(() => {
      expect(
        screen.getAllByText("assistant completed while A was inactive"),
      ).toHaveLength(1);
    });
    expect(screen.queryByText("persisted transcript revision 2")).toBeNull();
  });

  it("keeps live assistant content after the last user message when a cached tab is focused", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "last user message in A", 1));
    deliver({
      type: "stateUpdate",
      state: {
        sessionId: "session-1",
        mode: "code",
        model: "claude-opus-5",
        streaming: true,
      },
    });
    deliver({
      type: "agentTextDelta",
      sessionId: "session-1",
      text: "assistant content after the last user message",
    });
    deliver({
      type: "agentDone",
      sessionId: "session-1",
      transcriptRevision: 2,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });
    await waitFor(() => {
      expect(
        screen.getAllByText("assistant content after the last user message"),
      ).toHaveLength(1);
    });

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B", 1));
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      ...sessionLoaded("session-1", "stale persisted tail for A", 2),
      origin: "focus",
      backgroundResults: [
        {
          sessionId: "bg-completed-while-inactive",
          task: "Inactive review",
          status: "completed",
          resultText: "recovered background result",
          completedAt: 1,
        },
      ],
    });

    await waitFor(() => {
      expect(
        screen.getAllByText("assistant content after the last user message"),
      ).toHaveLength(1);
      expect(screen.getAllByText("recovered background result")).toHaveLength(
        1,
      );
    });
    expect(screen.queryByText("stale persisted tail for A")).toBeNull();

    deliver(sessionLoaded("session-1", "older duplicate load for A", 1));
    expect(
      screen.getAllByText("assistant content after the last user message"),
    ).toHaveLength(1);
    expect(screen.queryByText("older duplicate load for A")).toBeNull();

    deliver(sessionLoaded("session-1", "newer authoritative load for A", 3));
    expect(
      screen.getAllByText("newer authoritative load for A"),
    ).not.toHaveLength(0);
    expect(
      screen.queryByText("assistant content after the last user message"),
    ).toBeNull();
    expect(
      document.querySelectorAll(".message.user-message .markdown-body p"),
    ).toHaveLength(1);
  });

  it("accepts a higher-revision destructive replacement as the first cached-focus load", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "original transcript for A", 4));
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B", 1));

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "reverted transcript for A", 5));

    await waitFor(() => {
      expect(screen.getAllByText("reverted transcript for A")).not.toHaveLength(
        0,
      );
    });
    expect(screen.queryByText("original transcript for A")).toBeNull();
  });

  it("resets pagination state when restoring a cached tab", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      ...sessionLoaded("session-1", "transcript for A", 1),
      userTurnOffset: 1,
      hasMoreBefore: true,
    });
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver({
      ...sessionLoaded("session-2", "transcript for B", 1),
      userTurnOffset: 2,
      hasMoreBefore: true,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Show earlier messages/ }),
    );
    expect(
      postedCommands(vscodeApi.postMessage, "agentLoadEarlierSessionMessages"),
    ).toEqual([
      expect.objectContaining({
        sessionId: "session-2",
        beforeUserTurnOffset: 2,
      }),
    ]);

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver({
      ...sessionLoaded("session-1", "stale persisted tail for A", 1),
      origin: "focus",
    });
    deliver({
      type: "agentSessionChunk",
      sessionId: "session-2",
      messages: [{ role: "user", content: "late history from B" }],
      userTurnOffset: 0,
      hasMoreBefore: false,
    });

    expect(screen.queryByText("late history from B")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Show earlier messages/ }),
    );
    expect(
      postedCommands(vscodeApi.postMessage, "agentLoadEarlierSessionMessages"),
    ).toEqual([
      expect.objectContaining({ sessionId: "session-2" }),
      expect.objectContaining({
        sessionId: "session-1",
        beforeUserTurnOffset: 1,
      }),
    ]);
  });

  it("does not duplicate an inactive queued interjection after terminal replay", async () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));

    deliver({
      type: "agentQueuedMessage",
      sessionId: "session-2",
      queueId: "queue-b",
      text: "interject once",
      displayText: "interject once",
      isSlashCommand: false,
    });
    deliver({
      type: "agentInterjection",
      sessionId: "session-2",
      queueId: "queue-b",
      text: "interject once",
      displayText: "interject once",
      isSlashCommand: false,
    });
    deliver({
      type: "agentDone",
      sessionId: "session-2",
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
    });

    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver({
      ...sessionLoaded("session-2", "transcript for B"),
      origin: "focus",
    });

    await waitFor(() => {
      expect(screen.getAllByText("interject once")).toHaveLength(1);
    });
    expect(screen.queryByText("Queued (1)")).toBeNull();
    expect(postedCommands(vscodeApi.postMessage, "agentSend")).toHaveLength(0);
  });

  it("replays the exact confirmed address and allows cancellation", () => {
    const vscodeApi = createVsCodeApi();
    render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
    deliver({
      type: "chatTabActionConfirmationRequested",
      request: {
        command: "chatTabLoadSession",
        action: "load_session",
        address: {
          controllerEpoch: "confirmation-epoch",
          tabId: "tab-2",
          sessionId: "session-2",
        },
        mode: "ask",
        projectId: "project-2",
        targetSessionId: "saved-session",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Keep current chat" }));
    expect(
      postedCommands(vscodeApi.postMessage, "chatTabLoadSession"),
    ).toHaveLength(0);

    deliver({
      type: "chatTabActionConfirmationRequested",
      request: {
        command: "chatTabLoadSession",
        action: "load_session",
        address: {
          controllerEpoch: "confirmation-epoch",
          tabId: "tab-2",
          sessionId: "session-2",
        },
        mode: "ask",
        projectId: "project-2",
        targetSessionId: "saved-session",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Stop and load chat" }));

    expect(postedCommands(vscodeApi.postMessage, "chatTabLoadSession")).toEqual(
      [
        {
          command: "chatTabLoadSession",
          controllerEpoch: "confirmation-epoch",
          tabId: "tab-2",
          sessionId: "session-2",
          mode: "ask",
          projectId: "project-2",
          targetSessionId: "saved-session",
          stopRunning: true,
        },
      ],
    );
  });

  it("applies a stale-action snapshot and shows recoverable feedback", () => {
    const vscodeApi = createVsCodeApi();
    const { container } = render(<App vscodeApi={vscodeApi} />);
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-2") });
    deliver(sessionLoaded("session-2", "transcript for B"));
    deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot("tab-1") });
    deliver(sessionLoaded("session-1", "transcript for A"));
    deliver({
      type: "agentQueuedMessage",
      sessionId: "session-1",
      queueId: "queue-a",
      text: "queued for A",
      displayText: "queued for A",
      isSlashCommand: false,
    });

    deliver({
      type: "chatTabActionRejected",
      rejection: {
        command: "chatTabFocus",
        reason: "stale_session",
        snapshot: createSnapshot("tab-2"),
      },
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "That chat tab changed. Please try the action again.",
    );
    expect(
      container.querySelector<HTMLElement>(".chat-session-pane")?.dataset
        .tabKey,
    ).toBe("tab-2:session-2");
    expect(screen.getAllByText("transcript for B")).not.toHaveLength(0);
    expect(screen.queryByText("transcript for A")).toBeNull();
    expect(screen.queryByText("queued for A")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss tab message" }),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("detected questions on session restore", () => {
    function loadWithFinalMarker(marker?: Record<string, unknown>) {
      deliver({
        ...sessionLoaded("session-1", "Ship it"),
        messages: [
          { role: "user", content: "Ship it" },
          {
            role: "assistant",
            content: [{ type: "text", text: "Pushed to main." }],
            ...(marker ? { uiHint: { finalMarker: marker } } : {}),
          },
        ],
      });
    }

    it("re-offers a card when the restored turn was waiting for the user", () => {
      const vscodeApi = createVsCodeApi();
      render(<App vscodeApi={vscodeApi} />);
      deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
      loadWithFinalMarker({
        status: "waiting_for_user",
        source: "tool",
        summary: "Pushed to main. Have you reloaded VS Code?",
      });

      const requests = postedCommands(
        vscodeApi.postMessage,
        "agentDetectQuestion",
      );
      expect(requests).toEqual([
        expect.objectContaining({
          text: "Pushed to main. Have you reloaded VS Code?",
          waitingForUser: true,
        }),
      ]);

      deliver({
        type: "agentDetectQuestionResult",
        requestId: requests[0].requestId,
        messageId: requests[0].messageId,
        detected: {
          kind: "yes_no",
          prompt: "Have you reloaded VS Code?",
          options: [
            { label: "Yes", payload: "Yes" },
            { label: "No", payload: "No" },
          ],
        },
      });
      expect(screen.getByText("Detected choice prompt")).toBeTruthy();
    });

    it.each([
      ["no final marker", undefined],
      [
        "a completed final marker",
        { status: "completed", source: "tool", summary: "Should I proceed?" },
      ],
    ])("does not detect restored turns with %s", (_label, marker) => {
      const vscodeApi = createVsCodeApi();
      render(<App vscodeApi={vscodeApi} />);
      deliver({ type: "chatWorkspaceUpdate", snapshot: createSnapshot() });
      loadWithFinalMarker(marker);

      expect(
        postedCommands(vscodeApi.postMessage, "agentDetectQuestion"),
      ).toEqual([]);
    });
  });

  describe("detected questions on live turns", () => {
    function runLiveTurn(marker?: Record<string, unknown>) {
      const vscodeApi = createVsCodeApi();
      render(<App vscodeApi={vscodeApi} />);
      deliver({
        type: "stateUpdate",
        state: { sessionId: "session-1", mode: "code", streaming: true },
      });
      deliver({
        type: "agentTextDelta",
        sessionId: "session-1",
        text: "Fix pushed. Have you installed and reloaded?",
      });
      if (marker) {
        deliver({ type: "agentFinalMarker", sessionId: "session-1", marker });
      }
      deliver({ type: "agentDone", sessionId: "session-1" });
      return postedCommands(vscodeApi.postMessage, "agentDetectQuestion");
    }

    it("allows direct yes/no detection when the turn had no set_task_status", () => {
      expect(runLiveTurn()).toEqual([
        expect.objectContaining({
          text: "Fix pushed. Have you installed and reloaded?",
          waitingForUser: true,
        }),
      ]);
    });

    it("keeps direct yes/no detection off for a completed turn", () => {
      expect(
        runLiveTurn({
          status: "completed",
          source: "tool",
          summary: "Fix pushed. Have you installed and reloaded?",
        }),
      ).not.toContainEqual(expect.objectContaining({ waitingForUser: true }));
    });
  });
});
