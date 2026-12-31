import { beforeEach, describe, expect, it, vi } from "vitest";

import { BrowserGatewayService } from "./BrowserGatewayService.js";
import { McpClientHub } from "@agentlink/node-host";
import type { Transport } from "@modelcontextprotocol/client";
import { InMemoryAgentUiEventHub } from "../agent/AgentUiPublisher.js";
import type { SessionApprovalMode } from "../agent/AgentSessionManager.js";
import type { SessionInfo } from "../agent/types.js";
import type { SessionSummary } from "../agent/SessionStore.js";
import { diffSnapshotHub } from "./DiffSnapshotHub.js";
import { normalizeLegacyBrowserGatewaySnapshot } from "./testing/stateEquivalenceOracle.js";

vi.mock("vscode", () => {
  type Listener<T> = (event: T) => void;

  class MockEventEmitter<T> {
    private listeners = new Set<Listener<T>>();

    event = (listener: Listener<T>) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };

    fire(value: T): void {
      for (const listener of this.listeners) {
        listener(value);
      }
    }

    dispose(): void {
      this.listeners.clear();
    }
  }

  return {
    EventEmitter: MockEventEmitter,
    workspace: {
      getConfiguration: () => ({
        get: () => undefined,
      }),
    },
  };
});

function makeSessionManagerStub() {
  return {
    getWorkspaceProjects: vi.fn(() => [
      {
        id: "project-a",
        name: "Project A",
        uri: "file:///workspace/a",
        rootPath: "/workspace/a",
        availability: { status: "available" },
      },
      {
        id: "project-b",
        name: "Project B",
        uri: "file:///workspace/b",
        rootPath: "/workspace/b",
        availability: { status: "available" },
      },
    ]),
    getDefaultProjectScope: vi.fn(() => ({
      projectId: "project-a",
    })),
    listPersistedSessions: vi.fn<() => SessionSummary[]>(() => [
      {
        schemaVersion: 1,
        id: "session-1",
        mode: "code",
        model: "claude-sonnet-4-6",
        title: "Test Session",
        messageCount: 2,
        totalInputTokens: 10,
        totalOutputTokens: 20,
        createdAt: 1,
        lastActiveAt: 2,
        projectScope: {
          schemaVersion: 1,
          kind: "project",
          projectId: "project-a",
          workspaceFolderUri: "file:///workspace/a",
          displayName: "Project A",
          rootPath: "/workspace/a",
        },
      },
    ]),
    getSessionInfos: vi.fn<() => SessionInfo[]>(() => [
      {
        id: "session-1",
        status: "idle",
        mode: "code",
        model: "claude-sonnet-4-6",
        title: "Test Session",
        messageCount: 2,
        totalInputTokens: 10,
        totalOutputTokens: 20,
        background: false,
        createdAt: 1,
        lastActiveAt: 2,
        projectScope: {
          schemaVersion: 1,
          kind: "project",
          projectId: "project-a",
          workspaceFolderUri: "file:///workspace/a",
          displayName: "Project A",
          rootPath: "/workspace/a",
        },
        projectAvailability: "available",
      },
    ]),
    switchTo: vi.fn(),
    hydratePersistedSession: vi.fn(),
    loadPersistedSession: vi.fn(),
    getSession: vi.fn<(sessionId: string) => unknown>(() => undefined),
    getPendingQuestionRecovery: vi.fn<(sessionId: string) => unknown>(
      () => null,
    ),
    getRevertRecoveryState: vi.fn<(sessionId: string) => unknown>(() => null),
    getForegroundSession: vi.fn(() => ({
      id: "session-1",
      title: "Test Session",
      mode: "code",
      model: "claude-sonnet-4-6",
      status: "idle",
      lastInputTokens: 10,
      lastOutputTokens: 20,
      lastCacheReadTokens: 3,
      estimatedTotalUsed: 33,
      projectScope: {
        projectId: "project-a",
        displayName: "Project A",
      },
      projectAvailability: "available",
      getAllMessages: vi.fn(() => [
        { role: "user", content: "hello" },
        { role: "assistant", content: [{ type: "text", text: "world" }] },
      ]),
    })),
    getPersistedSessionMessages: vi.fn(() => [
      { role: "user", content: "hello" },
      { role: "assistant", content: [{ type: "text", text: "world" }] },
    ]),
    getBgSessionInfos: vi.fn(() => []),
    getSessionApprovalMode: vi.fn<
      (
        sessionId: string,
        configured: "safe" | "sensitive",
      ) => SessionApprovalMode
    >((_sessionId, configured) => ({
      commandApprovalPolicy: configured,
      approvalPolicy: "on-request",
      approvalReviewer: "user",
      executionPreset: "native-manual",
    })),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

function projectedForeground(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: "session-1",
    mode: "code",
    model: "claude-sonnet-4-6",
    streaming: false,
    interrupted: false,
    statusOverride: null,
    projectedMessages: [
      {
        id: "chat-1",
        role: "assistant",
        content: "hello",
        timestamp: 1,
        blocks: [{ type: "text", text: "hello" }],
      },
    ],
    lastInputTokens: 10,
    lastOutputTokens: 20,
    lastCacheReadTokens: 3,
    estimatedTotalUsed: 33,
    thinkingEnabled: true,
    reasoningEffort: "high",
    messageQueue: [],
    questionRequest: null,
    detectedQuestion: null,
    todos: [],
    debugInfo: null,
    systemPrompt: null,
    loadedInstructions: null,
    restoringSession: false,
    revertRecoveryNotice: null,
    contextHealth: null,
    ...overrides,
  };
}

const themeSnapshotStub = {
  cssVariables: {
    "--vscode-editor-background": "#1e1e1e",
  },
  colorScheme: "dark" as const,
  themeLabel: "Dark",
  source: "vscode-theme-api" as const,
};

function makeService(
  hub: InMemoryAgentUiEventHub,
  sessionManager = makeSessionManagerStub(),
  getAgentWriteApprovalState: (
    sessionId?: string,
  ) => "prompt" | "session" | "project" | "global" = () => "prompt",
): BrowserGatewayService {
  return new BrowserGatewayService(
    hub,
    sessionManager as never,
    () => themeSnapshotStub,
    getAgentWriteApprovalState,
    () => true,
    () => "high",
    () => null,
    () => [],
  );
}

describe("BrowserGatewayService", () => {
  it.each([false, true])(
    "publishes preparation as streaming even before status/model output (cached projection: %s)",
    (withProjection) => {
      const hub = new InMemoryAgentUiEventHub();
      let starting = true;
      const manager = {
        ...makeSessionManagerStub(),
        isTurnStarting: vi.fn((id: string) => starting && id === "session-1"),
      };
      const service = new BrowserGatewayService(
        hub,
        manager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () =>
          withProjection
            ? (projectedForeground({ streaming: false }) as never)
            : null,
        () => [],
      );
      expect(service.getSerializableSessionState().foreground).toMatchObject({
        status: "idle",
        streaming: true,
      });
      starting = false;
      expect(service.getSerializableSessionState().foreground?.streaming).toBe(
        false,
      );
      service.dispose();
      hub.dispose();
    },
  );

  it("restores one MCP task result on browser reconnect without replaying tools/call", async () => {
    const events = new InMemoryAgentUiEventHub();
    const manager = makeSessionManagerStub();
    const foreground = manager.getForegroundSession();
    manager.getForegroundSession.mockReturnValue(foreground);
    const messages: unknown[] = [
      { role: "user", content: "Read report" },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "call-1", name: "peer__report", input: {} },
        ],
      },
    ];
    foreground.getAllMessages.mockImplementation(
      () => messages as ReturnType<typeof foreground.getAllMessages>,
    );
    let gateway = makeService(events, manager);
    const mcp = new McpClientHub({
      authorizeNativeConnection: () => true,
      notify: async () => undefined,
      baseEnvironment: () => ({}),
      buildPluginEnvironment: (base) => base,
      fetch: globalThis.fetch,
      createNativeFetch: (_config, fetch) => fetch,
      createPluginFetch: (_url, _headers, fetch) => fetch,
      createPluginSseTransport: () => {
        throw new Error("unused");
      },
      createSchemaValidator: async () => {
        throw new Error("unused");
      },
    });
    const methods: string[] = [];
    const task = {
      taskId: "report-1",
      status: "working",
      ttl: 60000,
      pollInterval: 5,
      createdAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString(),
    };
    let finish: (() => void) | undefined;
    const peer: Transport = {
      async start() {},
      async close() {},
      async send(message) {
        if (!("method" in message && "id" in message)) return;
        methods.push(message.method);
        const reply = (result: Record<string, unknown>) =>
          peer.onmessage?.({ jsonrpc: "2.0", id: message.id, result });
        switch (message.method) {
          case "initialize":
            return reply({
              protocolVersion: "2025-11-25",
              serverInfo: { name: "peer", version: "1" },
              capabilities: {
                tools: {},
                tasks: { requests: { tools: { call: {} } } },
              },
            });
          case "tools/list":
            return reply({
              tools: [
                {
                  name: "report",
                  inputSchema: { type: "object" },
                  annotations: { readOnlyHint: true },
                  execution: { taskSupport: "optional" },
                },
              ],
            });
          case "tools/call":
            return reply(message.params?.task ? { task } : { content: [] });
          case "tasks/get":
            return reply({ ...task, status: "completed" });
          case "tasks/result":
            finish = () =>
              reply({ content: [{ type: "text", text: "report-ready" }] });
            return;
          default:
            return reply({ resources: [], prompts: [] });
        }
      },
    };
    vi.spyOn(
      mcp as unknown as { createTransport(): Transport },
      "createTransport",
    ).mockReturnValue(peer);
    try {
      await mcp.connect([
        {
          name: "peer",
          command: "unused",
          protocol: "legacy",
          followReadOnlyTasks: true,
        },
      ]);
      const pending = mcp.callTool("peer__report", {});
      await vi.waitFor(() => expect(methods).toContain("tasks/result"));
      const reconnect = () => {
        gateway.dispose();
        gateway = makeService(events, manager);
        return gateway
          .getSerializableSnapshotState()
          .session.foreground?.projectedMessages.map(({ id, blocks }) => ({
            id,
            blocks,
          }));
      };
      expect(JSON.stringify(reconnect())).not.toContain("report-ready");
      finish!();
      const result = await pending;
      expect(result.isError).not.toBe(true);
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call-1",
            content: result.content,
          },
        ],
      });
      const restored = reconnect();
      expect(JSON.stringify(restored).match(/report-ready/g)).toHaveLength(1);
      expect(reconnect()).toEqual(restored);
      expect(methods.filter((method) => method === "tools/call")).toHaveLength(
        1,
      );
    } finally {
      await mcp.disconnectAll();
      gateway.dispose();
      events.dispose();
    }
  });

  it("serializes project catalog and foreground identity without local roots", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);

    const snapshot = service.getSerializableSnapshotState();

    expect(snapshot.session.projects).toEqual([
      {
        projectId: "project-a",
        displayName: "Project A",
        availability: "available",
      },
      {
        projectId: "project-b",
        displayName: "Project B",
        availability: "available",
      },
    ]);
    expect(snapshot.session.defaultProjectId).toBe("project-a");
    expect(snapshot.session.foreground?.project).toEqual({
      projectId: "project-a",
      displayName: "Project A",
      availability: "available",
    });
    expect(snapshot.session.foreground?.originalPrompt).toBe("hello");
    expect(snapshot.session.sessions[0]?.project).toEqual({
      projectId: "project-a",
      displayName: "Project A",
      availability: "available",
    });
    const serializedSession = JSON.stringify(snapshot.session);
    expect(serializedSession).not.toContain("/workspace/");
    expect(serializedSession).not.toContain("file://");
    expect(serializedSession).not.toContain("workspaceFolderUri");
    expect(serializedSession).not.toContain("rootPath");

    service.dispose();
    hub.dispose();
  });

  it("forwards the projected interrupted-session state to browser snapshots", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = new BrowserGatewayService(
      hub,
      makeSessionManagerStub() as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => projectedForeground({ interrupted: true }) as never,
      () => [],
    );

    expect(service.getSerializableSessionState().foreground).toMatchObject({
      sessionId: "session-1",
      interrupted: true,
      streaming: false,
    });

    service.dispose();
    hub.dispose();
  });

  it("feeds the state-equivalence oracle from the real legacy snapshot projection", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);

    const normalized = normalizeLegacyBrowserGatewaySnapshot(
      service.getSerializableSnapshotState(),
    );

    expect(normalized.catalog).toMatchObject({
      defaultProjectId: "project-a",
      foregroundSessionId: "session-1",
      projects: [
        {
          projectId: "project-a",
          displayName: "Project A",
          availability: "available",
        },
        {
          projectId: "project-b",
          displayName: "Project B",
          availability: "available",
        },
      ],
      sessions: [
        expect.objectContaining({
          sessionId: "session-1",
          projectId: "project-a",
          title: "Test Session",
          mode: "code",
          model: "claude-sonnet-4-6",
        }),
      ],
    });
    expect(normalized.foreground).toMatchObject({
      sessionId: "session-1",
      title: "Test Session",
      status: "idle",
    });
    expect(normalized.theme).toEqual({
      colorScheme: "dark",
      variables: [{ name: "--vscode-editor-background", value: "#1e1e1e" }],
    });

    service.dispose();
    hub.dispose();
  });

  it("projects grouped chat tabs without changing the foreground session", async () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const getForegroundSession = sessionManager.getForegroundSession;
    let workspaceListener: (() => void) | undefined;
    let focusedTabId = "tab-1";
    const service = makeService(hub, sessionManager);
    service.setHasActiveClientsProbe(() => true);
    service.setChatWorkspaceProvider(
      () => ({
        controllerEpoch: "controller-1",
        focusedTabId,
        tabs: [
          {
            tabId: "tab-1",
            displayNumber: 1,
            label: "T1",
            sessionId: "session-1",
            placement: "popped",
            title: "Test Session",
            status: "completed",
            busy: false,
          },
          {
            tabId: "tab-2",
            displayNumber: 2,
            label: "T2",
            sessionId: null,
            placement: "docked",
            status: "idle",
            busy: false,
          },
        ],
      }),
      (listener) => {
        workspaceListener = listener;
        return { dispose: vi.fn() };
      },
    );
    const ownerChanges = vi.fn();
    const ownerSubscription = service
      .getOwnerProjectionSources()
      .onDidChange(ownerChanges);
    const snapshotChanges = vi.fn();
    const snapshotSubscription = service.onDidChange(snapshotChanges);

    expect(service.getSerializableSessionState().chatWorkspace).toEqual({
      controllerEpoch: "controller-1",
      focusedTabId: "tab-1",
      tabs: [
        expect.objectContaining({
          tabId: "tab-1",
          sessionId: "session-1",
          placement: "popped",
          mode: "code",
          model: "claude-sonnet-4-6",
          needsAttention: false,
        }),
        expect.objectContaining({
          tabId: "tab-2",
          sessionId: null,
          placement: "docked",
        }),
      ],
    });
    expect(
      service.getOwnerProjectionSources().capture().catalog.chatWorkspace,
    ).toMatchObject({
      controllerEpoch: "controller-1",
      focusedTabId: "tab-1",
      tabs: [
        { tabId: "tab-1", sessionId: "session-1" },
        { tabId: "tab-2", sessionId: null },
      ],
    });

    focusedTabId = "tab-2";
    workspaceListener?.();

    expect(ownerChanges).toHaveBeenCalledWith("sessions");
    await vi.waitFor(() => expect(snapshotChanges).toHaveBeenCalledTimes(1));
    expect(
      service.getSerializableSessionState().chatWorkspace?.focusedTabId,
    ).toBe("tab-2");
    expect(getForegroundSession).toHaveLastReturnedWith(
      expect.objectContaining({ id: "session-1" }),
    );
    expect(sessionManager.switchTo).not.toHaveBeenCalled();

    snapshotSubscription.dispose();
    ownerSubscription.dispose();
    service.dispose();
    hub.dispose();
  });

  it("derives detached tab lifecycle and pending-input status from live sources", async () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const baseSession = sessionManager.getSessionInfos()[0]!;
    let detachedSession: SessionInfo = {
      ...baseSession,
      id: "session-2",
      title: "Detached Session",
      status: "idle",
      interactiveExecutionPhase: "running",
      messageCount: 2,
    };
    sessionManager.getSessionInfos.mockImplementation(() => [
      baseSession,
      detachedSession,
    ]);
    const service = makeService(hub, sessionManager);
    service.setHasActiveClientsProbe(() => true);
    service.setChatWorkspaceProvider(
      () => ({
        controllerEpoch: "controller-1",
        focusedTabId: "tab-1",
        tabs: [
          {
            tabId: "tab-1",
            displayNumber: 1,
            label: "T1",
            sessionId: "session-1",
            placement: "docked",
            title: "Test Session",
            status: "completed",
            busy: false,
          },
          {
            tabId: "tab-2",
            displayNumber: 2,
            label: "T2",
            sessionId: "session-2",
            placement: "popped",
            title: "Detached Session",
            status: "completed",
            busy: false,
          },
        ],
      }),
      () => ({ dispose: vi.fn() }),
    );
    const ownerChanges = vi.fn();
    const ownerSubscription = service
      .getOwnerProjectionSources()
      .onDidChange(ownerChanges);
    const snapshotChanges = vi.fn();
    const snapshotSubscription = service.onDidChange(snapshotChanges);

    expect(
      service.getSerializableSessionState().chatWorkspace?.tabs[1],
    ).toMatchObject({
      tabId: "tab-2",
      status: "streaming",
      busy: true,
      needsAttention: false,
      interactiveExecutionPhase: "running",
    });

    detachedSession = {
      ...detachedSession,
      interactiveExecutionPhase: undefined,
    };
    hub.publishApproval("session-2", {
      kind: "write",
      id: "approval-2",
      filePath: "src/detached.ts",
      writeOperation: "modify",
    });

    expect(ownerChanges).toHaveBeenCalledWith("sessions");
    await vi.waitFor(() => expect(snapshotChanges).toHaveBeenCalledTimes(1));
    expect(
      snapshotChanges.mock.calls[0]?.[0].snapshot.session.chatWorkspace
        ?.tabs[1],
    ).toMatchObject({
      tabId: "tab-2",
      status: "needs_input",
      busy: true,
      needsAttention: true,
    });

    ownerChanges.mockClear();
    hub.publishApprovalIdle("session-2", "approval-2");

    expect(ownerChanges).toHaveBeenCalledWith("sessions");
    await vi.waitFor(() => expect(snapshotChanges).toHaveBeenCalledTimes(2));
    expect(
      snapshotChanges.mock.calls[1]?.[0].snapshot.session.chatWorkspace
        ?.tabs[1],
    ).toMatchObject({
      tabId: "tab-2",
      status: "completed",
      busy: false,
      needsAttention: false,
    });

    ownerChanges.mockClear();
    hub.publishQuestionRequest(
      "session-2",
      "question-2",
      "Choose for the detached session.",
      [],
    );

    expect(ownerChanges).toHaveBeenCalledWith("sessions");
    await vi.waitFor(() => expect(snapshotChanges).toHaveBeenCalledTimes(3));
    expect(
      snapshotChanges.mock.calls[2]?.[0].snapshot.session.chatWorkspace
        ?.tabs[1],
    ).toMatchObject({
      status: "needs_input",
      busy: true,
      needsAttention: true,
    });

    detachedSession = { ...detachedSession, status: "error" };
    expect(
      service.getSerializableSessionState().chatWorkspace?.tabs[1],
    ).toMatchObject({
      status: "failed",
      busy: false,
      needsAttention: true,
    });

    snapshotSubscription.dispose();
    ownerSubscription.dispose();
    service.dispose();
    hub.dispose();
  });

  it("keeps a pending question in tab detail when the foreground projection has not caught up", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const session = sessionManager.getForegroundSession();
    sessionManager.getSession.mockReturnValue(session);
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => projectedForeground({ questionRequest: null }) as never,
      () => [],
    );
    service.setChatWorkspaceProvider(
      () => ({
        controllerEpoch: "controller-1",
        focusedTabId: "tab-1",
        tabs: [
          {
            tabId: "tab-1",
            displayNumber: 1,
            label: "T1",
            sessionId: "session-1",
            placement: "docked",
            status: "needs_input",
            busy: true,
          },
        ],
      }),
      () => ({ dispose: vi.fn() }),
    );
    hub.publishQuestionRequest("session-1", "question-1", "Need input.", [
      { id: "continue", type: "yes_no", question: "Continue?" },
    ]);

    const detail = service.getSerializableSessionDetail({
      controllerEpoch: "controller-1",
      tabId: "tab-1",
      sessionId: "session-1",
    });
    expect(detail?.session.questionRequest).toMatchObject({ id: "question-1" });
    expect(detail?.ui.question).toMatchObject({ id: "question-1" });

    service.dispose();
    hub.dispose();
  });

  it("keeps large images out of wire snapshots and never reloads attachments for them", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const data = "A".repeat(500_000);
    const message = {
      id: "t0",
      role: "user" as const,
      content: "look",
      timestamp: 0,
      blocks: [],
      displayMedia: {
        images: [
          {
            name: "a.png",
            mimeType: "image/png",
            src: `data:image/png;base64,${data}`,
          },
        ],
        documents: [],
      },
    };
    sessionManager.getSession.mockReturnValue(
      sessionManager.getForegroundSession(),
    );
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => projectedForeground({ projectedMessages: [message] }) as never,
      () => [],
    );

    const publication = service.createSnapshotPublication();
    expect(publication.serialized.length).toBeLessThan(100_000);
    service.getInstanceStatusSummary();
    expect(sessionManager.getPersistedSessionMessages).not.toHaveBeenCalled();

    const reference =
      publication.snapshot.session.foreground!.projectedMessages[0]!
        .displayMedia!.images[0]!.remoteDetail!;
    const content = service.getTranscriptDetailContent({
      kind: "transcript.block-detail",
      sessionId: "session-1",
      messageId: reference.messageId,
      blockId: "display-media",
      contentRevision: reference.contentRevision,
      resource: { kind: "display-image", index: reference.index },
    });
    expect(JSON.parse(new TextDecoder().decode(content))).toMatchObject({
      state: "media",
      data,
    });

    service.dispose();
    hub.dispose();
  });

  it("reads detached tab detail without switching, hydrating, or leaking interactions", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const detachedMessages = [
      { role: "user" as const, content: "detached prompt" },
      {
        role: "assistant" as const,
        content: [
          {
            type: "tool_use" as const,
            id: "todo-call",
            name: "todo_write",
            input: {
              todos: [
                {
                  id: "detached-todo",
                  content: "Inspect detached session",
                  activeForm: "Inspecting detached session",
                  status: "in_progress",
                },
              ],
            },
          },
          { type: "text" as const, text: "detached reply" },
        ],
      },
    ];
    const detachedSession = {
      id: "session-2",
      title: "Detached Session",
      mode: "debug",
      model: "gpt-5.6",
      status: "idle" as const,
      reasoningEffort: "none" as const,
      lastInputTokens: 41,
      lastOutputTokens: 17,
      lastCacheReadTokens: 9,
      estimatedTotalUsed: 67,
      runState: undefined,
      projectScope: {
        projectId: "project-b",
        displayName: "Project B",
      },
      projectAvailability: "available" as const,
      getAllMessages: vi.fn(() => detachedMessages),
    };
    sessionManager.getSession.mockImplementation((sessionId) =>
      sessionId === detachedSession.id ? detachedSession : undefined,
    );
    sessionManager.getSessionInfos.mockReturnValue([
      ...sessionManager.getSessionInfos(),
      {
        id: "session-2",
        status: "idle",
        interactiveExecutionPhase: "awaiting_input",
        mode: "debug",
        model: "gpt-5.6",
        title: "Detached Session",
        messageCount: 2,
        totalInputTokens: 41,
        totalOutputTokens: 17,
        background: false,
        createdAt: 3,
        lastActiveAt: 4,
        projectScope: {
          schemaVersion: 1,
          kind: "project",
          projectId: "project-b",
          workspaceFolderUri: "file:///workspace/b",
          displayName: "Project B",
          rootPath: "/workspace/b",
        },
        projectAvailability: "available",
      },
    ]);
    sessionManager.getRevertRecoveryState.mockImplementation((sessionId) =>
      sessionId === "session-2"
        ? {
            projectId: "project-b",
            checkpointId: "checkpoint-2",
            sessionRevision: "revision-2",
            startedAt: 5,
            reason: "workspace_reverted_session_save_failed",
          }
        : null,
    );
    const getAgentWriteApprovalState = vi.fn((sessionId?: string) =>
      sessionId === "session-2" ? ("session" as const) : ("global" as const),
    );
    const service = makeService(
      hub,
      sessionManager,
      getAgentWriteApprovalState,
    );
    const getConfiguredCommandApprovalPolicy = vi.fn(
      (projectScope?: { projectId?: string }) =>
        projectScope?.projectId === "project-b"
          ? ("sensitive" as const)
          : ("safe" as const),
    );
    service.setCommandApprovalPolicyGetters(
      getConfiguredCommandApprovalPolicy as never,
    );
    service.setChatWorkspaceProvider(
      () => ({
        controllerEpoch: "controller-1",
        focusedTabId: "tab-1",
        tabs: [
          {
            tabId: "tab-1",
            displayNumber: 1,
            label: "T1",
            sessionId: "session-1",
            placement: "docked",
            status: "completed",
            busy: false,
          },
          {
            tabId: "tab-2",
            displayNumber: 2,
            label: "T2",
            sessionId: "session-2",
            placement: "popped",
            status: "needs_input",
            busy: false,
          },
        ],
      }),
      () => ({ dispose: vi.fn() }),
    );
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-1",
      filePath: "src/one.ts",
      writeOperation: "modify",
    });
    hub.publishQuestionRequest(
      "session-2",
      "question-2",
      "Choose for session two.",
      [],
    );
    const getDetachedState = vi.fn((sessionId: string) => ({
      messageQueue:
        sessionId === "session-2"
          ? [
              {
                id: "queued-2",
                text: "queued for tab two",
                source: "browser" as const,
              },
            ]
          : [],
    }));
    service.setDetachedSessionStateProvider(getDetachedState);

    const detail = service.getSerializableSessionDetail({
      controllerEpoch: "controller-1",
      tabId: "tab-2",
      sessionId: "session-2",
    });

    expect(detail).toMatchObject({
      selection: {
        controllerEpoch: "controller-1",
        tabId: "tab-2",
        sessionId: "session-2",
      },
      session: {
        sessionId: "session-2",
        title: "Detached Session",
        originalPrompt: "detached prompt",
        mode: "debug",
        model: "gpt-5.6",
        interactiveExecutionPhase: "awaiting_input",
        thinkingEnabled: false,
        reasoningEffort: "none",
        agentWriteApproval: "session",
        commandApprovalPolicy: "sensitive",
        configuredCommandApprovalPolicy: "sensitive",
        lastInputTokens: 41,
        lastOutputTokens: 17,
        lastCacheReadTokens: 9,
        estimatedTotalUsed: 67,
        messageQueue: [
          { id: "queued-2", text: "queued for tab two", source: "browser" },
        ],
        todos: [
          expect.objectContaining({
            id: "detached-todo",
            status: "in_progress",
          }),
        ],
      },
      ui: {
        approval: null,
        question: expect.objectContaining({ id: "question-2" }),
      },
      revertRecoveryState: {
        projectId: "project-b",
        checkpointId: "checkpoint-2",
      },
    });
    expect(detail?.session.projectedMessages).toEqual([
      expect.objectContaining({ role: "user", content: "detached prompt" }),
      expect.objectContaining({ role: "assistant" }),
    ]);
    expect(sessionManager.getForegroundSession()).toEqual(
      expect.objectContaining({ id: "session-1" }),
    );
    expect(getAgentWriteApprovalState).toHaveBeenCalledWith("session-2");
    expect(getConfiguredCommandApprovalPolicy).toHaveBeenCalledWith(
      detachedSession.projectScope,
    );
    expect(sessionManager.getSessionApprovalMode).toHaveBeenCalledWith(
      "session-2",
      "sensitive",
    );
    expect(sessionManager.switchTo).not.toHaveBeenCalled();
    expect(sessionManager.hydratePersistedSession).not.toHaveBeenCalled();
    expect(sessionManager.loadPersistedSession).not.toHaveBeenCalled();

    expect(
      service.getSerializableSessionDetail({
        controllerEpoch: "stale-controller",
        tabId: "tab-2",
        sessionId: "session-2",
      }),
    ).toBeNull();
    expect(
      service.getSerializableSessionDetail({
        controllerEpoch: "controller-1",
        tabId: "tab-1",
        sessionId: "session-2",
      }),
    ).toBeNull();

    service.dispose();
    hub.dispose();
  });

  it("captures owner projection sources from the same legacy state boundary", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    sessionManager.getSessionInfos.mockReturnValue([
      {
        ...sessionManager.getSessionInfos()[0]!,
        interactiveExecutionPhase: "queued_for_provider",
      },
    ]);
    const contextHealth = {
      memory: {
        status: "ready" as const,
        retrieval: "hybrid" as const,
        activeRecordCount: 7,
      },
      retrieval: {
        status: "degraded" as const,
        lexical: "ready" as const,
        vector: "unavailable" as const,
        structural: "ready" as const,
        sourceCount: 12,
        chunkCount: 48,
        staleSourceCount: 2,
        reason: "Vector retrieval is unavailable.",
      },
      index: {
        status: "working" as const,
        state: "indexing" as const,
        current: 3,
        total: 10,
      },
    };
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => projectedForeground({ contextHealth }) as never,
      () => [],
    );
    const readSet = service.getOwnerProjectionSources().capture();

    expect(readSet.catalog).toMatchObject({
      defaultProjectId: "project-a",
      foregroundSessionId: "session-1",
      sessions: [
        expect.objectContaining({
          sessionId: "session-1",
          projectId: "project-a",
          updatedAt: 2,
        }),
      ],
    });
    expect(readSet.foreground).toMatchObject({
      sessionId: "session-1",
      title: "Test Session",
      originalPrompt: "hello",
      status: "idle",
      interactiveExecutionPhase: "queued_for_provider",
      contextHealth,
      messages: [
        expect.objectContaining({ role: "assistant", content: "hello" }),
      ],
      earlierCursor: null,
      hasEarlier: false,
    });
    const firstMessageId = readSet.foreground?.messages[0]?.id;
    expect(firstMessageId).toBeTruthy();
    expect(readSet.foreground?.cursorBeforeMessage(firstMessageId!)).toBe(
      "session-1:0",
    );
    expect(readSet.theme).toEqual(themeSnapshotStub);
    expect(readSet.policies).toEqual({
      agentWriteApproval: "prompt",
      commandApprovalPolicy: "safe",
      approvalPolicy: "on-request",
      approvalReviewer: "user",
      executionPreset: "native-manual",
      configuredCommandApprovalPolicy: "safe",
    });

    service.dispose();
    hub.dispose();
  });

  it("mirrors background approvals globally without allowing cross-session clears", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const initialForeground = sessionManager.getForegroundSession();
    let foregroundSessionId = "session-1";
    sessionManager.getForegroundSession.mockImplementation(() => ({
      ...initialForeground,
      id: foregroundSessionId,
      title: foregroundSessionId,
    }));
    const service = makeService(hub, sessionManager);
    let sessionListener: (() => void) | undefined;
    service.subscribeToSessionChanges((listener) => {
      sessionListener = listener;
      return { dispose: vi.fn() } as never;
    });

    hub.publishApproval("session-3", {
      kind: "write",
      id: "foreground-approval",
      filePath: "src/foreground.ts",
      writeOperation: "modify",
    });
    hub.publishApproval("session-2", {
      kind: "write",
      id: "global-approval",
      filePath: "src/global.ts",
      writeOperation: "modify",
      backgroundTask: "Detached review",
    });

    expect(service.getSerializableState().approval?.id).toBe("global-approval");
    expect(
      service.getOwnerProjectionSources().capture().interaction?.requestId,
    ).toBe("global-approval");

    foregroundSessionId = "session-3";
    sessionListener?.();
    expect(service.getSerializableState().approval?.id).toBe("global-approval");

    hub.publishApprovalIdle("session-1", "global-approval");
    expect(service.getSerializableState().approval?.id).toBe("global-approval");

    hub.publishApprovalIdle("session-2", "global-approval");
    expect(service.getSerializableState().approval?.id).toBe(
      "foreground-approval",
    );

    service.dispose();
    hub.dispose();
  });

  it("notifies owner projection demand while legacy publication is client-gated", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);
    service.setHasActiveClientsProbe(() => false);
    const legacyChanges = vi.fn();
    const ownerChanges = vi.fn();
    const legacySubscription = service.onDidChange(legacyChanges);
    const ownerSubscription = service
      .getOwnerProjectionSources()
      .onDidChange(ownerChanges);

    hub.publishApproval("session-1", {
      kind: "write",
      id: "owner-only-approval",
      filePath: "src/owner.ts",
      writeOperation: "modify",
    });

    expect(legacyChanges).not.toHaveBeenCalled();
    expect(ownerChanges.mock.calls).toEqual([["ui"], ["sessions"]]);
    service.notifyOwnerProjectionSource("policies");
    service.notifyOwnerProjectionSource("theme");
    expect(ownerChanges).toHaveBeenNthCalledWith(3, "policies");
    expect(ownerChanges).toHaveBeenNthCalledWith(4, "theme");
    expect(legacyChanges).not.toHaveBeenCalled();
    expect(service.getOwnerProjectionSources().capture().interaction).toEqual({
      requestId: "owner-only-approval",
      kind: "approval",
      payload: {
        approval: {
          id: "owner-only-approval",
          kind: "write",
          filePath: "src/owner.ts",
          writeOperation: "modify",
        },
        question: null,
        questionProgress: null,
        formElicitation: null,
        urlElicitation: null,
      },
    });

    ownerSubscription.dispose();
    legacySubscription.dispose();
    service.dispose();
    hub.dispose();
  });

  it("does not advertise a missing approval card from runtime status alone", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const foreground = sessionManager.getForegroundSession();
    if (!foreground) throw new Error("missing foreground session");
    foreground.status = "awaiting_approval";
    sessionManager.getForegroundSession.mockReturnValue(foreground);
    const service = makeService(hub, sessionManager);

    expect(service.getSerializableState().approval).toBeNull();
    expect(service.getInstanceStatusSummary()).toEqual({
      kind: "working",
      label: "Waiting",
      detail: "Awaiting interaction details",
      sessionTitle: "Test Session",
    });

    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-1",
      filePath: "src/file.ts",
      writeOperation: "modify",
    });
    expect(service.getInstanceStatusSummary()).toMatchObject({
      kind: "awaiting_approval",
      label: "Approval",
    });

    service.dispose();
    hub.dispose();
  });

  it("projects form elicitation request and clear events into browser state", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);
    const request = {
      id: "form-1",
      serverName: "linear",
      message: "Choose a project",
      fields: [
        {
          name: "project",
          title: "Project",
          required: true,
          kind: "single-select" as const,
          options: [{ value: "agentlink", title: "AgentLink" }],
        },
      ],
    };

    hub.publishFormElicitationRequest("session-1", request);

    expect(service.getSerializableState().formElicitation).toEqual(request);
    expect(service.getInstanceStatusSummary()).toMatchObject({
      kind: "awaiting_approval",
      label: "MCP Form",
    });

    hub.publishFormElicitationCleared("session-1", "another-form");
    expect(service.getSerializableState().formElicitation?.id).toBe("form-1");

    hub.publishFormElicitationCleared("session-1", "form-1");
    expect(service.getSerializableState().formElicitation).toBeNull();

    service.dispose();
    hub.dispose();
  });

  it("publishes monotonic snapshots with their prebuilt wire payload", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);
    const publications = vi.fn();
    const subscription = service.onDidChange(publications);

    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-1",
      filePath: "src/file.ts",
      writeOperation: "modify",
    });
    hub.publishApprovalIdle("session-1", "approval-1");

    expect(publications).toHaveBeenCalledTimes(2);
    const [first, second] = publications.mock.calls.map(
      ([publication]) =>
        publication as Parameters<Parameters<typeof service.onDidChange>[0]>[0],
    );
    expect([first.revision, second.revision]).toEqual([1, 2]);
    expect(first.serialized).toBe(JSON.stringify(first.snapshot));
    expect(first.bytes).toBe(Buffer.byteLength(first.serialized, "utf8"));
    expect(second.serialized).toBe(JSON.stringify(second.snapshot));
    expect(second.bytes).toBe(Buffer.byteLength(second.serialized, "utf8"));

    subscription.dispose();
    service.dispose();
    hub.dispose();
  });

  it("serializes managed-network approval evidence for the browser surface", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);
    hub.publishApproval("session-1", {
      kind: "network",
      id: "network-approval-1",
      managedNetwork: {
        requestId: "network-1",
        sessionId: "session-1",
        auditId: "audit-1",
        terminalId: "sandbox-1",
        commandId: "command-1",
        generation: 1,
        command: "npm view vite version",
        cwd: "/workspace",
        host: "registry.npmjs.org",
        protocol: "https",
        port: 443,
        address: "104.16.24.34",
        family: 4,
        dnsAnswers: [{ address: "104.16.24.34", family: 4 }],
        destinationClass: "public",
      },
    });

    const publication = service.createSnapshotPublication();
    expect(JSON.parse(publication.serialized).ui.approval).toMatchObject({
      kind: "network",
      id: "network-approval-1",
      managedNetwork: {
        host: "registry.npmjs.org",
        protocol: "https",
        port: 443,
        address: "104.16.24.34",
        dnsAnswers: [{ address: "104.16.24.34", family: 4 }],
      },
    });

    service.dispose();
    hub.dispose();
  });

  it("creates revisioned initial publications through the shared producer sequence", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => null,
      () => [],
    );

    const initial = service.createSnapshotPublication();
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-after-initial",
      filePath: "src/file.ts",
      writeOperation: "modify",
    });
    const next = service.createSnapshotPublication();

    expect([initial.revision, next.revision]).toEqual([1, 3]);
    expect(initial.serialized).toBe(JSON.stringify(initial.snapshot));
    expect(initial.bytes).toBe(Buffer.byteLength(initial.serialized, "utf8"));
    expect(next.serialized).toBe(JSON.stringify(next.snapshot));
    expect(next.bytes).toBe(Buffer.byteLength(next.serialized, "utf8"));

    service.dispose();
    hub.dispose();
  });

  it("tracks approval and question state from hub events", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    let projectedQuestionRequest: {
      id: string;
      context: string;
      questions: Array<{ id: string; type: "yes_no"; question: string }>;
    } | null = null;
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => ({
        sessionId: "session-1",
        mode: "code",
        model: "claude-sonnet-4-6",
        streaming: false,
        statusOverride: null,
        projectedMessages: [
          {
            id: "chat-1",
            role: "assistant",
            content: "",
            timestamp: 1,
            blocks: [{ type: "text", text: "world" }],
          },
        ],
        lastInputTokens: 10,
        lastOutputTokens: 20,
        lastCacheReadTokens: 3,
        estimatedTotalUsed: 33,
        thinkingEnabled: true,
        reasoningEffort: "high",
        serviceTier: "fast",
        messageQueue: [],
        questionRequest: projectedQuestionRequest,
        detectedQuestion: null,
        todos: [],
        debugInfo: null,
        systemPrompt: null,
        loadedInstructions: null,
        restoringSession: false,
        revertRecoveryNotice: {
          projectId: "project-test",
          checkpointId: "checkpoint-1",
          sessionRevision: "revision-2",
          workspaceRevision: "abcdef1234567890",
          startedAt: 123,
          title: "Checkpoint revert needs transcript recovery",
          message: "Recovery metadata is recorded.",
        },
        contextBudget: {
          contextWindow: 200000,
          maxInputTokens: 191808,
          usedInputTokens: 10,
          outputReservation: 8192,
          safetyBufferTokens: 4096,
          softThresholdBudget: 150000,
          hardBudget: 180000,
        },
        contextHealth: null,
        condenseThreshold: 0.8,
      }),
      () => [],
    );
    const onDidChange = vi.fn();
    const subscription = service.onDidChange(onDidChange);

    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-1",
      filePath: "src/file.ts",
      writeOperation: "modify",
    });

    expect(service.getUiState()).toMatchObject({
      approval: {
        kind: "write",
        id: "approval-1",
        filePath: "src/file.ts",
        writeOperation: "modify",
      },
      question: undefined,
    });
    expect(service.getSerializableSessionState()).toMatchObject({
      sessions: [
        expect.objectContaining({
          id: "session-1",
          title: "Test Session",
        }),
      ],
      repository: null,
      foreground: {
        sessionId: "session-1",
        title: "Test Session",
        mode: "code",
        model: "claude-sonnet-4-6",
        status: "idle",
        streaming: false,
        projectedMessages: [
          {
            id: "chat-1",
            role: "assistant",
            content: "",
            timestamp: 1,
            blocks: [{ type: "text", text: "world" }],
          },
        ],
        statusOverride: null,
        thinkingEnabled: true,
        reasoningEffort: "high",
        serviceTier: "fast",
        lastInputTokens: 10,
        lastOutputTokens: 20,
        lastCacheReadTokens: 3,
        estimatedTotalUsed: 33,
        messageQueue: [],
        questionRequest: null,
        detectedQuestion: null,
        todos: [],
        debugInfo: null,
        systemPrompt: null,
        loadedInstructions: null,
        restoringSession: false,
        revertRecoveryNotice: {
          projectId: "project-test",
          checkpointId: "checkpoint-1",
          sessionRevision: "revision-2",
          workspaceRevision: "abcdef1234567890",
          startedAt: 123,
          title: "Checkpoint revert needs transcript recovery",
          message: "Recovery metadata is recorded.",
        },
        contextBudget: {
          contextWindow: 200000,
          maxInputTokens: 191808,
          usedInputTokens: 10,
          outputReservation: 8192,
          safetyBufferTokens: 4096,
          softThresholdBudget: 150000,
          hardBudget: 180000,
        },
        condenseThreshold: 0.8,
        agentWriteApproval: "prompt",
        commandApprovalPolicy: "safe",
        approvalPolicy: "on-request",
        approvalReviewer: "user",
        executionPreset: "native-manual",
        configuredCommandApprovalPolicy: "safe",
      },
    });
    diffSnapshotHub.upsert({
      requestId: "approval-1",
      filePath: "src/file.ts",
      operation: "modify",
      originalContent: "before",
      proposedContent: "after",
      outsideWorkspace: false,
      createdAt: 1,
    });
    expect(service.getSerializableSnapshotState().diffs).toEqual([
      {
        requestId: "approval-1",
        filePath: "src/file.ts",
        operation: "modify",
        originalPreview: "before",
        proposedPreview: "after",
        outsideWorkspace: false,
        createdAt: 1,
      },
    ]);
    expect(onDidChange).toHaveBeenCalled();

    projectedQuestionRequest = {
      id: "question-1",
      context: "Need confirmation.",
      questions: [
        {
          id: "q1",
          type: "yes_no",
          question: "Continue?",
        },
      ],
    };
    hub.publishQuestionRequest(
      "session-1",
      projectedQuestionRequest.id,
      projectedQuestionRequest.context,
      projectedQuestionRequest.questions,
    );

    expect(service.getUiState()).toMatchObject({
      approval: {
        kind: "write",
        id: "approval-1",
      },
      question: {
        id: "question-1",
        context: "Need confirmation.",
        questions: [
          {
            id: "q1",
            type: "yes_no",
            question: "Continue?",
          },
        ],
      },
    });

    hub.publishApprovalIdle("session-1", "approval-1");

    expect(service.getUiState()).toMatchObject({
      approval: undefined,
      question: {
        id: "question-1",
        context: "Need confirmation.",
        questions: [
          {
            id: "q1",
            type: "yes_no",
            question: "Continue?",
          },
        ],
      },
    });

    service.dispose();
    projectedQuestionRequest = null;
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-after-dispose",
      filePath: "src/ignored.ts",
      writeOperation: "modify",
    });
    expect(service.getUiState()).toEqual({
      approval: undefined,
      question: undefined,
      recentEvents: [],
    });
    subscription.dispose();
    diffSnapshotHub.remove("approval-1");
    hub.dispose();
  });

  it("seeds initial state from the hub snapshot, caps recent event history, and clears state on dispose", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-seeded",
      filePath: "src/seeded.ts",
      writeOperation: "create",
    });

    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => ({
        sessionId: "session-1",
        mode: "code",
        model: "claude-sonnet-4-6",
        streaming: false,
        statusOverride: null,
        projectedMessages: [],
        lastInputTokens: 10,
        lastOutputTokens: 20,
        lastCacheReadTokens: 3,
        estimatedTotalUsed: 33,
        thinkingEnabled: true,
        reasoningEffort: "high",
        serviceTier: "standard",
        messageQueue: [],
        questionRequest: null,
        detectedQuestion: null,
        todos: [],
        debugInfo: null,
        systemPrompt: null,
        loadedInstructions: null,
        restoringSession: false,
        revertRecoveryNotice: null,
        contextHealth: null,
        contextBudget: {
          contextWindow: 200000,
          maxInputTokens: 191808,
          usedInputTokens: 10,
          outputReservation: 8192,
          safetyBufferTokens: 4096,
          softThresholdBudget: 150000,
          hardBudget: 180000,
        },
        condenseThreshold: 0.8,
      }),
      () => [],
      2,
    );

    expect(service.getUiState()).toMatchObject({
      approval: {
        id: "approval-seeded",
        filePath: "src/seeded.ts",
        writeOperation: "create",
      },
    });

    hub.publishQuestionRequest("session-1", "question-2", "Need input.", []);
    hub.publishApprovalIdle("session-1", "approval-seeded");

    expect(service.getUiState().recentEvents).toEqual([
      {
        type: "agentQuestionRequest",
        id: "question-2",
        context: "Need input.",
        questions: [],
      },
      { type: "idle", id: "approval-seeded" },
    ]);

    service.dispose();
    expect(service.getUiState()).toEqual({
      approval: undefined,
      question: undefined,
      recentEvents: [],
    });
    hub.dispose();
  });

  it("does not expose stale foreground questions from the hub snapshot", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    hub.publishQuestionRequest("session-1", "stale-question", "Old question.", [
      {
        id: "continue",
        type: "yes_no",
        question: "Continue?",
      },
    ]);

    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => ({
        sessionId: "session-1",
        mode: "code",
        model: "claude-sonnet-4-6",
        streaming: false,
        statusOverride: null,
        projectedMessages: [],
        lastInputTokens: 10,
        lastOutputTokens: 20,
        lastCacheReadTokens: 3,
        estimatedTotalUsed: 33,
        thinkingEnabled: true,
        reasoningEffort: "high",
        serviceTier: "standard",
        messageQueue: [],
        questionRequest: null,
        detectedQuestion: null,
        todos: [],
        debugInfo: null,
        systemPrompt: null,
        loadedInstructions: null,
        restoringSession: false,
        revertRecoveryNotice: null,
        contextHealth: null,
      }),
      () => [],
    );

    expect(service.getUiState().question).toBeUndefined();
    expect(service.getSerializableState().question).toBeNull();

    service.dispose();
    hub.dispose();
  });

  it("does not expose a question when the projected state belongs to another foreground session", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => ({
        sessionId: "session-2",
        mode: "code",
        model: "claude-sonnet-4-6",
        streaming: false,
        statusOverride: null,
        projectedMessages: [],
        lastInputTokens: 10,
        lastOutputTokens: 20,
        lastCacheReadTokens: 3,
        estimatedTotalUsed: 33,
        thinkingEnabled: true,
        reasoningEffort: "high",
        serviceTier: "standard",
        messageQueue: [],
        questionRequest: {
          id: "wrong-session-question",
          context: "Question for another session.",
          questions: [
            {
              id: "continue",
              type: "yes_no",
              question: "Continue?",
            },
          ],
        },
        detectedQuestion: null,
        todos: [],
        debugInfo: null,
        systemPrompt: null,
        loadedInstructions: null,
        restoringSession: false,
        revertRecoveryNotice: null,
        contextHealth: null,
      }),
      () => [],
    );

    hub.publishQuestionRequest(
      "session-1",
      "wrong-session-question",
      "Question for another session.",
      [
        {
          id: "continue",
          type: "yes_no",
          question: "Continue?",
        },
      ],
    );

    expect(service.getUiState().question).toBeUndefined();
    expect(service.getSerializableState().question).toBeNull();

    service.dispose();
    hub.dispose();
  });

  it("keeps background-agent questions visible without a foreground projection", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => ({
        sessionId: "session-1",
        mode: "code",
        model: "claude-sonnet-4-6",
        streaming: false,
        statusOverride: null,
        projectedMessages: [],
        lastInputTokens: 10,
        lastOutputTokens: 20,
        lastCacheReadTokens: 3,
        estimatedTotalUsed: 33,
        thinkingEnabled: true,
        reasoningEffort: "high",
        serviceTier: "standard",
        messageQueue: [],
        questionRequest: null,
        detectedQuestion: null,
        todos: [],
        debugInfo: null,
        systemPrompt: null,
        loadedInstructions: null,
        restoringSession: false,
        revertRecoveryNotice: null,
        contextHealth: null,
      }),
      () => [],
    );

    hub.publishQuestionRequest(
      "session-1",
      "background-question",
      "Background task needs input.",
      [],
      "Review implementation",
    );
    hub.publishQuestionProgress("session-1", {
      id: "background-question",
      step: 1,
      answers: { continue: true },
      notes: {},
      origin: "browser",
    });

    expect(service.getSerializableState()).toMatchObject({
      question: {
        id: "background-question",
        context: "Background task needs input.",
        questions: [],
        backgroundTask: "Review implementation",
      },
      questionProgress: {
        id: "background-question",
        step: 1,
        answers: { continue: true },
      },
    });

    service.dispose();
    hub.dispose();
  });

  it("publishes surface and approval-policy changes through explicit invalidation", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let theme = themeSnapshotStub;
      let configuredPolicy: "safe" | "sensitive" = "safe";
      sessionManager.getSessionApprovalMode.mockReturnValue({
        commandApprovalPolicy: "approve-for-me",
        approvalPolicy: "on-request",
        approvalReviewer: "auto-review",
        executionPreset: "workspace-write",
      });
      let surfaceListener:
        | ((kind: "background" | "mcp" | "theme") => void)
        | undefined;
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => theme,
        () => "project",
        () => true,
        () => "high",
        () =>
          projectedForeground({
            commandApprovalPolicy: "approve-for-me",
            approvalPolicy: "on-request",
            approvalReviewer: "auto-review",
            executionPreset: "workspace-write",
            configuredCommandApprovalPolicy: "safe",
          }) as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setCommandApprovalPolicyGetters(() => configuredPolicy);
      service.setHasActiveClientsProbe(() => true);
      service.subscribeToSurfaceChanges((listener) => {
        surfaceListener = listener;
        return { dispose: vi.fn() } as never;
      });
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      configuredPolicy = "sensitive";
      surfaceListener?.("mcp");
      vi.advanceTimersByTime(150);

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(
        onDidChange.mock.calls[0][0].snapshot.session.foreground,
      ).toMatchObject({
        agentWriteApproval: "project",
        commandApprovalPolicy: "approve-for-me",
        approvalPolicy: "on-request",
        approvalReviewer: "auto-review",
        executionPreset: "workspace-write",
        configuredCommandApprovalPolicy: "sensitive",
      });

      sessionManager.getBgSessionInfos.mockReturnValue([
        {
          id: "bg-web",
          task: "Search the web",
          status: "streaming",
          displayStatus: "Searching the web",
          lastProgressAt: 2,
        },
      ] as never);
      surfaceListener?.("background");
      vi.advanceTimersByTime(150);
      expect(onDidChange).toHaveBeenCalledTimes(2);
      expect(onDidChange.mock.calls[1][0].snapshot.background).toEqual([
        expect.objectContaining({
          id: "bg-web",
          displayStatus: "Searching the web",
          lastProgressAt: 2,
        }),
      ]);

      theme = {
        ...themeSnapshotStub,
        themeLabel: "Updated Dark",
      };
      surfaceListener?.("theme");
      vi.advanceTimersByTime(150);
      expect(onDidChange).toHaveBeenCalledTimes(3);
      expect(onDidChange.mock.calls[2][0].snapshot.theme.themeLabel).toBe(
        "Updated Dark",
      );

      surfaceListener?.("mcp");
      vi.advanceTimersByTime(150);
      expect(onDidChange).toHaveBeenCalledTimes(3);

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes theme changes without clients while skipping ordinary surface changes", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      let theme: {
        cssVariables: Record<string, string>;
        colorScheme: "light" | "dark";
        themeLabel: string;
        source: "vscode-theme-api";
      } = themeSnapshotStub;
      let surfaceListener:
        | ((kind: "background" | "mcp" | "theme") => void)
        | undefined;
      const service = new BrowserGatewayService(
        hub,
        makeSessionManagerStub() as never,
        () => theme,
        () => "prompt",
        () => true,
        () => "high",
        () => projectedForeground() as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => false);
      service.subscribeToSurfaceChanges((listener) => {
        surfaceListener = listener;
        return { dispose: vi.fn() } as never;
      });
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      surfaceListener?.("mcp");
      vi.advanceTimersByTime(150);
      expect(onDidChange).not.toHaveBeenCalled();

      let hasClients = true;
      service.setHasActiveClientsProbe(() => hasClients);
      service.invalidateBrowserSnapshot();
      theme = { ...themeSnapshotStub, colorScheme: "light" };
      surfaceListener?.("theme");
      hasClients = false;
      vi.advanceTimersByTime(150);
      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(onDidChange.mock.calls[0][0].snapshot.theme.colorScheme).toBe(
        "light",
      );

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes fallback foreground and persisted-session changes through explicit invalidation", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let sessionListener: (() => void) | undefined;
      const sessionSubscriptionDispose = vi.fn();
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => null,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => true);
      service.subscribeToSessionChanges((listener) => {
        sessionListener = listener;
        return { dispose: sessionSubscriptionDispose } as never;
      });
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      sessionManager.listPersistedSessions.mockReturnValue([
        {
          schemaVersion: 1,
          id: "session-1",
          mode: "code",
          model: "claude-sonnet-4-6",
          title: "Renamed Session",
          messageCount: 2,
          totalInputTokens: 10,
          totalOutputTokens: 20,
          createdAt: 1,
          lastActiveAt: 3,
        },
      ]);
      sessionManager.getForegroundSession.mockReturnValue({
        ...sessionManager.getForegroundSession(),
        title: "Renamed Session",
        status: "tool_executing",
      });
      sessionListener?.();
      vi.advanceTimersByTime(150);

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(onDidChange.mock.calls[0][0].snapshot.session).toMatchObject({
        sessions: [expect.objectContaining({ title: "Renamed Session" })],
        foreground: {
          title: "Renamed Session",
          status: "tool_executing",
          streaming: true,
        },
      });

      sessionManager.getForegroundSession.mockImplementation(
        () => undefined as never,
      );
      sessionListener?.();
      vi.advanceTimersByTime(150);

      expect(onDidChange).toHaveBeenCalledTimes(2);
      expect(
        onDidChange.mock.calls[1][0].snapshot.session.foreground,
      ).toBeNull();

      subscription.dispose();
      service.dispose();
      expect(sessionSubscriptionDispose).toHaveBeenCalledTimes(1);
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-seeds pending UI state for the selected session without cross-session clears", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-1",
      filePath: "src/one.ts",
      writeOperation: "modify",
    });
    hub.publishApproval("session-2", {
      kind: "write",
      id: "approval-2",
      filePath: "src/two.ts",
      writeOperation: "modify",
    });

    let foregroundSessionId = "session-1";
    sessionManager.getForegroundSession.mockImplementation(() => ({
      id: foregroundSessionId,
      title: foregroundSessionId,
      mode: "code",
      model: "claude-sonnet-4-6",
      status: "idle",
      lastInputTokens: 0,
      lastOutputTokens: 0,
      lastCacheReadTokens: 0,
      estimatedTotalUsed: 0,
      projectScope: {
        projectId: "project-a",
        displayName: "Project A",
      },
      projectAvailability: "available",
      getAllMessages: vi.fn(() => []),
    }));
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => null,
      () => [],
    );
    let sessionListener: (() => void) | undefined;
    service.subscribeToSessionChanges((listener) => {
      sessionListener = listener;
      return { dispose: vi.fn() } as never;
    });

    expect(service.getUiState().approval?.id).toBe("approval-1");

    foregroundSessionId = "session-2";
    sessionListener?.();
    expect(service.getUiState().approval?.id).toBe("approval-2");

    hub.publishApprovalIdle("session-1", "approval-1");
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-1-late",
      filePath: "src/late.ts",
      writeOperation: "modify",
    });
    expect(service.getUiState().approval?.id).toBe("approval-2");

    hub.publishApprovalIdle("session-2", "approval-other");
    expect(service.getUiState().approval?.id).toBe("approval-2");
    hub.publishApprovalIdle("session-1", "approval-2");
    expect(service.getUiState().approval?.id).toBe("approval-2");
    hub.publishApprovalIdle("session-2", "approval-2");
    expect(service.getUiState().approval).toBeUndefined();

    foregroundSessionId = "session-1";
    sessionListener?.();
    expect(service.getUiState().approval?.id).toBe("approval-1-late");

    service.dispose();
    hub.dispose();
  });

  it("publishes background projection changes through explicit invalidation", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let sessionListener: (() => void) | undefined;
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projectedForeground() as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => true);
      service.subscribeToSessionChanges((listener) => {
        sessionListener = listener;
        return { dispose: vi.fn() } as never;
      });
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      sessionManager.getBgSessionInfos.mockReturnValue([
        {
          id: "bg-1",
          task: "Review implementation",
          status: "streaming",
          displayStatus: "Inspecting files",
          displayStatusSource: "heuristic",
          lifecycle: "running",
          streamingText: "partial review",
        },
      ] as never);
      sessionListener?.();
      vi.advanceTimersByTime(150);

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(onDidChange.mock.calls[0][0].snapshot.background).toEqual([
        expect.objectContaining({
          id: "bg-1",
          lifecycle: "running",
          streamingText: "partial review",
        }),
      ]);

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes repository changes through explicit invalidation", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      let repository = {
        projectId: "project-a",
        branch: "main",
        dirty: false,
      };
      let repositoryListener: (() => void) | undefined;
      const repositorySubscriptionDispose = vi.fn();
      const service = new BrowserGatewayService(
        hub,
        makeSessionManagerStub() as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projectedForeground() as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setRepositoryInfoProvider(() => repository);
      service.setHasActiveClientsProbe(() => true);
      service.subscribeToRepositoryChanges((listener) => {
        repositoryListener = listener;
        return { dispose: repositorySubscriptionDispose } as never;
      });
      const initial = service.createSnapshotPublication();
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      repository = {
        projectId: "project-a",
        branch: "feature/a4e",
        dirty: true,
      };
      repositoryListener?.();
      vi.advanceTimersByTime(150);

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(onDidChange.mock.calls[0][0].revision).toBeGreaterThan(
        initial.revision,
      );
      expect(onDidChange.mock.calls[0][0].snapshot.session.repository).toEqual(
        repository,
      );

      repositoryListener?.();
      vi.advanceTimersByTime(150);
      expect(onDidChange).toHaveBeenCalledTimes(1);

      subscription.dispose();
      service.dispose();
      expect(repositorySubscriptionDispose).toHaveBeenCalledTimes(1);
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears repository cache without clients for the next connect snapshot", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      let repository = {
        projectId: "project-a",
        branch: "main",
        dirty: false,
      };
      let repositoryListener: (() => void) | undefined;
      const service = new BrowserGatewayService(
        hub,
        makeSessionManagerStub() as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projectedForeground() as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setRepositoryInfoProvider(() => repository);
      service.setHasActiveClientsProbe(() => false);
      service.subscribeToRepositoryChanges((listener) => {
        repositoryListener = listener;
        return { dispose: vi.fn() } as never;
      });
      const initial = service.createSnapshotPublication();
      const onDidChange = vi.fn();
      service.onDidChange(onDidChange);

      repository = { projectId: "project-a", branch: "main", dirty: true };
      repositoryListener?.();
      vi.advanceTimersByTime(150);

      expect(onDidChange).not.toHaveBeenCalled();
      const connected = service.createSnapshotPublication();
      expect(connected.revision).toBeGreaterThan(initial.revision);
      expect(connected.snapshot.session.repository).toEqual(repository);

      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes projected foreground changes through explicit invalidation", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let projected = projectedForeground();
      let foregroundListener: (() => void) | undefined;
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projected as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => true);
      service.subscribeToProjectedForegroundChanges((listener) => {
        foregroundListener = listener;
        return { dispose: vi.fn() } as never;
      });
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      projected = projectedForeground({ model: "gpt-5.6" });
      foregroundListener?.();
      vi.advanceTimersByTime(149);
      expect(onDidChange).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(
        onDidChange.mock.calls[0][0].snapshot.session.foreground,
      ).toMatchObject({
        model: "gpt-5.6",
      });

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebuilds reconnect snapshots with complete tool inputs and results", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const webMessage = (complete: boolean) => ({
      id: "chat-web",
      role: "assistant",
      content: "Answer with a source.",
      timestamp: 1,
      blocks: [
        {
          type: "tool_call",
          id: "command-1",
          name: "execute_command",
          inputJson: JSON.stringify({
            command: "npm test",
            cwd: "/workspace/a",
            reason: "Verify the browser parity changes.",
            timeout: 120,
          }),
          result: complete
            ? JSON.stringify({
                exit_code: 0,
                output: "passed",
                approval: { by: "explicit_rule" },
                security: { route: "sandbox" },
              })
            : "",
          complete,
        },
      ],
    });
    let projected = projectedForeground({
      streaming: true,
      projectedMessages: [webMessage(false)],
    });
    const service = new BrowserGatewayService(
      hub,
      sessionManager as never,
      () => themeSnapshotStub,
      () => "prompt",
      () => true,
      () => "high",
      () => projected as never,
      () => [],
    );

    const midSearchReconnect = service.createSnapshotPublication();
    expect(
      midSearchReconnect.snapshot.session.foreground?.projectedMessages[0]
        ?.blocks,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          name: "execute_command",
          inputJson: expect.stringContaining(
            '"reason":"Verify the browser parity changes."',
          ),
          complete: false,
        }),
      ]),
    );

    projected = projectedForeground({
      streaming: false,
      projectedMessages: [webMessage(true)],
    });
    const completedReconnect = service.createSnapshotPublication();
    expect(
      completedReconnect.snapshot.session.foreground?.projectedMessages[0]
        ?.blocks,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "tool_call",
          name: "execute_command",
          inputJson: expect.stringContaining(
            '"reason":"Verify the browser parity changes."',
          ),
          complete: true,
          result: expect.stringContaining('"route":"sandbox"'),
        }),
      ]),
    );
    expect(completedReconnect.serialized).not.toContain("providerReplay");

    service.dispose();
    hub.dispose();
  });

  it("uses a fixed coalescing window that does not starve under continuous foreground invalidation", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let projected = projectedForeground({
        projectedMessages: [
          {
            id: "chat-1",
            role: "assistant",
            content: "first",
            timestamp: 1,
            blocks: [{ type: "text", text: "first" }],
          },
        ],
      });
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projected as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => true);
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      service.invalidateBrowserSnapshot();
      vi.advanceTimersByTime(149);
      projected = projectedForeground({
        projectedMessages: [
          {
            id: "chat-1",
            role: "assistant",
            content: "latest",
            timestamp: 1,
            blocks: [{ type: "text", text: "latest" }],
          },
        ],
      });
      service.invalidateBrowserSnapshot();
      expect(onDidChange).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(
        onDidChange.mock.calls[0][0].snapshot.session.foreground
          .projectedMessages[0].content,
      ).toBe("latest");

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets immediate foreground invalidation cancel pending stale publication", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let projected = projectedForeground({ model: "pending-model" });
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projected as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => true);
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      service.invalidateBrowserSnapshot();
      projected = projectedForeground({ model: "immediate-model" });
      service.invalidateBrowserSnapshot({ immediate: true });

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(
        onDidChange.mock.calls[0][0].snapshot.session.foreground,
      ).toMatchObject({
        model: "immediate-model",
      });

      vi.advanceTimersByTime(150);
      expect(onDidChange).toHaveBeenCalledTimes(1);

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses unchanged foreground invalidations and disposes the subscription", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      const projected = projectedForeground();
      const foregroundSubscriptionDispose = vi.fn();
      let foregroundListener: (() => void) | undefined;
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projected as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => true);
      service.createSnapshotPublication();
      service.subscribeToProjectedForegroundChanges((listener) => {
        foregroundListener = listener;
        return { dispose: foregroundSubscriptionDispose } as never;
      });
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      foregroundListener?.();
      vi.advanceTimersByTime(150);
      expect(onDidChange).not.toHaveBeenCalled();

      service.invalidateBrowserSnapshot();
      service.dispose();
      vi.advanceTimersByTime(150);
      expect(onDidChange).not.toHaveBeenCalled();
      expect(foregroundSubscriptionDispose).toHaveBeenCalledTimes(1);

      subscription.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not cancel an already pending foreground publication when a later invalidation has no connected clients", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      let projected = projectedForeground({ model: "connected-model" });
      let hasClients = true;
      const service = new BrowserGatewayService(
        hub,
        makeSessionManagerStub() as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projected as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setHasActiveClientsProbe(() => hasClients);
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      service.invalidateBrowserSnapshot();
      vi.advanceTimersByTime(75);
      projected = projectedForeground({ model: "later-model" });
      hasClients = false;
      service.invalidateBrowserSnapshot();
      hasClients = true;
      vi.advanceTimersByTime(75);

      expect(onDidChange).toHaveBeenCalledTimes(1);
      expect(
        onDidChange.mock.calls[0][0].snapshot.session.foreground,
      ).toMatchObject({
        model: "later-model",
      });

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips explicit foreground invalidation when no browser client is connected", () => {
    vi.useFakeTimers();
    try {
      const hub = new InMemoryAgentUiEventHub();
      const service = new BrowserGatewayService(
        hub,
        makeSessionManagerStub() as never,
        () => themeSnapshotStub,
        () => "prompt",
        () => true,
        () => "high",
        () => projectedForeground() as never,
        () => [],
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);

      service.setHasActiveClientsProbe(() => false);
      service.invalidateBrowserSnapshot();
      vi.advanceTimersByTime(150);
      expect(onDidChange).not.toHaveBeenCalled();

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("publishes every mutable snapshot area through explicit producers", () => {
    vi.useFakeTimers();
    const diffId = "producer-matrix-diff";
    try {
      const hub = new InMemoryAgentUiEventHub();
      const sessionManager = makeSessionManagerStub();
      let projected = projectedForeground();
      let repository = {
        projectId: "project-a",
        branch: "main",
        dirty: false,
      };
      let theme = themeSnapshotStub;
      let mcpStatusInfos: unknown[] = [];
      let sessionListener: (() => void) | undefined;
      let foregroundListener: (() => void) | undefined;
      let repositoryListener: (() => void) | undefined;
      let surfaceListener:
        | ((kind: "background" | "mcp" | "theme") => void)
        | undefined;
      const service = new BrowserGatewayService(
        hub,
        sessionManager as never,
        () => theme,
        () => "prompt",
        () => true,
        () => "high",
        () => projected as never,
        () => mcpStatusInfos as never,
        undefined,
        undefined,
        {
          setTimeout,
          clearTimeout,
          foregroundCoalesceMs: 150,
        },
      );
      service.setRepositoryInfoProvider(() => repository);
      service.setHasActiveClientsProbe(() => true);
      service.subscribeToSessionChanges((listener) => {
        sessionListener = listener;
        return { dispose: vi.fn() } as never;
      });
      service.subscribeToProjectedForegroundChanges((listener) => {
        foregroundListener = listener;
        return { dispose: vi.fn() } as never;
      });
      service.subscribeToRepositoryChanges((listener) => {
        repositoryListener = listener;
        return { dispose: vi.fn() } as never;
      });
      service.subscribeToSurfaceChanges((listener) => {
        surfaceListener = listener;
        return { dispose: vi.fn() } as never;
      });
      service.createSnapshotPublication();
      const onDidChange = vi.fn();
      const subscription = service.onDidChange(onDidChange);
      const expectPublication = (
        mutate: () => void,
        assertSnapshot: (snapshot: any) => void,
        options: { coalesced?: boolean; count?: number } = {},
      ) => {
        const previousCount = onDidChange.mock.calls.length;
        mutate();
        if (options.coalesced !== false) vi.advanceTimersByTime(150);
        expect(onDidChange).toHaveBeenCalledTimes(
          previousCount + (options.count ?? 1),
        );
        assertSnapshot(onDidChange.mock.calls.at(-1)?.[0].snapshot);
      };

      expectPublication(
        () => {
          projected = projectedForeground({
            questionRequest: {
              id: "matrix-question",
              context: "Continue?",
              questions: [],
            },
          });
          hub.publishApproval("session-1", {
            kind: "write",
            id: "matrix-approval",
            filePath: "src/matrix.ts",
            writeOperation: "modify",
          });
          hub.publishQuestionRequest(
            "session-1",
            "matrix-question",
            "Continue?",
            [],
          );
          hub.publishQuestionProgress("session-1", {
            id: "matrix-question",
            step: 1,
            answers: { continue: true },
            notes: {},
            origin: "test",
          });
          hub.publishFormElicitationRequest("session-1", {
            id: "matrix-form",
            serverName: "matrix",
            message: "Provide input",
            fields: [],
          });
          hub.publishUrlElicitationRequest("session-1", {
            id: "matrix-url",
            serverName: "matrix",
            message: "Authenticate",
            url: "https://example.com/",
            elicitationId: "elicitation-1",
            origin: "https://example.com",
            host: "example.com",
            isLocalAddress: false,
          });
        },
        (snapshot) => {
          expect(snapshot.ui).toMatchObject({
            approval: { id: "matrix-approval" },
            questionProgress: { id: "matrix-question", step: 1 },
            formElicitation: { id: "matrix-form" },
            urlElicitation: { id: "matrix-url" },
          });
          expect(snapshot.ui.recentEvents).not.toHaveLength(0);
        },
        { coalesced: false, count: 5 },
      );
      expect(service.getOwnerProjectionSources().capture().interaction).toEqual(
        {
          requestId: "matrix-approval",
          kind: "approval",
          payload: {
            approval: expect.objectContaining({ id: "matrix-approval" }),
            question: expect.objectContaining({ id: "matrix-question" }),
            questionProgress: {
              id: "matrix-question",
              step: 1,
              answers: { continue: true },
              notes: {},
              origin: "test",
            },
            formElicitation: expect.objectContaining({ id: "matrix-form" }),
            urlElicitation: expect.objectContaining({ id: "matrix-url" }),
          },
        },
      );

      expectPublication(
        () => {
          projected = projectedForeground({ model: "matrix-model" });
          foregroundListener?.();
        },
        (snapshot) =>
          expect(snapshot.session.foreground.model).toBe("matrix-model"),
      );

      expectPublication(
        () => {
          sessionManager.listPersistedSessions.mockReturnValue([
            {
              schemaVersion: 1,
              id: "session-1",
              mode: "code",
              model: "matrix-model",
              title: "Matrix Session",
              messageCount: 2,
              totalInputTokens: 10,
              totalOutputTokens: 20,
              createdAt: 1,
              lastActiveAt: 3,
            },
          ]);
          sessionListener?.();
        },
        (snapshot) =>
          expect(snapshot.session.sessions[0].title).toBe("Matrix Session"),
      );

      expectPublication(
        () => {
          sessionManager.getBgSessionInfos.mockReturnValue([
            {
              id: "matrix-bg",
              task: "Matrix background",
              status: "streaming",
              displayStatus: "Working",
              displayStatusSource: "heuristic",
            },
          ] as never);
          surfaceListener?.("background");
        },
        (snapshot) => expect(snapshot.background[0].id).toBe("matrix-bg"),
      );

      expectPublication(
        () => {
          repository = {
            projectId: "project-a",
            branch: "matrix-branch",
            dirty: true,
          };
          repositoryListener?.();
        },
        (snapshot) => expect(snapshot.session.repository).toEqual(repository),
      );

      expectPublication(
        () => {
          mcpStatusInfos = [{ id: "matrix-mcp" }];
          surfaceListener?.("mcp");
        },
        (snapshot) =>
          expect(snapshot.ui.mcpStatusInfos).toEqual(mcpStatusInfos),
      );

      expectPublication(
        () => {
          theme = { ...themeSnapshotStub, themeLabel: "Matrix Theme" };
          surfaceListener?.("theme");
        },
        (snapshot) => expect(snapshot.theme.themeLabel).toBe("Matrix Theme"),
      );

      expectPublication(
        () =>
          diffSnapshotHub.upsert({
            requestId: diffId,
            filePath: "src/matrix.ts",
            operation: "modify",
            originalContent: "before",
            proposedContent: "after",
            outsideWorkspace: false,
            createdAt: 1,
          }),
        (snapshot) => expect(snapshot.diffs[0].requestId).toBe(diffId),
        { coalesced: false },
      );

      expectPublication(
        () => service.bumpModelsVersion(),
        (snapshot) => expect(snapshot.modelsVersion).toBe(1),
        { coalesced: false },
      );

      subscription.dispose();
      service.dispose();
      hub.dispose();
    } finally {
      diffSnapshotHub.remove(diffId);
      vi.useRealTimers();
    }
  });

  it("captures changes skipped without clients in the next connect snapshot", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);
    const diffId = "connect-time-diff";
    const onDidChange = vi.fn();
    const subscription = service.onDidChange(onDidChange);

    try {
      service.setHasActiveClientsProbe(() => false);
      hub.publishApproval("session-1", {
        kind: "write",
        id: "connect-time-approval",
        filePath: "src/connect.ts",
        writeOperation: "modify",
      });
      diffSnapshotHub.upsert({
        requestId: diffId,
        filePath: "src/connect.ts",
        operation: "modify",
        originalContent: "before",
        proposedContent: "after",
        outsideWorkspace: false,
        createdAt: 1,
      });
      service.bumpModelsVersion();

      expect(onDidChange).not.toHaveBeenCalled();

      const connectSnapshot = service.createSnapshotPublication().snapshot;
      expect(connectSnapshot.ui.approval?.id).toBe("connect-time-approval");
      expect(connectSnapshot.diffs[0]?.requestId).toBe(diffId);
      expect(connectSnapshot.modelsVersion).toBe(1);
    } finally {
      subscription.dispose();
      service.dispose();
      diffSnapshotHub.remove(diffId);
      hub.dispose();
    }
  });
});

describe("BrowserGatewayService per-session card routing", () => {
  function twoTabWorkspace(extraTabSessionIds: string[] = []) {
    return {
      controllerEpoch: "controller-1",
      focusedTabId: "tab-1",
      tabs: ["session-1", "session-2", ...extraTabSessionIds].map(
        (sessionId, index) => ({
          tabId: `tab-${index + 1}`,
          displayNumber: index + 1,
          label: `T${index + 1}`,
          sessionId,
          placement: "docked" as const,
          status: "completed" as const,
          busy: false,
        }),
      ),
    };
  }

  function detachedSession(id: string) {
    return {
      id,
      title: `Session ${id}`,
      mode: "code",
      model: "claude-sonnet-4-6",
      status: "idle" as const,
      reasoningEffort: "high" as const,
      lastInputTokens: 0,
      lastOutputTokens: 0,
      lastCacheReadTokens: 0,
      estimatedTotalUsed: 0,
      runState: undefined,
      projectScope: { projectId: "project-a", displayName: "Project A" },
      projectAvailability: "available" as const,
      getAllMessages: vi.fn(() => []),
    };
  }

  it("keeps a child agent's approval in its own tab instead of the focused one", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    sessionManager.getSession.mockImplementation((sessionId) =>
      sessionId === "session-2" ? detachedSession("session-2") : undefined,
    );
    const service = makeService(hub, sessionManager);
    service.setChatWorkspaceProvider(
      () => twoTabWorkspace(),
      () => ({ dispose: vi.fn() }),
    );

    // VS Code publishes a child agent's approval under its root chat tab.
    hub.publishApproval("session-2", {
      kind: "command",
      id: "child-approval",
      command: "npm test",
      cwd: "/workspace/a",
      reason: "child",
      backgroundTask: "Child agent",
    } as never);

    expect(service.getUiState().approval).toBeUndefined();
    expect(service.getSerializableState().approval).toBeNull();
    expect(
      service.getSerializableSessionDetail({
        controllerEpoch: "controller-1",
        tabId: "tab-2",
        sessionId: "session-2",
      })?.ui.approval,
    ).toMatchObject({ id: "child-approval" });
    service.dispose();
    hub.dispose();
  });

  it("shows background work with no tab of its own in every tab", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    sessionManager.getSession.mockImplementation((sessionId) =>
      sessionId === "session-2" ? detachedSession("session-2") : undefined,
    );
    const service = makeService(hub, sessionManager);
    service.setChatWorkspaceProvider(
      () => twoTabWorkspace(),
      () => ({ dispose: vi.fn() }),
    );

    hub.publishApproval("orphan-background", {
      kind: "command",
      id: "orphan-approval",
      command: "npm test",
      cwd: "/workspace/a",
      reason: "orphan",
      backgroundTask: "Orphaned agent",
    } as never);

    expect(service.getUiState().approval).toMatchObject({
      id: "orphan-approval",
    });
    expect(
      service.getSerializableSessionDetail({
        controllerEpoch: "controller-1",
        tabId: "tab-2",
        sessionId: "session-2",
      })?.ui.approval,
    ).toMatchObject({ id: "orphan-approval" });
    service.dispose();
    hub.dispose();
  });

  it("restores the focused session's next pending approval after another is overwritten", () => {
    const hub = new InMemoryAgentUiEventHub();
    const service = makeService(hub);
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-a",
      filePath: "src/a.ts",
      writeOperation: "modify",
    });
    hub.publishApproval("session-1", {
      kind: "write",
      id: "approval-b",
      filePath: "src/b.ts",
      writeOperation: "modify",
    });
    expect(service.getUiState().approval?.id).toBe("approval-b");

    hub.publishApprovalIdle("session-1", "approval-b");

    // The single slot was cleared, but approval-a is still pending.
    expect(service.getUiState().approval?.id).toBe("approval-a");
    service.dispose();
    hub.dispose();
  });

  it("shows a question asked in an unfocused tab once that tab is focused", () => {
    const hub = new InMemoryAgentUiEventHub();
    const sessionManager = makeSessionManagerStub();
    const service = makeService(hub, sessionManager);
    // The projection never recorded the question (it was asked while another
    // session was focused), but the session is still awaiting the answer.
    sessionManager.getPendingQuestionRecovery.mockImplementation((sessionId) =>
      sessionId === "session-1"
        ? {
            questionRequestId: "question-1",
            toolUseId: "tool-1",
            context: "Pick one.",
            questions: [{ id: "q1", type: "yes_no", question: "Continue?" }],
          }
        : null,
    );

    expect(service.getUiState().question).toMatchObject({
      id: "question-1",
      toolCallId: "tool-1",
      context: "Pick one.",
    });
    expect(service.getSerializableState().question?.id).toBe("question-1");
    service.dispose();
    hub.dispose();
  });

  it("drops a tabbed session's background card from view when focus moves away", () => {
    const hub = new InMemoryAgentUiEventHub();
    let foregroundId = "session-2";
    const sessionManager = makeSessionManagerStub();
    const baseForeground = sessionManager.getForegroundSession();
    sessionManager.getForegroundSession.mockImplementation(() => ({
      ...baseForeground,
      id: foregroundId,
    }));
    let notifySessions: (() => void) | undefined;
    const service = makeService(hub, sessionManager);
    service.setChatWorkspaceProvider(
      () => twoTabWorkspace(),
      () => ({ dispose: vi.fn() }),
    );
    service.subscribeToSessionChanges((listener) => {
      notifySessions = listener;
      return { dispose: vi.fn() };
    });

    // Accepted while session-2 (which has its own tab) is focused.
    hub.publishApproval("session-2", {
      kind: "command",
      id: "child-approval",
      command: "npm test",
      cwd: "/workspace/a",
      reason: "child",
      backgroundTask: "Child agent",
    } as never);
    expect(service.getUiState().approval?.id).toBe("child-approval");

    foregroundId = "session-1";
    notifySessions?.();

    expect(service.getUiState().approval).toBeUndefined();
    service.dispose();
    hub.dispose();
  });

  it("keeps a background question visible across a focus change", () => {
    const hub = new InMemoryAgentUiEventHub();
    let foregroundId = "session-1";
    const sessionManager = makeSessionManagerStub();
    const baseForeground = sessionManager.getForegroundSession();
    sessionManager.getForegroundSession.mockImplementation(() => ({
      ...baseForeground,
      id: foregroundId,
    }));
    let notifySessions: (() => void) | undefined;
    const service = makeService(hub, sessionManager);
    service.subscribeToSessionChanges((listener) => {
      notifySessions = listener;
      return { dispose: vi.fn() };
    });

    hub.publishQuestionRequest(
      "orphan-background",
      "background-question",
      "Background needs input.",
      [],
      "Orphaned agent",
    );
    expect(service.getUiState().question?.id).toBe("background-question");

    foregroundId = "session-2";
    notifySessions?.();

    expect(service.getUiState().question?.id).toBe("background-question");
    service.dispose();
    hub.dispose();
  });
});
