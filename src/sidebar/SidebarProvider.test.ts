import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type MessageHandler = (message: Record<string, unknown>) => void;

const commandExec = vi.fn();
const feedbackStoreMocks = vi.hoisted(() => ({
  readFeedback: vi.fn((): { id: string; workspace: string }[] => []),
  onFeedbackSaved: vi.fn(() => ({ dispose: vi.fn() })),
  deleteFeedback: vi.fn(),
  triageFeedback: vi.fn(),
}));

const mockVscode = {
  window: {
    showWarningMessage: vi.fn(),
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showTextDocument: vi.fn(),
    createTerminal: vi.fn(() => ({ show: vi.fn(), sendText: vi.fn() })),
  },
  workspace: {
    workspaceFolders: [] as { uri: { fsPath: string } }[],
    getConfiguration: vi.fn(() => ({
      get: vi.fn((_key: string, fallback?: unknown) => fallback),
      update: vi.fn(),
    })),
  },
  commands: {
    executeCommand: commandExec,
  },

  Uri: {
    joinPath: (...parts: Array<{ path?: string } | string>) => ({
      path: parts
        .map((p) => (typeof p === "string" ? p : (p.path ?? "")))
        .join("/"),
    }),
    file: (fsPath: string) => ({ fsPath }),
  },
  ConfigurationTarget: {
    Global: 1,
  },
  ViewColumn: {
    One: 1,
  },
};

vi.mock("vscode", () => mockVscode);
vi.mock("../util/feedbackStore.js", () => feedbackStoreMocks);

function makeApprovalManager() {
  return {
    onDidChange: () => ({ dispose: vi.fn() }),
    getActiveSessions: () => [
      {
        id: "session-a",
        writeApproved: true,
        agentWriteApproved: true,
        commandRuleCount: 1,
        pathRuleCount: 1,
        writeRuleCount: 1,
        lastActivity: Date.now(),
      },
    ],
    getAgentWriteApprovalState: () => "prompt",
    getWriteApprovalState: () => "prompt",
    getCommandRules: (sessionId: string) => ({
      session:
        sessionId === "session-a"
          ? [{ pattern: "npm test", mode: "exact" as const }]
          : sessionId === "background-session"
            ? [{ pattern: "npm test", mode: "exact" as const }]
            : [],
      project: [{ pattern: "npm", mode: "prefix" as const }],
      global: [{ pattern: "git status", mode: "exact" as const }],
    }),
    getPathRules: (sessionId: string) => ({
      session:
        sessionId === "session-a"
          ? [{ pattern: "src/**", mode: "glob" as const }]
          : sessionId === "background-session"
            ? [{ pattern: "src/**", mode: "glob" as const }]
            : [],
      project: [],
      global: [],
    }),
    getWriteRules: (sessionId: string) => ({
      session:
        sessionId === "session-a"
          ? [{ pattern: "src/**", mode: "glob" as const }]
          : sessionId === "background-session"
            ? [{ pattern: "src/**", mode: "glob" as const }]
            : [],
      project: [],
      global: [],
      settings: ["**/*.test.ts"],
    }),
    getExplicitSessionRules: (sessionId: string) => ({
      commandRules:
        sessionId === "session-a"
          ? [{ pattern: "npm test", mode: "exact" as const }]
          : [],
      pathRules:
        sessionId === "session-a"
          ? [{ pattern: "src/**", mode: "glob" as const }]
          : [],
      writeRules:
        sessionId === "session-a"
          ? [{ pattern: "src/**", mode: "glob" as const }]
          : [],
    }),
    resetWriteApproval: vi.fn(),
    resetAgentWriteApproval: vi.fn(),
    setWriteApproval: vi.fn(),
    setAgentWriteApproval: vi.fn(),
  };
}

function makeWebviewView() {
  let onDidReceiveMessage: MessageHandler | undefined;
  let onDidChangeVisibility: (() => void) | undefined;
  const postMessage = vi.fn();
  const view = {
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-resource:",
      postMessage,
      onDidReceiveMessage: (cb: MessageHandler) => {
        onDidReceiveMessage = cb;
        return { dispose: vi.fn() };
      },
      asWebviewUri: (uri: { path?: string }) => ({
        toString: () => `webview:${uri.path ?? ""}`,
      }),
    },
    visible: true,
    onDidChangeVisibility: (cb: () => void) => {
      onDidChangeVisibility = cb;
      return { dispose: vi.fn() };
    },
    onDidDispose: vi.fn(),
  };
  return {
    view,
    postMessage,
    getMessageHandler: () => onDidReceiveMessage,
    getVisibilityHandler: () => onDidChangeVisibility,
  };
}

describe("SidebarProvider write approval sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("coordinates Prompt before resetting agent write authority", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const approvalManager = makeApprovalManager();
    const setAgentWriteApproval = vi.fn(() => true);
    provider.setApprovalManager(approvalManager as never);
    provider.setAgentWriteApprovalHandler(setAgentWriteApproval);
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.getMessageHandler()!({
      command: "setWriteApproval",
      mode: "prompt",
    });

    expect(setAgentWriteApproval).toHaveBeenCalledWith("prompt", ["session-a"]);
    expect(approvalManager.resetAgentWriteApproval).not.toHaveBeenCalled();
    expect(approvalManager.setAgentWriteApproval).not.toHaveBeenCalled();
  });

  it("delegates coordinated session agent-write approval", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const approvalManager = makeApprovalManager();
    const setAgentWriteApproval = vi.fn(() => true);
    provider.setApprovalManager(approvalManager as never);
    provider.setAgentWriteApprovalHandler(setAgentWriteApproval);
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.getMessageHandler()!({
      command: "setWriteApproval",
      mode: "session",
    });

    expect(setAgentWriteApproval).toHaveBeenCalledWith("session", [
      "session-a",
    ]);
    expect(approvalManager.resetAgentWriteApproval).not.toHaveBeenCalled();
    expect(approvalManager.setAgentWriteApproval).not.toHaveBeenCalled();
    expect(approvalManager.setWriteApproval).toHaveBeenCalledWith(
      "session-a",
      "session",
    );
  });

  it("setWriteApproval session updates both legacy and agent approval tracks", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");

    const provider = new SidebarProvider({ path: "/ext" } as never);

    const resetWriteApproval = vi.fn();
    const resetAgentWriteApproval = vi.fn();
    const setWriteApproval = vi.fn();
    const setAgentWriteApproval = vi.fn();

    provider.setApprovalManager({
      onDidChange: () => ({ dispose: vi.fn() }),
      getActiveSessions: () => [
        {
          id: "session-a",
          writeApproved: false,
          agentWriteApproved: false,
          commandRuleCount: 0,
          pathRuleCount: 0,
          writeRuleCount: 0,
          lastActivity: Date.now(),
        },
        {
          id: "session-b",
          writeApproved: false,
          agentWriteApproved: false,
          commandRuleCount: 0,
          pathRuleCount: 0,
          writeRuleCount: 0,
          lastActivity: Date.now(),
        },
      ],
      getAgentWriteApprovalState: () => "prompt",
      getWriteApprovalState: () => "prompt",
      getCommandRules: () => ({ session: [], project: [], global: [] }),
      getPathRules: () => ({ session: [], project: [], global: [] }),
      getWriteRules: () => ({
        session: [],
        project: [],
        global: [],
        settings: [],
      }),
      resetWriteApproval,
      resetAgentWriteApproval,
      setWriteApproval,
      setAgentWriteApproval,
    } as never);

    let onDidReceiveMessage: MessageHandler | undefined;

    provider.resolveWebviewView(
      {
        webview: {
          options: {},
          html: "",
          postMessage: vi.fn(),
          onDidReceiveMessage: (cb: MessageHandler) => {
            onDidReceiveMessage = cb;
            return { dispose: vi.fn() };
          },
          asWebviewUri: (uri: unknown) => uri,
        },
        visible: true,
        onDidChangeVisibility: vi.fn(),
        onDidDispose: vi.fn(),
      } as never,
      {} as never,
      {} as never,
    );

    expect(onDidReceiveMessage).toBeTypeOf("function");

    onDidReceiveMessage!({ command: "setWriteApproval", mode: "session" });

    expect(resetWriteApproval).toHaveBeenCalledTimes(1);
    expect(resetAgentWriteApproval).toHaveBeenCalledTimes(1);

    expect(setWriteApproval).toHaveBeenCalledTimes(2);
    expect(setWriteApproval).toHaveBeenNthCalledWith(1, "session-a", "session");
    expect(setWriteApproval).toHaveBeenNthCalledWith(2, "session-b", "session");

    expect(setAgentWriteApproval).toHaveBeenCalledTimes(2);
    expect(setAgentWriteApproval).toHaveBeenNthCalledWith(
      1,
      "session-a",
      "session",
    );
    expect(setAgentWriteApproval).toHaveBeenNthCalledWith(
      2,
      "session-b",
      "session",
    );
  });
});

describe("SidebarProvider feedback triage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    feedbackStoreMocks.readFeedback.mockReturnValue([]);
  });

  it("pushes status changes through production wiring by stable feedback ID", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const { connectFeedbackStatus } = await import("./feedbackStatus.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const webview = makeWebviewView();
    const { startFeedbackForwarder } =
      await import("../util/feedbackForwarder.js");
    const workspace = "project";
    const local = { id: "be415a15-3ce5-4336-a641-7884321727ac", workspace };
    const report = { id: "fb845bba-b29f-462c-b18e-bc80ecff9662", workspace };
    const status = {
      id: report.id,
      state: "declined",
      reason: "Distinctive review reason",
    };
    const decision = {
      id: "0d6ecb50-7bd8-4d53-8f3e-6a2a7f1f8b11",
      askedAt: 7,
      kind: "finding",
      title: "A finding",
      reason: "Needs a product decision",
      question: "Distinctive question?",
      options: ["Do it", "Leave it"],
      feedbackIds: [],
    };
    const ask = vi.fn(async (_to: unknown, route: string, _body: object) =>
      route.endsWith("/decisions")
        ? JSON.stringify({ decisions: [decision] })
        : JSON.stringify({ id: decision.id }),
    );
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "feedback-sidebar-"));
    let worker: ReturnType<typeof startFeedbackForwarder> | undefined;
    const subscription = connectFeedbackStatus(provider);
    mockVscode.workspace.workspaceFolders.push({
      uri: { fsPath: process.cwd() },
    });
    try {
      provider.resolveWebviewView(
        webview.view as never,
        {} as never,
        {} as never,
      );
      feedbackStoreMocks.readFeedback.mockReturnValue([local, report]);
      worker = startFeedbackForwarder({
        root,
        projectId: workspace,
        destination: {
          origin: "https://example.com",
          queueId: "423c28b5-c327-44cd-ab4b-8087eba45b50",
          token: "x".repeat(32),
        },
        active: () => true,
        warn: vi.fn(),
        status: async () => JSON.stringify({ statuses: [status] }),
        ask,
      });
      await worker.poll();
      const entries = [local, { ...report, status }];
      expect(webview.postMessage).toHaveBeenLastCalledWith({
        type: "updateFeedback",
        entries,
        decisions: [decision],
      });
      expect(webview.view).toMatchObject({ badge: { value: 1 } });

      webview.getMessageHandler()!({
        command: "answerFeedbackDecision",
        id: decision.id,
        askedAt: 7,
        answer: "Do it",
      });
      await vi.waitFor(() =>
        expect(webview.postMessage).toHaveBeenLastCalledWith({
          type: "updateFeedback",
          entries,
          decisions: [],
        }),
      );
      expect(ask.mock.calls.at(-1)!.slice(1, 3)).toEqual([
        "/api/feedback/answer",
        { id: decision.id, askedAt: 7, answer: "Do it" },
      ]);
      expect(webview.view).toMatchObject({ badge: undefined });
    } finally {
      subscription.dispose();
      worker?.dispose();
      mockVscode.workspace.workspaceFolders.pop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("forwards triage state and priority through the extension host", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.getMessageHandler()!({
      command: "triageFeedbackEntry",
      id: "feedback-id",
      triaged: true,
      priority: "P1",
    });

    expect(feedbackStoreMocks.triageFeedback).toHaveBeenCalledWith({
      ids: ["feedback-id"],
      triaged: true,
      priority: "P1",
    });
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "updateFeedback",
      entries: [],
      decisions: [],
    });

    webview.getMessageHandler()!({
      command: "triageFeedbackEntry",
      id: "feedback-id",
      triaged: false,
    });
    expect(feedbackStoreMocks.triageFeedback).toHaveBeenLastCalledWith({
      ids: ["feedback-id"],
      triaged: false,
      priority: undefined,
    });
  });

  it("logs invalid triage messages and still refreshes feedback", async () => {
    feedbackStoreMocks.triageFeedback.mockImplementationOnce(() => {
      throw new Error("invalid triage");
    });
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const log = vi.fn();
    const provider = new SidebarProvider({ path: "/ext" } as never, log);
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.getMessageHandler()!({
      command: "triageFeedbackEntry",
      id: "feedback-id",
      triaged: true,
    });

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("Could not triage feedback"),
    );
    expect(mockVscode.window.showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("Could not triage feedback"),
    );
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "updateFeedback",
      entries: [],
      decisions: [],
    });
  });
});

describe("SidebarProvider retained activity behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders the shared shell with sidebar resources", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );

    expect(webview.view.webview.html).toContain("<title>AgentLink</title>");
    expect(webview.view.webview.html).toContain(
      'href="webview:/ext/dist/sidebar.css"',
    );
    expect(webview.view.webview.html).toContain(
      'src="webview:/ext/dist/sidebar.js"',
    );
    expect(webview.view.webview.html).not.toContain("codicon.css");
  });

  it("restores approval, index, session, and tool-call state on webviewReady", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    provider.setApprovalManager(makeApprovalManager() as never);
    const toolCalls = [
      {
        id: "tool-1",
        toolName: "execute_command",
        displayArgs: "npm test",
        startedAt: 1,
        status: "active" as const,
        canContinueInBackground: true,
      },
    ];
    provider.setToolCallTracker({
      on: vi.fn(),
      getActiveCalls: () => toolCalls,
    } as never);
    provider.updateIndexStatus({
      state: "indexing",
      current: 2,
      total: 10,
      detail: "Indexing files",
    });
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.getMessageHandler()?.({ command: "webviewReady" });

    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "stateUpdate",
      state: expect.objectContaining({
        writeApproval: "session",
        globalCommandRules: [{ pattern: "git status", mode: "exact" }],
        projectCommandRules: [{ pattern: "npm", mode: "prefix" }],
        activeSessions: [
          expect.objectContaining({
            id: "session-a",
            writeApproved: true,
            agentWriteApproved: true,
            commandRules: [{ pattern: "npm test", mode: "exact" }],
            pathRules: [{ pattern: "src/**", mode: "glob" }],
            writeRules: [{ pattern: "src/**", mode: "glob" }],
          }),
        ],
        indexStatus: expect.objectContaining({
          state: "indexing",
          current: 2,
          total: 10,
        }),
      }),
    });
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "updateToolCalls",
      calls: toolCalls,
    });
  });

  it("omits automatically inherited rules from session rule projections", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const approvalManager = makeApprovalManager();
    approvalManager.getActiveSessions = () => [
      ...makeApprovalManager().getActiveSessions(),
      {
        id: "background-session",
        writeApproved: false,
        agentWriteApproved: true,
        commandRuleCount: 1,
        pathRuleCount: 1,
        writeRuleCount: 1,
        lastActivity: Date.now(),
      },
    ];
    provider.setApprovalManager(approvalManager as never);
    const webview = makeWebviewView();

    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.getMessageHandler()?.({ command: "webviewReady" });

    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "stateUpdate",
      state: expect.objectContaining({
        activeSessions: [
          expect.objectContaining({ id: "session-a" }),
          {
            id: "background-session",
            writeApproved: false,
            agentWriteApproved: true,
            commandRules: [],
            pathRules: [],
            writeRules: [],
          },
        ],
      }),
    });
  });

  it("refreshes retained state when the Activity view becomes visible again", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    provider.setApprovalManager(makeApprovalManager() as never);
    const toolCalls = [
      {
        id: "tool-visible",
        toolName: "read_file",
        displayArgs: "src/index.ts",
        startedAt: 1,
        status: "active" as const,
      },
    ];
    provider.setToolCallTracker({
      on: vi.fn(),
      getActiveCalls: () => toolCalls,
    } as never);
    const webview = makeWebviewView();
    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );
    webview.postMessage.mockClear();

    webview.getVisibilityHandler()?.();

    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "stateUpdate",
      state: expect.objectContaining({
        writeApproval: "session",
        activeSessions: [expect.objectContaining({ id: "session-a" })],
      }),
    });
    expect(webview.postMessage).toHaveBeenCalledWith({
      type: "updateToolCalls",
      calls: toolCalls,
    });
  });

  it.each([
    ["openSettings", ["workbench.action.openSettings", "agentlink"]],
    ["openOutput", ["workbench.action.output.show"]],
    ["openBrowserGateway", ["agentlink.openBrowserGateway"]],
    ["rebuildIndex", ["agentlink.rebuildIndex"]],
    ["cancelIndex", ["agentlink.cancelIndex"]],
    ["resumeIndex", ["agentlink.resumeIndex"]],
    ["maintainIndex", ["agentlink.maintainIndex"]],
    ["embedMissingChunks", ["agentlink.embedMissingChunks"]],
    ["setOpenaiApiKey", ["agentlink.setOpenaiApiKey"]],
    ["enableSemanticEmbeddings", ["agentlink.enableSemanticEmbeddings"]],
    ["disableSemanticEmbeddings", ["agentlink.disableSemanticEmbeddings"]],
    ["openSemanticEmbeddingsHelp", ["agentlink.openSemanticEmbeddingsHelp"]],
    [
      "setOpenaiModelsAndEmbeddingsApiKey",
      ["agentlink.codexSignIn", "apiKeyOnly"],
    ],
  ])("forwards the retained %s shortcut", async (command, expected) => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const provider = new SidebarProvider({ path: "/ext" } as never);
    const webview = makeWebviewView();
    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );

    webview.getMessageHandler()?.({ command });

    expect(commandExec).toHaveBeenCalledWith(...expected);
  });

  it("opens the configured AgentLink output channel", async () => {
    const { SidebarProvider } = await import("./SidebarProvider.js");
    const showOutput = vi.fn();
    const provider = new SidebarProvider(
      { path: "/ext" } as never,
      undefined,
      showOutput,
    );
    const webview = makeWebviewView();
    provider.resolveWebviewView(
      webview.view as never,
      {} as never,
      {} as never,
    );

    webview.getMessageHandler()?.({ command: "openOutput" });

    expect(showOutput).toHaveBeenCalledOnce();
    expect(commandExec).not.toHaveBeenCalledWith(
      "workbench.action.output.show",
    );
  });

  it.each([
    ["cancelToolCall", "agentlink.cancelToolCall"],
    ["completeToolCall", "agentlink.completeToolCall"],
    ["continueToolCallInBackground", "agentlink.continueToolCallInBackground"],
  ])(
    "forwards the retained %s control with its call id",
    async (command, id) => {
      const { SidebarProvider } = await import("./SidebarProvider.js");
      const provider = new SidebarProvider({ path: "/ext" } as never);
      const webview = makeWebviewView();
      provider.resolveWebviewView(
        webview.view as never,
        {} as never,
        {} as never,
      );

      webview.getMessageHandler()?.({ command, id: "tool-1" });

      expect(commandExec).toHaveBeenCalledWith(id, "tool-1");
    },
  );
});

describe("isAgentLinkProject", () => {
  function folderWithManifest(manifest?: object): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-sidebar-"));
    if (manifest) {
      fs.writeFileSync(
        path.join(dir, "package.json"),
        JSON.stringify(manifest),
      );
    }
    return dir;
  }

  it("detects only the AgentLink source checkout", async () => {
    const { isAgentLinkProject } = await import("./SidebarProvider.js");
    const agentlink = folderWithManifest({
      name: "agentlink",
      publisher: "agentlink",
    });
    const other = folderWithManifest({ name: "agentlink", publisher: "x" });
    const empty = folderWithManifest();
    try {
      expect(isAgentLinkProject([other, empty])).toBe(false);
      expect(isAgentLinkProject([empty, agentlink])).toBe(true);
      expect(isAgentLinkProject([])).toBe(false);
    } finally {
      for (const dir of [agentlink, other, empty]) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
