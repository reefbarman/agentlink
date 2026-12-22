/** @vitest-environment jsdom */

import {
  BrowserGatewayApp,
  cacheDetachedSessionDetail,
  carryAskAgentAccessState,
  mergeDetachedSessionDetail,
  pruneDetachedSessionDetailCache,
  reconcileAskAgentSessionTarget,
  type GatewaySnapshot,
} from "./BrowserGatewayApp";
import type {
  ChatMessage,
  TodoItem,
} from "@agentlink/protocol/chat-transcript";
import type { ChatProjectInfo as ProjectInfo } from "@agentlink/protocol/chat-catalog";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { partitionTests } from "../../testing/testParts";
import type { AppState } from "../../shared/chatProjection";
import type { WorkspaceTabGroup } from "./workspaceTabsBridge";
import type {
  DesktopAssistantChrome,
  DesktopAssistantState,
  DesktopQuickAskSubmission,
} from "../../shared/desktopBridge";
import type { ApprovalRequest } from "@agentlink/protocol/approval-transport";
import { BROWSER_GATEWAY_ASK_AGENT_OWNER_ID } from "../browserGatewayAskAgentIdentity";
import type { BgSessionInfo } from "@agentlink/protocol/background-result";
import type { BrowserGatewayChatWorkspaceSummary } from "../dataPlane/protocol";
import { h, type ComponentChildren } from "preact";
import { BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID } from "@agentlink/protocol/browser-gateway-transcript-message";
import { within } from "@testing-library/preact";
import * as relayGatewayConnection from "./relay/useRelayGatewayConnection";
import {
  encodeTranscriptBlockDetail,
  parseTranscriptBlockDetailResponse,
  transcriptBlockContentRevision,
  type TranscriptDisplayBlock,
  type TranscriptBlockDetailRequest,
} from "../dataPlane/transcriptBlockDetail";

// Runs as three parallel files: this one and the .part2 and .part3 files.
const { it, describeTogether } = partitionTests(3);

vi.mock("../../agent/webview/components/InputArea", () => ({
  InputArea: ({
    allowThinkingToggle,
    availableModels,
    onExecuteBuiltinCommand,
    onExportTranscript,
    onInterject,
    onSelectModel,
    onSend,
    sendAcceptanceScope,
    draftKey,
    onDraftChanged,
    onSetReasoningEffort,
    onSetServiceTier,
    onStop,
    slashCommands,
    submitOnEnter,
    contextMode,
    currentModel,
    reasoningEffort,
    serviceTier,
    injection,
    commandApprovalPolicy,
    approveForMeTitles,
    onSetCommandApprovalPolicy,
  }: {
    commandApprovalPolicy?: string;
    approveForMeTitles?: { on: string; off: string };
    onSetCommandApprovalPolicy?: (policy: string) => void;
    injection?: { type: string; context?: string } | null;
    allowThinkingToggle?: boolean;
    availableModels?: Array<{ id: string; displayName?: string }>;
    onExecuteBuiltinCommand?: (name: string, args: string) => void;
    onExportTranscript?: () => void;
    onInterject?: (text: string, attachments: string[]) => void;
    onSelectModel?: (modelId: string) => void;
    onSend?: (
      text: string,
      attachments: string[],
      displayText?: string,
      slashCommandLabel?: string,
      media?: unknown[],
      skillSelection?: { skillId: string; skillRevision: string },
    ) => Promise<boolean>;
    sendAcceptanceScope?: string;
    draftKey?: string;
    onDraftChanged?: () => void;
    onSetReasoningEffort?: (effort: "none" | "low" | "medium" | "high") => void;
    onSetServiceTier?: (tier: "standard" | "fast" | "ultrafast") => void;
    serviceTier?: string;
    onStop?: () => void;
    slashCommands?: Array<{ name: string }>;
    submitOnEnter?: boolean;
    currentModel?: string;
    reasoningEffort?: string;
    contextMode?: {
      onSubmit: (
        text: string,
        attachments: string[],
        displayText?: string,
        slashCommandLabel?: string,
        media?: unknown[],
      ) => void;
      questionId?: string;
      content?: ComponentChildren;
      actions?: {
        primaryLabel: string;
        onPrimary: (
          text: string,
          attachments: {
            questionId: string;
            paths: string[];
            media: unknown[];
          },
        ) => void;
      };
    } | null;
  }) =>
    h("div", { "data-testid": "mock-input-area" }, [
      h(
        "span",
        { "data-testid": "send-acceptance-scope" },
        sendAcceptanceScope,
      ),
      h("span", { "data-testid": "draft-key" }, draftKey),
      contextMode?.content,
      onDraftChanged
        ? h(
            "button",
            { "data-testid": "trigger-draft-change", onClick: onDraftChanged },
            "Edit draft",
          )
        : null,
      onSetCommandApprovalPolicy
        ? h(
            "button",
            {
              type: "button",
              class: "approve-for-me-toggle",
              "aria-pressed": String(
                commandApprovalPolicy === "approve-for-me",
              ),
              title:
                commandApprovalPolicy === "approve-for-me"
                  ? approveForMeTitles?.on
                  : approveForMeTitles?.off,
              onClick: () =>
                onSetCommandApprovalPolicy(
                  commandApprovalPolicy === "approve-for-me"
                    ? "safe"
                    : "approve-for-me",
                ),
            },
            "Approve for Me toggle",
          )
        : null,
      h("textarea", {
        "data-testid": "continuation-draft",
        value: injection?.context ?? "",
      }),
      h(
        "button",
        {
          "data-testid": "send-continuation-draft",
          onClick: () =>
            onSend?.(
              (screen.getByTestId("continuation-draft") as HTMLTextAreaElement)
                .value,
              [],
            ),
        },
        "Send draft",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-environment",
          onClick: () => onExecuteBuiltinCommand?.("environment", ""),
        },
        "Trigger /environment",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-memory",
          onClick: () => onExecuteBuiltinCommand?.("memory", ""),
        },
        "Trigger /memory",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-mcp",
          onClick: () => onExecuteBuiltinCommand?.("mcp", ""),
        },
        "Trigger /mcp",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-mcp-watches",
          onClick: () => onExecuteBuiltinCommand?.("mcp-watches", ""),
        },
        "Trigger /mcp-watches",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-plugins",
          onClick: () => onExecuteBuiltinCommand?.("plugins", ""),
        },
        "Trigger /plugins",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-mcp-config",
          onClick: () => onExecuteBuiltinCommand?.("mcp-config", ""),
        },
        "Trigger /mcp-config",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-mcp-refresh",
          onClick: () => onExecuteBuiltinCommand?.("mcp-refresh", ""),
        },
        "Trigger /mcp-refresh",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-send",
          onClick: async (event: MouseEvent) => {
            const button = event.currentTarget as HTMLButtonElement;
            button.dataset.accepted = String(await onSend?.("Ship it", []));
          },
        },
        "Trigger send",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-skill-send",
          onClick: () =>
            onSend?.("Review this", [], "/review", "/review", [], {
              skillId: "project/review",
              skillRevision: "sha256:selection-revision",
            }),
        },
        "Trigger skill send",
      ),

      contextMode?.actions
        ? h(
            "button",
            {
              type: "button",
              "data-testid": "trigger-question-primary",
              onClick: () => {
                contextMode.onSubmit("", []);
                contextMode.actions!.onPrimary("", {
                  questionId: contextMode.questionId ?? "",
                  paths: [],
                  media: [],
                });
              },
            },
            contextMode.actions.primaryLabel,
          )
        : null,
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-remember",
          onClick: () =>
            onSend?.(
              "/remember Keep browser answers concise",
              [],
              undefined,
              "/remember",
            ),
        },
        "Trigger /remember",
      ),
      onInterject
        ? h(
            "button",
            {
              type: "button",
              "data-testid": "trigger-interject",
              onClick: () => onInterject("Change course", []),
            },
            "Trigger interject",
          )
        : null,
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-select-model",
          onClick: () => onSelectModel?.(availableModels?.[0]?.id ?? "model-a"),
        },
        "Trigger model",
      ),

      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-stop",
          onClick: () => onStop?.(),
        },
        "Trigger stop",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-export-transcript",
          onClick: () => onExportTranscript?.(),
        },
        "Trigger export",
      ),
      h(
        "button",
        {
          type: "button",
          "data-testid": "trigger-thinking",
          onClick: () => onSetReasoningEffort?.("low"),
        },
        "Trigger thinking",
      ),
      onSetServiceTier
        ? h(
            "button",
            {
              type: "button",
              "data-testid": "trigger-service-tier",
              onClick: () => onSetServiceTier("fast"),
            },
            "Trigger service tier",
          )
        : null,
      h("span", { "data-testid": "service-tier-state" }, serviceTier ?? ""),
      h("span", { "data-testid": "current-model" }, currentModel ?? ""),
      h("span", { "data-testid": "reasoning-effort" }, reasoningEffort ?? ""),
      h(
        "span",
        { "data-testid": "model-count" },
        String(availableModels?.length ?? 0),
      ),
      h(
        "span",
        { "data-testid": "thinking-visible" },
        allowThinkingToggle ? "true" : "false",
      ),
      h(
        "span",
        { "data-testid": "slash-command-count" },
        String(slashCommands?.length ?? 0),
      ),
      h(
        "span",
        { "data-testid": "slash-command-names" },
        slashCommands?.map((command) => command.name).join(",") ?? "",
      ),
      h(
        "span",
        { "data-testid": "submit-on-enter" },
        submitOnEnter ? "true" : "false",
      ),
    ]),
}));

vi.mock("./components/BrowserDiffViewer", () => ({
  BrowserDiffViewer: ({ requestId }: { requestId: string | null }) =>
    h("div", { "data-testid": "browser-diff-viewer" }, requestId ?? "none"),
}));

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function createAgentPluginManagerSnapshot(projectId = "project-1") {
  return {
    schemaVersion: 1 as const,
    registryRevision: 2,
    catalogRevision: 3,
    project: {
      projectId,
      displayName: projectId === "project-2" ? "Second" : "Workspace",
      availability: "available" as const,
    },
    projects: [
      {
        projectId: "project-1",
        displayName: "Workspace",
        availability: "available" as const,
      },
      {
        projectId: "project-2",
        displayName: "Second",
        availability: "available" as const,
      },
    ],
    rows: [
      {
        status: "enabled" as const,
        manifestName:
          projectId === "project-2" ? "second-plugin" : "demo-plugin",
        manifestVersion: "1.0.0",
        enabled: true,
        scope: "project" as const,
        projectId,
        source: {
          kind: "git" as const,
          label: "https://example.com/plugin.git",
          shareability: "shareable" as const,
        },
        currentDigest: "sha256:demo",
        skills: [],
        mcpServers: [],
        hooks: [],
        diagnostics: [],
      },
    ],
    diagnostics: [],
    capabilities: {
      canInstall: false,
      canEnable: false,
      canInspect: true,
      canReinstall: false,
      canRollback: false,
      canUninstall: false,
      canRemoveData: false,
      canEditPolicy: false,
    },
    readOnlyReason: "Manage plugins in VS Code.",
  };
}

function createAskAgentMcpConfigSnapshot() {
  const statusInfos = [
    {
      name: "linear",
      status: "connected",
      toolCount: 1,
      resourceCount: 0,
      promptCount: 0,
      tools: [{ name: "list_issues", description: "List issues" }],
    },
  ];
  return {
    profile: "ask-agent" as const,
    version: 1,
    sources: [
      {
        id: "ask-agent:3",
        profile: "ask-agent" as const,
        scope: "ask-agent-global" as const,
        label: "Ask Agent AgentLink",
        path: "/home/.agentlink/ask-agent/mcp.json",
        exists: true,
        editable: true,
        priority: 3,
      },
    ],
    entries: [
      {
        name: "linear",
        config: { name: "linear", command: "linear-mcp" },
        sourceIds: ["ask-agent:3"],
        editableScopes: ["ask-agent-global" as const],
        preferredEditScope: "ask-agent-global" as const,
        inherited: false,
        hasSecrets: false,
      },
    ],
    statusInfos,
    capabilities: {
      canEditConfig: true,
      canOpenRawConfig: true,
      canReconnect: true,
      canReauthenticate: true,
      canDisable: true,
      canUseProjectConfig: false,
    },
  };
}

type TestSnapshot = {
  ui: {
    approval: null | ApprovalRequest;
    question: null | {
      id: string;
      context: string;
      questions: Array<{
        id: string;
        type: "yes_no" | "text";
        question: string;
        recommended?: string;
      }>;
    };
    questionProgress: null | {
      id: string;
      step: number;
      answers: Record<string, string | string[] | number | boolean | undefined>;
      notes: Record<string, string>;
      origin: string;
    };
    recentEvents: Array<{ type: string; id?: string }>;
    memoryCandidateNudge: null | {
      id: string;
      sessionId: string;
      createdAt: number;
      kind: "preference" | "correction" | "gotcha" | "workflow";
      matchedPhrase: string;
      suggestedScope: "global";
      suggestedTier: "memory";
      title: string;
      rationale: string;
      content: string;
    };
    projectHandoff: null | {
      id: string;
      sessionId: string;
      createdAt: number;
      targetInstanceId: string;
      targetWorkspaceName: string;
      targetWorkspacePath: string;
      mode: string;
      instruction: string;
      status: "pending" | "launching" | "completed" | "cancelled" | "failed";
      error?: string;
    };
    readGrants: Array<{
      id: string;
      createdAt: number;
      rootPath: string;
      label: string;
      kind: "file" | "directory";
      access?: "read" | "commands";
    }>;
    commandPolicy?: {
      approveForMe: boolean;
      rules: Array<{
        id: string;
        pattern: string;
        mode: "prefix" | "exact" | "regex";
        decision: "allow" | "prompt" | "forbidden";
        scope: "session" | "project" | "global";
        root?: string;
        createdAt: number;
      }>;
    };
    mcpStatusInfos: never[];
  };
  session: {
    projects: Array<{
      projectId: string;
      displayName: string;
      availability: "available" | "unavailable";
    }>;
    defaultProjectId: string | null;
    chatWorkspace?: BrowserGatewayChatWorkspaceSummary | null;
    repository: { projectId: string; branch?: string; dirty?: boolean } | null;
    sessions: never[];
    foreground: {
      project: {
        projectId: string;
        displayName: string;
        availability: "available" | "unavailable";
      };
      sessionId: string;
      title: string;
      mode: string;
      model: string;
      status: string;
      streaming: boolean;
      interrupted?: boolean;
      projectedMessages: ChatMessage[];
      statusOverride: string | null;
      thinkingEnabled: boolean;
      reasoningEffort?:
        | "none"
        | "minimal"
        | "low"
        | "medium"
        | "high"
        | "xhigh"
        | "max";
      serviceTier?: "standard" | "fast" | "ultrafast";
      lastInputTokens: number;
      lastOutputTokens: number;
      lastCacheReadTokens: number;
      estimatedTotalUsed: number;
      messageQueue: AppState["messageQueue"];
      questionRequest: TestSnapshot["ui"]["question"];
      detectedQuestion: null;
      todos: TodoItem[];
      debugInfo: Record<string, string | number> | null;
      systemPrompt: string | null;
      loadedInstructions: AppState["loadedInstructions"];
      restoringSession: boolean;
      condenseThreshold: number;
      agentWriteApproval: string;
    };
  };
  background: BgSessionInfo[];
  diffs: Array<{
    requestId: string;
    filePath: string;
    operation: "create" | "modify";
    originalPreview: string;
    proposedPreview: string;
    outsideWorkspace: boolean;
    createdAt: number;
  }>;
  theme: {
    cssVariables: Record<string, string>;
    colorScheme: string;
    themeLabel: string;
    source: string;
  };
  pluginsVersion?: number;
};

function createAskAgentSessionResponse(
  snapshot = createSnapshot(),
  capabilities: Array<{
    capabilityId: string;
    state: string;
    reason?: string;
  }> = [
    {
      capabilityId: "model-auth",
      state: "enabled",
      reason: "Browser gateway has cached openai-codex credentials.",
    },
  ],
): {
  ok: true;
  ownerRegistration: { capabilities: typeof capabilities };
  session: { capabilities: typeof capabilities };
  snapshot: TestSnapshot;
} {
  snapshot.session.foreground.sessionId = "browser-gateway:ask-agent:default";
  snapshot.session.foreground.title = "Ask Agent";
  snapshot.session.foreground.mode = "ask";
  snapshot.session.foreground.model = "gpt-5.3-codex";
  snapshot.session.foreground.statusOverride = null;
  snapshot.session.foreground.reasoningEffort = "low";
  snapshot.session.foreground.thinkingEnabled = true;
  snapshot.session.foreground.projectedMessages = [];
  return {
    ok: true,
    ownerRegistration: { capabilities },
    session: { capabilities },
    snapshot,
  };
}

function createSnapshot(): TestSnapshot {
  return {
    ui: {
      approval: null,
      question: null,
      questionProgress: null,
      recentEvents: [],
      memoryCandidateNudge: null,
      projectHandoff: null,
      readGrants: [],
      mcpStatusInfos: [],
    },
    session: {
      projects: [
        {
          projectId: "project-1",
          displayName: "Workspace",
          availability: "available",
        },
      ],
      defaultProjectId: "project-1",
      repository: null,
      sessions: [],
      foreground: {
        project: {
          projectId: "project-1",
          displayName: "Workspace",
          availability: "available",
        },
        sessionId: "session-1",
        title: "Test Session",
        mode: "code",
        model: "claude-sonnet-4-6",
        status: "idle",
        streaming: false,
        interrupted: false,
        projectedMessages: [],
        statusOverride: null as string | null,
        thinkingEnabled: true,
        lastInputTokens: 0,
        lastOutputTokens: 0,
        lastCacheReadTokens: 0,
        estimatedTotalUsed: 0,
        messageQueue: [],
        questionRequest: null,
        detectedQuestion: null,
        todos: [],
        debugInfo: null as Record<string, string | number> | null,
        systemPrompt: null as string | null,
        loadedInstructions: null,
        restoringSession: false,
        condenseThreshold: 0.8,
        agentWriteApproval: "prompt",
      },
    },
    background: [],
    diffs: [],
    theme: {
      cssVariables: {},
      colorScheme: "dark",
      themeLabel: "Dark",
      source: "vscode-theme-api",
    },
  };
}

function createGroupedSnapshot(): TestSnapshot {
  const snapshot = createSnapshot();
  snapshot.session.foreground.projectedMessages = [
    {
      id: "session-1-message",
      role: "assistant",
      content: "Foreground T1 transcript",
      timestamp: 1,
      blocks: [{ type: "text", text: "Foreground T1 transcript" }],
    },
  ];
  snapshot.session.chatWorkspace = {
    controllerEpoch: "controller-1",
    focusedTabId: "tab-1",
    tabs: [
      {
        tabId: "tab-1",
        displayNumber: 1,
        label: "T1",
        sessionId: "session-1",
        placement: "docked",
        title: "Foreground chat",
        status: "completed",
        busy: false,
      },
      {
        tabId: "tab-2",
        displayNumber: 2,
        label: "T2",
        sessionId: "session-2",
        placement: "popped",
        title: "Detached chat",
        status: "needs_input",
        busy: true,
      },
    ],
  };
  return snapshot;
}

function directSessionDetailResponse(
  ownerSnapshot: TestSnapshot,
  text: string,
): Response {
  const foreground = {
    ...ownerSnapshot.session.foreground,
    sessionId: "session-2",
    title: "Detached chat",
    projectedMessages: [
      {
        id: "session-2-message",
        role: "assistant" as const,
        content: text,
        timestamp: 2,
        blocks: [{ type: "text" as const, text }],
      },
    ],
  };
  return new Response(
    JSON.stringify({
      selection: {
        controllerEpoch: "controller-1",
        tabId: "tab-2",
        sessionId: "session-2",
      },
      session: foreground,
      ui: {
        approval: null,
        question: null,
        questionProgress: null,
        formElicitation: null,
        urlElicitation: null,
      },
      revertRecoveryState: null,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    },
  );
}

function installMatchMediaMock(
  matches: boolean | ((query: string) => boolean) = false,
): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: typeof matches === "function" ? matches(query) : matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

class MockEventSource {
  static instances: MockEventSource[] = [];

  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readonly url: string;

  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  close = vi.fn();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  emit(type: string, value: unknown): void {
    for (const [eventName, listener] of this.addEventListener.mock.calls) {
      if (eventName === type) listener({ data: JSON.stringify(value) });
    }
  }
}

function getInstanceTabs(): HTMLElement[] {
  return within(
    screen.getByRole("tablist", { name: "Instances" }),
  ).getAllByRole("tab");
}

async function selectWorkspaceTab(): Promise<HTMLElement> {
  const workspaceTab = await screen.findByRole("tab", { name: /^Workspace/ });
  fireEvent.click(workspaceTab);
  let selectedWorkspaceTab: HTMLElement | undefined;
  await waitFor(() => {
    selectedWorkspaceTab = getInstanceTabs().find(
      (tab) =>
        !tab.textContent?.includes("Ask Agent") &&
        tab.getAttribute("aria-selected") === "true",
    );
    expect(selectedWorkspaceTab).toBeTruthy();
  });
  return selectedWorkspaceTab!;
}

describeTogether("reconcileAskAgentSessionTarget", () => {
  const target = "browser-gateway:ask-agent:new-chat";
  const helperSnapshot = () => {
    const { snapshot } = createAskAgentSessionResponse();
    snapshot.session.foreground.model = "gpt-6.1-sol";
    snapshot.session.foreground.reasoningEffort = "medium";
    snapshot.session.foreground.projectedMessages = [
      {
        id: "other-chat-message",
        role: "assistant",
        content: "Other chat transcript",
        timestamp: 1,
        blocks: [{ type: "text", text: "Other chat transcript" }],
      },
    ];
    return snapshot;
  };

  it("accepts snapshots for the targeted session unchanged", () => {
    const snapshot = helperSnapshot();
    snapshot.session.foreground.sessionId = target;
    expect(
      reconcileAskAgentSessionTarget(snapshot as never, target, undefined),
    ).toBe(snapshot);
  });

  it("keeps an empty targeted chat the helper no longer knows, adopting the helper's model", () => {
    const reconciled = reconcileAskAgentSessionTarget(
      helperSnapshot() as never,
      target,
      undefined,
    );
    expect(reconciled?.session.foreground).toMatchObject({
      sessionId: target,
      model: "gpt-6.1-sol",
      reasoningEffort: "medium",
      projectedMessages: [],
      streaming: false,
    });
  });

  it("rejects when the helper has a transcript for the targeted session", () => {
    const snapshot = helperSnapshot();
    (snapshot.session.sessions as unknown[]).push({ id: target });
    expect(
      reconcileAskAgentSessionTarget(snapshot as never, target, undefined),
    ).toBeNull();
  });

  it("never replaces a transcript the page already shows for the target", () => {
    const cached = helperSnapshot();
    cached.session.foreground.sessionId = target;
    expect(
      reconcileAskAgentSessionTarget(
        helperSnapshot() as never,
        target,
        cached as never,
      ),
    ).toBeNull();
  });
});

describeTogether("carryAskAgentAccessState", () => {
  it("keeps grants and rules a relay snapshot leaves out, with Approve for Me from the relay policy", () => {
    const previous = createSnapshot() as unknown as GatewaySnapshot;
    previous.ui.readGrants = [
      {
        id: "grant-1",
        createdAt: 1,
        rootPath: "/tmp/p",
        label: "p",
        kind: "directory",
        access: "commands",
      },
    ];
    previous.ui.commandPolicy = {
      approveForMe: false,
      rules: [
        {
          id: "rule-1",
          pattern: "npm test",
          mode: "prefix",
          decision: "allow",
          scope: "global",
        },
      ],
    } as GatewaySnapshot["ui"]["commandPolicy"];
    const relay = structuredClone(previous);
    delete relay.ui.readGrants;
    delete relay.ui.commandPolicy;
    relay.session.foreground = {
      ...relay.session.foreground!,
      commandApprovalPolicy: "approve-for-me",
    };
    const carried = carryAskAgentAccessState(relay, previous);
    expect(carried.ui.readGrants).toEqual(previous.ui.readGrants);
    expect(carried.ui.commandPolicy).toMatchObject({
      approveForMe: true,
      rules: [expect.objectContaining({ id: "rule-1" })],
    });
    // A full helper snapshot is used as is.
    expect(carryAskAgentAccessState(previous, relay)).toBe(previous);
  });
});

describeTogether("detached session detail cache", () => {
  it("does not borrow the focused session's approval for another tab", () => {
    const ownerSnapshot = createGroupedSnapshot();
    ownerSnapshot.ui.approval = {
      kind: "command",
      id: "native-terminal-approval",
      command: "npm test",
      cwd: "/workspace",
      reason: "Run the test suite in the native terminal.",
    };

    const merged = mergeDetachedSessionDetail(
      ownerSnapshot as never,
      {
        selection: {
          controllerEpoch: "controller-1",
          tabId: "tab-2",
          sessionId: "session-2",
        },
        session: {
          ...ownerSnapshot.session.foreground,
          sessionId: "session-2",
          title: "Detached chat",
        },
        ui: {
          approval: null,
          question: null,
          questionProgress: null,
          formElicitation: null,
          urlElicitation: null,
        },
        revertRecoveryState: null,
      } as never,
    );

    // The owner approval belongs to the session VS Code has focused; showing
    // it here would let the user answer it from the wrong tab.
    expect(merged.ui.approval).toBeNull();
    expect(merged.session.foreground?.sessionId).toBe("session-2");
  });

  it("shows the detached tab's own approval", () => {
    const ownerSnapshot = createGroupedSnapshot();
    ownerSnapshot.ui.approval = {
      kind: "command",
      id: "focused-approval",
      command: "npm test",
      cwd: "/workspace",
      reason: "Focused session.",
    };
    const ownApproval = {
      kind: "command",
      id: "detached-approval",
      command: "npm run lint",
      cwd: "/workspace",
      reason: "Detached session.",
    };

    const merged = mergeDetachedSessionDetail(
      ownerSnapshot as never,
      {
        selection: {
          controllerEpoch: "controller-1",
          tabId: "tab-2",
          sessionId: "session-2",
        },
        session: {
          ...ownerSnapshot.session.foreground,
          sessionId: "session-2",
        },
        ui: {
          approval: ownApproval,
          question: null,
          questionProgress: null,
          formElicitation: null,
          urlElicitation: null,
        },
        revertRecoveryState: null,
      } as never,
    );

    expect(merged.ui.approval).toEqual(ownApproval);
  });

  it("caps retained transcripts and evicts the oldest entry", () => {
    const cache = new Map();
    for (let index = 1; index <= 3; index += 1) {
      cacheDetachedSessionDetail(
        cache,
        `instance-1\u0000controller-1\u0000tab-${index}\u0000session-${index}`,
        { selection: { sessionId: `session-${index}` } } as never,
        2,
      );
    }

    expect([...cache.keys()]).toEqual([
      "instance-1\u0000controller-1\u0000tab-2\u0000session-2",
      "instance-1\u0000controller-1\u0000tab-3\u0000session-3",
    ]);
  });

  it("prunes stale controller and session identities for one owner only", () => {
    const cache = new Map([
      [
        "instance-1\u0000controller-old\u0000tab-1\u0000session-old",
        {} as never,
      ],
      [
        "instance-1\u0000controller-new\u0000tab-1\u0000session-new",
        {} as never,
      ],
      [
        "instance-2\u0000controller-old\u0000tab-1\u0000session-other",
        {} as never,
      ],
    ]);
    const workspace: BrowserGatewayChatWorkspaceSummary = {
      controllerEpoch: "controller-new",
      focusedTabId: "tab-1",
      tabs: [
        {
          tabId: "tab-1",
          displayNumber: 1,
          label: "T1",
          sessionId: "session-new",
          placement: "docked",
          status: "completed",
          busy: false,
        },
      ],
    };

    pruneDetachedSessionDetailCache(cache, "instance-1", workspace);

    expect([...cache.keys()]).toEqual([
      "instance-1\u0000controller-new\u0000tab-1\u0000session-new",
      "instance-2\u0000controller-old\u0000tab-1\u0000session-other",
    ]);
  });
});

function installLocalStorageMock(): Map<string, string> {
  const entries = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: vi.fn((key: string) => entries.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        entries.set(key, value);
      }),
      removeItem: vi.fn((key: string) => {
        entries.delete(key);
      }),
      clear: vi.fn(() => {
        entries.clear();
      }),
    },
  });
  return entries;
}

describe("BrowserGatewayApp /mcp behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MockEventSource.instances = [];
    installLocalStorageMock();
    window.sessionStorage.clear();
    installMatchMediaMock(false);
    document.documentElement.removeAttribute("style");

    globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;

    const snapshot = createSnapshot();
    snapshot.session.foreground.debugInfo = { platform: "darwin" };
    snapshot.session.foreground.systemPrompt = "workspace system prompt";
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",

              workspaceName: "Workspace",

              workspacePath: "/workspace",

              url: "http://127.0.0.1:3333",

              status: { kind: "idle", label: "Idle" },
            },

            {
              instanceId: "instance-2",

              workspaceName: "Worker",

              workspacePath: "/worker",

              url: "http://127.0.0.1:3334",

              status: { kind: "working", label: "Working" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ask-agent/send")) {
        const snapshot = createAskAgentSessionResponse().snapshot;
        snapshot.session.foreground.projectedMessages.push(
          {
            id: "ask-agent-user-1",
            role: "user",
            content: "Ship it",
            timestamp: 200,
            blocks: [{ type: "text", text: "Ship it" }],
          },
          {
            id: "ask-agent-assistant-1",
            role: "assistant",
            content:
              "I received your message, but Ask Agent model turns are not connected yet.",
            timestamp: 201,
            blocks: [
              {
                type: "text",
                text: "I received your message, but Ask Agent model turns are not connected yet.",
              },
            ],
          },
        );
        return jsonResponse({ ok: true, snapshot });
      }
      if (url.includes("/api/ui-state")) {
        return jsonResponse(snapshot);
      }
      if (url.includes("/api/plugins/snapshot")) {
        const projectId = new URL(url, "http://localhost").searchParams.get(
          "projectId",
        );
        return jsonResponse(
          createAgentPluginManagerSnapshot(projectId ?? "project-1"),
        );
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({
          commands: [
            {
              name: "mcp",
              description: "Open MCP status",
              source: "builtin",
              builtin: true,
            },
          ],
        });
      }
      if (url.includes("/api/modes")) {
        return jsonResponse({
          modes: [{ slug: "code", name: "Code", icon: "symbol-misc" }],
        });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({
          models: [
            {
              id: "claude-sonnet-4-6",
              displayName: "Claude Sonnet 4.6",
              provider: "anthropic",
              contextWindow: 200000,
              authenticated: true,
            },
          ],
        });
      }
      if (url.includes("/api/sessions")) {
        return jsonResponse({ sessions: [] });
      }
      if (url.includes("/api/debug/refresh")) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/session/new")) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/send")) {
        return jsonResponse({ ok: true });
      }

      return jsonResponse({ error: "not_found" }, 404);
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    delete window.agentlinkDesktopShell;
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.documentElement.removeAttribute("style");
  });

  it("treats an absent product-update owner as empty status without parsing a body", async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    const originalFetch = fetchMock.getMockImplementation()!;
    const emptyStatus = new Response(null, { status: 204 });
    const parseBody = vi.spyOn(emptyStatus, "json");
    fetchMock.mockImplementation((input, init) =>
      String(input).includes("/api/ask-agent/product-updates")
        ? Promise.resolve(emptyStatus)
        : originalFetch(input, init),
    );
    await act(async () => {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "",
          workspaceName: "Ask Agent",
          routeByInstance: true,
        }),
      );
    });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/ask-agent/product-updates",
        expect.objectContaining({ credentials: "same-origin" }),
      ),
    );
    expect(parseBody).not.toHaveBeenCalled();
  });

  it("slows and visibility-gates /api/product-updates polling", async () => {
    vi.useFakeTimers();
    const originalVisibility = Object.getOwnPropertyDescriptor(
      document,
      "visibilityState",
    );
    let visibilityState: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
    try {
      const fetchMock = vi.mocked(globalThis.fetch);
      const originalFetch = fetchMock.getMockImplementation()!;
      let updateCalls = 0;
      fetchMock.mockImplementation((input, init) => {
        if (String(input).includes("/api/ask-agent/product-updates")) {
          updateCalls += 1;
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return originalFetch(input, init);
      });

      await act(async () => {
        render(
          h(BrowserGatewayApp, {
            authToken: "test-token",
            currentInstanceId: "",
            workspaceName: "Ask Agent",
            routeByInstance: true,
          }),
        );
      });

      // Hidden tab: no initial fetch and no background polling even after 10 minutes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000);
      });
      expect(updateCalls).toBe(0);

      // Becoming visible triggers one fetch and arms the 5-minute interval.
      visibilityState = "visible";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await Promise.resolve();
      });
      expect(updateCalls).toBe(1);

      // Must not poll at the old 5s interval or within 4 minutes.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4 * 60_000);
      });
      expect(updateCalls).toBe(1);

      // Polls once at the 5-minute mark.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(updateCalls).toBe(2);

      // Hiding stops the timer: 10 more minutes triggers zero fetches.
      visibilityState = "hidden";
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(10 * 60_000);
      });
      expect(updateCalls).toBe(2);
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState })
          .visibilityState;
      }
      vi.useRealTimers();
    }
  });

  it("forwards expanded Ask Agent tool details through the app's real provider and renderer", async () => {
    const source: TranscriptDisplayBlock = {
      type: "tool_call",
      id: "ask-detail-tool",
      name: "read_file",
      inputJson: '{"path":"distinctive-input.md"}',
      result: "distinctive Ask Agent result",
      complete: true,
    };
    const response = createAskAgentSessionResponse();
    const revision = transcriptBlockContentRevision(source);
    response.snapshot.session.foreground.projectedMessages = [
      {
        id: "ask-detail-message",
        role: "assistant",
        content: "",
        timestamp: 1_000,
        blocks: [
          {
            ...source,
            inputJson: "",
            result: "",
            remoteDetail: {
              messageId: "ask-detail-message",
              contentRevision: revision,
              available: true,
            },
          },
        ],
      },
    ];
    const fetchMock = vi.mocked(globalThis.fetch);
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).includes("/api/ask-agent/session")
        ? Promise.resolve(jsonResponse(response))
        : originalFetch(input, init),
    );
    const requestDetail = vi.fn(async (request: TranscriptBlockDetailRequest) =>
      parseTranscriptBlockDetailResponse(
        encodeTranscriptBlockDetail(request, source),
        request,
      ),
    );
    const originalHook = relayGatewayConnection.useRelayGatewayConnection;
    const hookSpy = vi
      .spyOn(relayGatewayConnection, "useRelayGatewayConnection")
      .mockImplementation((options) => ({
        ...originalHook(options),
        requestBlockDetail: requestDetail,
        blockDetailScopeKey: "helper:ask-owner:generation-1",
      }));
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "",
          workspaceName: "Ask Agent",
          routeByInstance: true,
        }),
      );
      await waitFor(() =>
        expect(
          document.querySelector(".tool-group-header, .tool-call-header"),
        ).not.toBeNull(),
      );
      expect(requestDetail).not.toHaveBeenCalled();
      const group = document.querySelector(".tool-group-header");
      if (group) fireEvent.click(group);
      const header = await waitFor(() => {
        const element = document.querySelector(".tool-call-header");
        expect(element).not.toBeNull();
        return element!;
      });
      fireEvent.click(header);
      await waitFor(() =>
        expect(document.body.textContent).toContain(
          "distinctive Ask Agent result",
        ),
      );
      expect(document.body.textContent).toContain("distinctive-input.md");
      expect(requestDetail).toHaveBeenCalledWith({
        kind: "transcript.block-detail",
        sessionId: "browser-gateway:ask-agent:default",
        messageId: "ask-detail-message",
        blockId: "ask-detail-tool",
        contentRevision: revision,
      });
    } finally {
      cleanup();
      hookSpy.mockRestore();
    }
  });

  it("loads final results through the app's real provider and shared final card", async () => {
    const response = createAskAgentSessionResponse();
    response.snapshot.session.foreground.projectedMessages = [
      {
        id: "final-result-message",
        role: "assistant",
        content: "",
        timestamp: 1_000,
        blocks: [],
        finalMarker: {
          status: "blocked",
          source: "tool",
          summary: "Visible short summary",
        },
        remoteFinalResult: {
          messageId: "final-result-message",
          contentRevision: 44,
        },
      },
    ];
    const fetchMock = vi.mocked(globalThis.fetch);
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).includes("/api/ask-agent/session")
        ? Promise.resolve(jsonResponse(response))
        : originalFetch(input, init),
    );
    const result = {
      type: "verification",
      passed: false,
      summary: "Distinct remote verification",
      logs: ["Full remote log ".repeat(1_000) + "END OF DISTINCTIVE RESULT"],
    } as const;
    const requestDetail = vi.fn(
      async (request: TranscriptBlockDetailRequest) => ({
        request,
        state: "final_result" as const,
        result: { ...result, logs: [...result.logs] },
      }),
    );
    const originalHook = relayGatewayConnection.useRelayGatewayConnection;
    const hookSpy = vi
      .spyOn(relayGatewayConnection, "useRelayGatewayConnection")
      .mockImplementation((options) => ({
        ...originalHook(options),
        requestBlockDetail: requestDetail,
        blockDetailScopeKey: "helper:final-result:generation",
      }));
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "",
          workspaceName: "Ask Agent",
          routeByInstance: true,
        }),
      );
      expect(
        await screen.findByText("Distinct remote verification"),
      ).toBeTruthy();
      expect(screen.getByText("Visible short summary")).toBeTruthy();
      expect(
        document.querySelector(".final-marker-result-log")?.textContent,
      ).toBe(result.logs[0]);
      expect(requestDetail).toHaveBeenCalledWith({
        kind: "transcript.block-detail",
        sessionId: "browser-gateway:ask-agent:default",
        messageId: "final-result-message",
        blockId: BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
        contentRevision: 44,
        resource: { kind: "final-result", index: 0 },
      });
    } finally {
      cleanup();
      hookSpy.mockRestore();
    }
  });

  it("lazily fetches and renders the workspace plugin manager read-only", async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ui-state"),
        ),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/plugins/snapshot"),
      ),
    ).toBe(false);

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByTestId("current-model").textContent).toBe(
        "claude-sonnet-4-6",
      );
    });
    fireEvent.click(screen.getByTestId("trigger-plugins"));

    await screen.findByText("Agent Plugin Manager");
    expect(screen.getByText("demo-plugin 1.0.0")).toBeTruthy();
    expect(document.body.textContent).toContain(
      "Use /plugin list to inspect installs",
    );
    expect(screen.getByText("Manage plugins in VS Code.")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Install" })
        .disabled,
    ).toBe(true);
    const pluginCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/api/plugins/snapshot"),
    );
    expect(pluginCall).toBeDefined();
    const [pluginRequest, pluginInit] = pluginCall!;
    expect(String(pluginRequest)).toContain("projectId=project-1");
    expect(String(pluginRequest)).toContain("instanceId=instance-1");
    const pluginHeaders = pluginInit?.headers as
      | Record<string, string>
      | undefined;
    expect(pluginHeaders?.Authorization).toBe("Bearer test-token");
  });

  it("does not load plugins in projectless Ask Agent", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await screen.findByTestId("trigger-plugins");
    fireEvent.click(screen.getByTestId("trigger-plugins"));
    await screen.findByText(
      "Agent Plugins are unavailable in projectless Ask Agent. Open a VS Code workspace session to inspect them.",
    );
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(([input]) =>
          String(input).includes("/api/plugins/snapshot"),
        ),
    ).toBe(false);
  });

  it("ignores stale plugin project responses and accepts panel project selection", async () => {
    const fallbackFetch = globalThis.fetch;
    let resolveProjectOne: ((response: Response) => void) | undefined;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (
          url.includes("/api/plugins/snapshot") &&
          url.includes("projectId=project-1")
        ) {
          return new Promise<Response>((resolve) => {
            resolveProjectOne = resolve;
          });
        }
        if (
          url.includes("/api/plugins/snapshot") &&
          url.includes("projectId=project-2")
        ) {
          return jsonResponse(createAgentPluginManagerSnapshot("project-2"));
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByTestId("current-model").textContent).toBe(
        "claude-sonnet-4-6",
      );
    });
    fireEvent.click(await screen.findByTestId("trigger-plugins"));
    await waitFor(() => expect(resolveProjectOne).toBeTypeOf("function"));
    await act(async () => {
      resolveProjectOne!(jsonResponse(createAgentPluginManagerSnapshot()));
    });
    await screen.findByText("demo-plugin 1.0.0");

    fireEvent.input(screen.getByLabelText("Agent Plugin project"), {
      target: { value: "project-2" },
    });
    await screen.findByText("second-plugin 1.0.0");

    const projectTwoFetchCount = vi
      .mocked(globalThis.fetch)
      .mock.calls.filter(([input]) =>
        String(input).includes("projectId=project-2"),
      ).length;
    const invalidatedSnapshot = createSnapshot();
    invalidatedSnapshot.pluginsVersion = 1;
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", invalidatedSnapshot);
    });
    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.filter(([input]) =>
            String(input).includes("projectId=project-2"),
          ).length,
      ).toBe(projectTwoFetchCount + 1);
    });
    expect(screen.getByText("second-plugin 1.0.0")).toBeTruthy();
  });

  it("refetches an open plugin panel when pluginsVersion changes", async () => {
    const snapshot = createSnapshot();
    snapshot.pluginsVersion = 1;
    const fallbackFetch = globalThis.fetch;
    let currentSnapshot = snapshot;
    let pluginFetches = 0;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) return jsonResponse(currentSnapshot);
        if (url.includes("/api/plugins/snapshot")) {
          pluginFetches += 1;
          return jsonResponse(createAgentPluginManagerSnapshot());
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByTestId("current-model").textContent).toBe(
        "claude-sonnet-4-6",
      );
    });
    fireEvent.click(await screen.findByTestId("trigger-plugins"));
    await waitFor(() => expect(pluginFetches).toBe(1));

    currentSnapshot = { ...snapshot, pluginsVersion: 2 };
    await act(async () => {
      const source = MockEventSource.instances[0];
      source?.emit("snapshot", currentSnapshot);
    });
    await waitFor(() => expect(pluginFetches).toBe(2));
  });

  it("restores a completed Ask Agent response after switching tabs mid-turn", async () => {
    const fallbackFetch = globalThis.fetch;
    let resolveAskAgentSend: ((response: Response) => void) | undefined;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/relay/subscription")) {
          const request = JSON.parse(String(init?.body)) as {
            browserConnectionId: string;
            ownerId: string;
            ownerGenerationId: string;
          };
          return jsonResponse(
            {
              ok: true,
              protocolVersion: "1",
              helperGenerationId: "helper-1",
              browserConnectionId: request.browserConnectionId,
              subscriptionId: `subscription-${request.ownerId}`,
              ownerId: request.ownerId,
              ownerGenerationId: request.ownerGenerationId,
            },
            202,
          );
        }
        if (url.includes("/api/ask-agent/send")) {
          return new Promise<Response>((resolve) => {
            resolveAskAgentSend = resolve;
          });
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "on",
      }),
    );

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0]!;
    await act(async () => {
      source.emit("hello", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        browserConnectionId: "connection-1",
        csrfNonce: "nonce-1",
        emittedAt: 1,
      });
      source.emit("catalog", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        emittedAt: 1,
        owners: [
          {
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
            ownerGenerationId: "ask-generation",
            ownerKind: "browser-gateway",
            displayName: "Ask Agent",
            scope: {
              kind: "projectless",
              scopeId: "ask-agent",
              displayName: "Ask Agent",
            },
            status: "connected",
            capabilities: [],
            lastHeartbeatAt: 1,
          },
        ],
      });
    });
    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            String(input).includes("/api/relay/subscription"),
          ),
      ).toBe(true);
    });
    await act(async () => {
      source.emit("checkpoint", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        subscriptionId: `subscription-${BROWSER_GATEWAY_ASK_AGENT_OWNER_ID}`,
        ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
        ownerGenerationId: "ask-generation",
        record: {
          kind: "checkpoint",
          relaySequence: 1,
          ownerSequence: 1,
          checkpoint: {
            protocolVersion: "1",
            helperGenerationId: "helper-1",
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
            ownerGenerationId: "ask-generation",
            checkpointId: "checkpoint-ask-agent-tab-switch",
            checkpointSequence: 1,
            emittedAt: 2,
            foreground: {
              sessionId: "browser-gateway:ask-agent:default",
              title: "Ask Agent",
              mode: "ask",
              model: "gpt-5.3-codex",
              status: "idle",
              streaming: false,
            },
            catalog: {
              projects: [],
              sessions: [
                {
                  sessionId: "browser-gateway:ask-agent:default",
                  projectId: null,
                  title: "Ask Agent",
                  mode: "ask",
                  model: "gpt-5.3-codex",
                  messageCount: 0,
                  createdAt: 1,
                  updatedAt: 2,
                },
              ],
              defaultProjectId: null,
              foregroundSessionId: "browser-gateway:ask-agent:default",
            },
            transcript: {
              messages: [],
              earlierCursor: null,
              hasEarlier: false,
            },
            ui: {
              interaction: null,
              queue: [],
              todos: [],
              operations: [],
            },
            background: [],
            fleet: [],
            diffs: [],
            repository: null,
            theme: {
              revision: "theme-ask-agent",
              colorScheme: "dark",
              variables: [],
            },
            modelCatalogRevision: "models-ask-agent",
            capabilities: [],
          },
        },
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("Loading Ask Agent session…")).toBeNull();
    });

    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => expect(resolveAskAgentSend).toBeTypeOf("function"));
    await selectWorkspaceTab();

    const completed = createAskAgentSessionResponse().snapshot;
    completed.session.foreground.projectedMessages = [
      {
        id: "ask-agent-user-tab-switch",
        role: "user",
        content: "Ship it",
        timestamp: 200,
        blocks: [{ type: "text", text: "Ship it" }],
      },
      {
        id: "ask-agent-assistant-tab-switch",
        role: "assistant",
        content: "Completed while Workspace was selected.",
        timestamp: 201,
        blocks: [
          { type: "text", text: "Completed while Workspace was selected." },
        ],
      },
    ];
    await act(async () => {
      resolveAskAgentSend?.(jsonResponse({ ok: true, snapshot: completed }));
    });

    fireEvent.click(screen.getByRole("tab", { name: /Ask Agent/ }));
    await screen.findByText("Completed while Workspace was selected.");
    expect(screen.queryByText("Responding…")).toBeNull();
  });

  it("offers notifications once, then keeps configuration behind browser settings", async () => {
    const notification = {
      permission: "default",
      requestPermission: vi.fn(async () => "denied" as NotificationPermission),
    };
    Object.defineProperty(globalThis, "Notification", {
      configurable: true,
      value: notification,
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    expect(
      await screen.findByText("Stay informed while AgentLink works"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(
      screen.queryByText("Stay informed while AgentLink works"),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Open browser settings" }),
    );
    expect(
      await screen.findByRole("dialog", { name: "Browser settings" }),
    ).toBeTruthy();
    expect(
      (
        screen.getByRole("combobox", {
          name: "Browser notification preference",
        }) as HTMLSelectElement
      ).value,
    ).toBe("off");
  });

  it("synchronizes notification preferences changed by another mounted gateway document", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        browserShell: true,
      }),
    );
    await screen.findByRole("heading", { name: "What can I help you with?" });
    fireEvent.click(
      screen.getByRole("button", { name: "Open browser settings" }),
    );
    window.localStorage.setItem(
      "agentlink.browserGateway.notifications.v1",
      "all",
    );
    fireEvent(window, new Event("storage"));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("combobox", {
            name: "Browser notification preference",
          }) as HTMLSelectElement
        ).value,
      ).toBe("all"),
    );
    window.localStorage.setItem(
      "agentlink.browserGateway.notifications.v1",
      "off",
    );
    fireEvent(window, new Event("storage"));
    await waitFor(() =>
      expect(
        (
          screen.getByRole("combobox", {
            name: "Browser notification preference",
          }) as HTMLSelectElement
        ).value,
      ).toBe("off"),
    );
  });

  it("offers notification settings on insecure first visits without requesting permission", async () => {
    Object.defineProperty(window, "isSecureContext", {
      configurable: true,
      value: false,
    });
    const notification = {
      permission: "default",
      requestPermission: vi.fn(async () => "granted" as NotificationPermission),
    };
    Object.defineProperty(globalThis, "Notification", {
      configurable: true,
      value: notification,
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    expect(
      await screen.findByText("Stay informed while AgentLink works"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Browser notifications need HTTPS or a localhost gateway URL. You can still review the setting now.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review settings" }));
    expect(
      await screen.findByRole("dialog", { name: "Browser settings" }),
    ).toBeTruthy();
    expect(notification.requestPermission).not.toHaveBeenCalled();
  });

  it("reveals a new workspace watch after dismissal, but keeps routine updates hidden", async () => {
    const next = createGroupedSnapshot();
    const fallbackFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input, init) =>
      String(input).includes("/api/ui-state")
        ? jsonResponse(next)
        : fallbackFetch(input, init),
    );
    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await waitFor(() =>
      expect(screen.getByTestId("current-model").textContent).toBe(
        "claude-sonnet-4-6",
      ),
    );
    fireEvent.click(screen.getByTestId("trigger-mcp-watches"));
    fireEvent.click(
      screen.getByRole("button", { name: "Hide resource watches" }),
    );
    const handle = screen.getByRole("separator", {
      name: "Resize Chat Activity Shelf",
    });
    vi.spyOn(handle.parentElement!, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 588, 400, 12),
    );
    vi.spyOn(
      document.querySelector(".chat-messages")!,
      "getBoundingClientRect",
    ).mockReturnValue(new DOMRect(0, 100, 400, 488));
    fireEvent.keyDown(handle, { key: "Home" });
    const source = MockEventSource.instances.find(
      (entry) =>
        entry.url.includes("instance-1") &&
        entry.addEventListener.mock.calls.some(([name]) => name === "snapshot"),
    );
    expect(
      source,
      MockEventSource.instances.map((entry) => entry.url).join("\n"),
    ).toBeTruthy();
    const watch = {
      server: "comms",
      uri: "comms://inbox/one",
      mode: "wake",
      paused: false,
      pending: false,
    };
    Object.assign(next.session.foreground, { mcpResourceWatches: [watch] });
    next.ui.approval = {
      id: "watch-consent",
      kind: "mcp",
      toolOrigin: "mcp-resource",
      command: "Watch comms inbox",
      mcpChoices: [
        { label: "Deliver and wake", value: "wake" },
        { label: "Deny", value: "deny" },
      ],
    };
    await act(async () => {
      source!.emit("snapshot", next);
    });
    expect(
      screen.queryByRole("region", { name: "MCP resource watches" }),
    ).toBeNull();
    const approve = screen.getByRole("button", { name: "Deliver and wake" });
    approve.focus();
    await act(async () => {
      source!.emit("snapshot", next);
    });
    expect(document.activeElement).toBe(approve);
    watch.pending = true;
    await act(async () => {
      source!.emit("snapshot", next);
    });
    const blockedIndicator = (await screen.findByRole("button", {
      name: "1 MCP update available",
    })) as HTMLButtonElement;
    expect(blockedIndicator.disabled).toBe(true);
    fireEvent.click(blockedIndicator);
    expect(document.activeElement).toBe(approve);
    expect(
      screen.queryByRole("region", { name: "MCP resource watches" }),
    ).toBeNull();
    watch.pending = false;
    next.ui.approval = null;
    await act(async () => {
      source!.emit("snapshot", next);
    });
    expect(
      await screen.findByRole("region", { name: "MCP resource watches" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        Number.parseFloat((handle.parentElement as HTMLElement).style.height),
      ).toBeGreaterThanOrEqual(220),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Hide resource watches" }),
    );
    fireEvent.keyDown(handle, { key: "Home" });
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockClear();
    watch.mode = "notify";
    watch.pending = true;
    await act(async () => {
      source!.emit("snapshot", next);
    });
    expect(
      screen.queryByRole("region", { name: "MCP resource watches" }),
    ).toBeNull();
    const indicator = await screen.findByRole("button", {
      name: "1 MCP update available",
    });
    const shelf = handle.parentElement as HTMLElement;
    expect(shelf.contains(indicator)).toBe(false);
    expect(shelf.style.height).toBe("12px");
    fireEvent.click(indicator);
    expect(
      screen.getByRole("region", { name: "MCP resource watches" }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(Number.parseFloat(shelf.style.height)).toBeGreaterThanOrEqual(220),
    );
    fireEvent.click(screen.getByTestId("trigger-environment"));
    expect(await screen.findByText("Environment")).toBeTruthy();
    const panel = screen.getByRole("region", { name: "MCP resource watches" });
    const scroll = vi.fn();
    panel.scrollIntoView = scroll;
    fireEvent.keyDown(handle, { key: "Home" });
    fireEvent.click(indicator);
    await waitFor(() =>
      expect(Number.parseFloat(shelf.style.height)).toBeGreaterThanOrEqual(320),
    );
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    watch.pending = false;
    await act(async () => {
      source!.emit("snapshot", next);
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: /MCP update.*available/ }),
      ).toBeNull(),
    );
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          init?.method === "POST" &&
          /\/api\/(mcp\/resource-watch|message)/.test(String(input)),
      ),
    ).toBe(false);
  });

  it("opens, hides and reopens resource-watch controls locally without requesting permission or sending a turn", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockClear();
    fireEvent.click(await screen.findByTestId("trigger-mcp-watches"));
    expect(
      await screen.findByText("No resource watches in this chat."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Hide resource watches" }),
    );
    expect(
      screen.queryByRole("region", { name: "MCP resource watches" }),
    ).toBeNull();
    fireEvent.click(screen.getByTestId("trigger-mcp-watches"));
    expect(
      screen.getByRole("region", { name: "MCP resource watches" }),
    ).toBeTruthy();
    expect(
      fetchMock.mock.calls.some(
        ([input, init]) =>
          init?.method === "POST" &&
          /\/api\/(mcp\/resource-watch|message)/.test(String(input)),
      ),
    ).toBe(false);
  });

  it("opens workspace environment details in the Activity Shelf", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    expect(screen.queryByText("workspace system prompt")).toBeNull();
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockClear();

    fireEvent.click(await screen.findByTestId("trigger-environment"));
    expect(await screen.findByText("Environment")).toBeTruthy();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/api/debug/refresh") &&
            init?.method === "POST",
        ),
      ).toBe(true),
    );
    expect(screen.getByText("platform")).toBeTruthy();

    fireEvent.click(screen.getByText("System Prompt"));
    expect(screen.getByText("workspace system prompt")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close Environment" }));
    expect(screen.queryByText("Environment")).toBeNull();
  });

  it("renders a sent browser user message before the send request completes", async () => {
    let resolveSend: ((response: Response) => void) | undefined;
    const fallbackFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/ask-agent/send")) {
          return new Promise<Response>((resolve) => {
            resolveSend = resolve;
          });
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await screen.findByText("Ask Agent");
    fireEvent.click(await screen.findByTestId("trigger-send"));

    expect(await screen.findByText("Ship it")).toBeTruthy();
    expect(screen.queryByText("Remote")).toBeNull();
    expect(screen.getByTestId("send-acceptance-scope").textContent).toBe(
      "browser-gateway:ask-agent:default",
    );
    expect(resolveSend).toBeTypeOf("function");
    const sendCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/api/ask-agent/send"),
    );
    expect(JSON.parse(String(sendCall?.[1]?.body))).toMatchObject({
      acknowledge: true,
      sessionId: expect.any(String),
      id: expect.any(String),
    });
    await act(async () => resolveSend?.(jsonResponse({ ok: true })));
  });

  it("retries an unconfirmed Ask Agent draft with the same id rather than duplicating it", async () => {
    const fallbackFetch = globalThis.fetch;
    const sendBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/api/ask-agent/send")) {
        sendBodies.push(JSON.parse(String(init?.body)));
        if (sendBodies.length <= 2) throw new TypeError("connection lost");
        return jsonResponse({ ok: true });
      }
      return fallbackFetch(input, init);
    });
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await screen.findByText("Ask Agent");
    fireEvent.click(await screen.findByTestId("trigger-send"));
    await screen.findByText(
      "Delivery not confirmed. Retry this message to check again without sending it twice.",
    );
    expect(sendBodies).toHaveLength(2);
    expect(sendBodies[1]).toEqual(sendBodies[0]);
    expect(screen.queryByText("Ship it")).toBeNull();
    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => expect(sendBodies).toHaveLength(3));
    expect(sendBodies[2]).toEqual(sendBodies[0]);
    expect(await screen.findByText("Ship it")).toBeTruthy();
    expect(screen.queryByText("Remote")).toBeNull();
  });

  it("accepts a late queue confirmation after both send responses are lost", async () => {
    const fallbackFetch = globalThis.fetch;
    let id = "";
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/api/ask-agent/send")) {
        id = JSON.parse(String(init?.body)).id;
        throw new TypeError("connection lost");
      }
      return fallbackFetch(input, init);
    });
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );
    await screen.findByText("Ask Agent");
    const button = await screen.findByTestId("trigger-send");
    fireEvent.click(button);
    const warning = await screen.findByText(/Delivery not confirmed\. Retry/);
    const snapshot = createAskAgentSessionResponse().snapshot;
    const queued = { id: "different", text: "Ship it", timestamp: 1 };
    Object.assign(snapshot.session.foreground, { messageQueue: [queued] });
    await act(async () =>
      MockEventSource.instances[0].emit("snapshot", snapshot),
    );
    expect(button.dataset.accepted).toBeUndefined();
    expect(warning.isConnected).toBe(true);
    queued.id = id;
    await act(async () =>
      MockEventSource.instances[0].emit("snapshot", snapshot),
    );
    await waitFor(() => expect(button.dataset.accepted).toBe("true"));
    expect(warning.isConnected).toBe(false);
  });

  it("releases an unconfirmed id when the composer draft changes", async () => {
    const fallbackFetch = globalThis.fetch;
    const ids: string[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/api/ask-agent/send")) {
        ids.push(JSON.parse(String(init?.body)).id);
        if (ids.length <= 2) throw new TypeError("connection lost");
        return jsonResponse({ ok: true });
      }
      return fallbackFetch(input, init);
    });
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await screen.findByText("Ask Agent");
    fireEvent.click(await screen.findByTestId("trigger-send"));
    await screen.findByText(
      "Delivery not confirmed. Retry this message to check again without sending it twice.",
    );
    expect(ids[1]).toBe(ids[0]);
    fireEvent.click(screen.getByTestId("trigger-draft-change"));
    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => expect(ids).toHaveLength(3));
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("does not roll completed streamed progress back to a delayed acknowledgement", async () => {
    const fallbackFetch = globalThis.fetch;
    let resolveSend!: (response: Response) => void;
    let messageId = "";
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/api/ask-agent/send")) {
        messageId = JSON.parse(String(init?.body)).id;
        return new Promise<Response>((resolve) => {
          resolveSend = resolve;
        });
      }
      return fallbackFetch(input, init);
    });
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );
    await screen.findByText("Ask Agent");
    fireEvent.click(await screen.findByTestId("trigger-send"));
    await waitFor(() => expect(messageId).not.toBe(""));
    const completed = createAskAgentSessionResponse().snapshot;
    completed.session.foreground.projectedMessages = [
      {
        id: messageId,
        role: "user",
        content: "Ship it",
        timestamp: 1,
        blocks: [{ type: "text", text: "Ship it" }],
      },
      {
        id: "answer",
        role: "assistant",
        content: "Completed research",
        timestamp: 2,
        blocks: [{ type: "text", text: "Completed research" }],
      },
    ];
    await act(async () =>
      MockEventSource.instances[0].emit("snapshot", completed),
    );
    expect(await screen.findByText("Completed research")).toBeTruthy();
    expect(screen.getByTestId("trigger-send").dataset.accepted).toBe("true");
    const accepted = structuredClone(completed);
    accepted.session.foreground.streaming = true;
    accepted.session.foreground.projectedMessages.pop();
    await act(async () =>
      resolveSend(jsonResponse({ ok: true, snapshot: accepted })),
    );
    expect(screen.getByText("Completed research")).toBeTruthy();
  });

  it("keeps the Remote badge for pending messages sent to VS Code", async () => {
    const snapshot = createSnapshot();
    const fallbackFetch = globalThis.fetch;
    let resolveSend!: (response: Response) => void;
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes("/api/ui-state"))
        return jsonResponse(snapshot);
      if (String(input).includes("/api/send")) {
        return new Promise<Response>((resolve) => {
          resolveSend = resolve;
        });
      }
      return fallbackFetch(input, init);
    });
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await waitFor(() =>
      expect(screen.getByTestId("current-model").textContent).toBe(
        snapshot.session.foreground.model,
      ),
    );
    fireEvent.click(await screen.findByTestId("trigger-send"));
    expect(await screen.findByText("Ship it")).toBeTruthy();
    expect(screen.getByText("Remote")).toBeTruthy();
    await act(async () => resolveSend(jsonResponse({ ok: true })));
  });

  it("sends explicit skill selections through the workspace endpoint", async () => {
    const snapshot = createSnapshot();
    let sendBody: Record<string, unknown> | undefined;
    const fallbackFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
        if (url.includes("/api/send")) {
          sendBody = JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >;
          return jsonResponse({ ok: true });
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() =>
      expect(screen.getByTestId("current-model").textContent).toBe(
        snapshot.session.foreground.model,
      ),
    );
    fireEvent.click(await screen.findByTestId("trigger-skill-send"));
    await waitFor(() => expect(sendBody).toBeDefined());
    expect(sendBody).toMatchObject({
      text: "Review this",
      skillSelection: {
        skillId: "project/review",
        skillRevision: "sha256:selection-revision",
      },
    });
  });

  it("keeps an interrupted workspace session visible when resume is rejected", async () => {
    const interruptedSnapshot = createSnapshot();
    interruptedSnapshot.session.foreground.interrupted = true;
    const fallbackFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) {
          return jsonResponse(interruptedSnapshot);
        }
        if (url.includes("/api/resume")) {
          return jsonResponse({ ok: false, error: "resume_not_started" }, 409);
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    expect(await screen.findByText("Session interrupted")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));

    expect(
      await screen.findByText("Resume failed: resume_not_started"),
    ).toBeTruthy();
    expect(screen.getByText("Session interrupted")).toBeTruthy();
  });

  it("retries a workspace turn without sending a synthetic user message", async () => {
    const errorSnapshot = createSnapshot();
    errorSnapshot.session.foreground.projectedMessages = [
      {
        id: "workspace-user-error",
        role: "user",
        content: "Run the command",
        timestamp: 1,
        blocks: [{ type: "text", text: "Run the command" }],
      },
      {
        id: "workspace-assistant-error",
        role: "assistant",
        content: "",
        timestamp: 2,
        blocks: [],
        error: {
          message: "Provider overloaded",
          retryable: true,
          code: "provider_overloaded",
        },
      },
    ];
    const fallbackFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) return jsonResponse(errorSnapshot);
        if (url.includes("/api/retry")) return jsonResponse({ ok: true }, 202);
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByText("Retry"));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([input]) =>
        String(input).includes("/api/retry?instanceId=instance-1"),
      );
      expect(call).toBeDefined();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        sessionId: "session-1",
        projectId: "project-1",
      });
    });
    expect(
      fetchMock.mock.calls.some(([input, init]) => {
        if (!String(input).includes("/api/send")) return false;
        const body = JSON.parse(String((init as RequestInit).body ?? "{}")) as {
          text?: string;
        };
        return body.text === "Retry the last step.";
      }),
    ).toBe(false);
    expect(screen.queryByText("Retry the last step.")).toBeNull();
  });

  it("renders and safely resumes an interrupted workspace session", async () => {
    const interruptedSnapshot = createSnapshot();
    interruptedSnapshot.session.foreground.interrupted = true;
    const fallbackFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) {
          return jsonResponse(interruptedSnapshot);
        }
        if (url.includes("/api/resume")) {
          return jsonResponse({ ok: true }, 202);
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    expect(await screen.findByText("Session interrupted")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([input]) =>
        String(input).includes("/api/resume?instanceId=instance-1"),
      );
      expect(call).toBeDefined();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        sessionId: "session-1",
      });
    });
    await waitFor(() => {
      expect(screen.queryByText("Session interrupted")).toBeNull();
    });
  });

  for (const dataPlaneMode of ["on", "off"] as const) {
    it(`reloads once when helper authentication expires in ${dataPlaneMode} mode`, async () => {
      vi.useFakeTimers();
      const legacyFetch = globalThis.fetch;
      const reloadPage = vi.fn();
      globalThis.fetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).includes("/api/instances")) {
            return jsonResponse({ error: "unauthorized" }, 401);
          }
          return legacyFetch(input, init);
        },
      ) as unknown as typeof fetch;

      try {
        render(
          h(BrowserGatewayApp, {
            authToken: "test-token",
            currentInstanceId: "instance-1",
            workspaceName: "Workspace",
            routeByInstance: true,
            dataPlaneMode,
            reloadPage,
          }),
        );

        await act(async () => {
          await vi.advanceTimersByTimeAsync(15_000);
        });

        expect(reloadPage).toHaveBeenCalledTimes(1);
        expect(
          vi
            .mocked(globalThis.fetch)
            .mock.calls.filter(([input]) =>
              String(input).includes("/api/instances"),
            ).length,
        ).toBeGreaterThan(1);
      } finally {
        cleanup();
        vi.useRealTimers();
      }
    });
  }

  it("keeps standalone desktop Ask Agent on its live collision-safe desktop owner", async () => {
    const desktopOwnerId = "agentlink-desktop~generation";
    const updatedDesktopOwnerId = "agentlink-desktop~updated";
    let updateDesktopOwner: ((ownerId: string) => void) | undefined;
    window.agentlinkDesktopShell = {
      askAgentOwnerId: desktopOwnerId,
      onAskAgentOwnerIdChanged: (listener) => {
        updateDesktopOwner = listener;
        return () => {
          updateDesktopOwner = undefined;
        };
      },
      setRemoteLayout: vi.fn(),
      retryRemote: vi.fn(),
      onRemoteState: () => () => {},
    };
    const initialResponse = createAskAgentSessionResponse();
    initialResponse.snapshot.session.foreground.projectedMessages = [
      {
        id: "desktop-user-error",
        role: "user",
        content: "Retry me",
        timestamp: 1,
        blocks: [{ type: "text", text: "Retry me" }],
      },
      {
        id: "desktop-assistant-error",
        role: "assistant",
        content: "",
        timestamp: 2,
        blocks: [],
        error: {
          message: "Provider unavailable",
          retryable: true,
          code: "model_error",
        },
      },
    ];
    const fallbackFetch = globalThis.fetch;
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/ask-agent/session") {
          return jsonResponse(initialResponse);
        }
        if (
          url === "/api/ask-agent/model" ||
          url === "/api/ask-agent/send" ||
          url === "/api/ask-agent/retry"
        ) {
          return jsonResponse({
            ok: true,
            snapshot: createAskAgentSessionResponse().snapshot,
          });
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input) ===
            `/api/ask-agent/models?instanceId=${encodeURIComponent(desktopOwnerId)}`,
        ),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/models?instanceId=instance-1"),
      ),
    ).toBe(false);

    act(() => updateDesktopOwner?.(updatedDesktopOwnerId));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input) ===
            `/api/ask-agent/models?instanceId=${encodeURIComponent(updatedDesktopOwnerId)}`,
        ),
      ).toBe(true);
    });
    const updatedCatalogCalls = () =>
      fetchMock.mock.calls.filter(
        ([input]) =>
          String(input) ===
          `/api/ask-agent/models?instanceId=${encodeURIComponent(updatedDesktopOwnerId)}`,
      ).length;
    const callsBeforeCredentialRecovery = updatedCatalogCalls();
    act(() => updateDesktopOwner?.(updatedDesktopOwnerId));
    await waitFor(() => {
      expect(updatedCatalogCalls()).toBeGreaterThan(
        callsBeforeCredentialRecovery,
      );
    });

    fireEvent.click(await screen.findByText("Retry"));
    await waitFor(() => {
      const retryCall = fetchMock.mock.calls.find(
        ([input]) => String(input) === "/api/ask-agent/retry",
      );
      expect(retryCall).toBeTruthy();
      expect(JSON.parse(String(retryCall?.[1]?.body))).toMatchObject({
        instanceId: updatedDesktopOwnerId,
      });
    });

    fireEvent.click(screen.getByTestId("trigger-select-model"));
    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      const modelCall = fetchMock.mock.calls.find(
        ([input]) => String(input) === "/api/ask-agent/model",
      );
      const sendCall = fetchMock.mock.calls.find(
        ([input]) => String(input) === "/api/ask-agent/send",
      );
      expect(modelCall).toBeTruthy();
      expect(sendCall).toBeTruthy();
      expect(JSON.parse(String(modelCall?.[1]?.body))).toMatchObject({
        instanceId: updatedDesktopOwnerId,
      });
      expect(JSON.parse(String(sendCall?.[1]?.body))).toMatchObject({
        instanceId: updatedDesktopOwnerId,
      });
    });
  });

  it("associates Browser Ask Agent model and send requests with the current VS Code instance", async () => {
    let resolveModelSelection!: () => void;
    let failModelSelection = false;
    const modelSelectionGate = new Promise<void>((resolve) => {
      resolveModelSelection = resolve;
    });
    const legacyFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ask-agent/models?instanceId=instance-1")) {
          return jsonResponse({
            models: [
              {
                id: "moonshotai/kimi-k2",
                displayName: "Kimi K2",
                provider: "openai-compatible:openrouter-moonshotai-kimi-k3",
                contextWindow: 262_144,
                authenticated: true,
              },
            ],
            source: "cached",
            publishedByOwnerId: "workspace-owner",
            publishedAt: 1,
            modelCount: 1,
          });
        }
        if (url.includes("/api/relay/subscription")) {
          const request = JSON.parse(String(init?.body)) as {
            browserConnectionId: string;
            ownerId: string;
            ownerGenerationId: string;
          };
          return jsonResponse(
            {
              ok: true,
              protocolVersion: "1",
              helperGenerationId: "helper-1",
              browserConnectionId: request.browserConnectionId,
              subscriptionId: `subscription-${request.ownerId}`,
              ownerId: request.ownerId,
              ownerGenerationId: request.ownerGenerationId,
            },
            202,
          );
        }
        if (url === "/api/ask-agent/model") {
          await modelSelectionGate;
          if (failModelSelection) {
            return jsonResponse({ error: "invalid_model" }, 400);
          }
          const snapshot = createAskAgentSessionResponse().snapshot;
          delete (snapshot.session.foreground as { project?: ProjectInfo })
            .project;
          delete (snapshot.session as { projects?: ProjectInfo[] }).projects;
          snapshot.session.foreground.model = "moonshotai/kimi-k2";
          return jsonResponse({ ok: true, snapshot });
        }
        if (url === "/api/ask-agent/sessions") {
          return jsonResponse({
            sessions: [
              {
                id: "browser-gateway:ask-agent:saved",
                mode: "ask",
                model: "gpt-5.3-codex",
                title: "Saved relay Ask Agent chat",
                messageCount: 2,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                createdAt: 100,
                lastActiveAt: 200,
              },
            ],
          });
        }
        if (url === "/api/ask-agent/session/load") {
          const snapshot = createAskAgentSessionResponse().snapshot;
          snapshot.session.foreground.sessionId =
            "browser-gateway:ask-agent:saved";
          snapshot.session.foreground.projectedMessages = [
            {
              id: "saved-relay-message",
              role: "assistant",
              content: "Selected relay history transcript",
              timestamp: 200,
              blocks: [
                { type: "text", text: "Selected relay history transcript" },
              ],
            },
          ];
          return jsonResponse({ ok: true, snapshot });
        }
        return legacyFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "on",
      }),
    );

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0]!;
    await act(async () => {
      source.emit("hello", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        browserConnectionId: "connection-1",
        csrfNonce: "nonce-1",
        emittedAt: 1,
      });
      source.emit("catalog", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        emittedAt: 1,
        owners: [
          {
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
            ownerGenerationId: "ask-generation",
            ownerKind: "browser-gateway",
            displayName: "Ask Agent",
            scope: {
              kind: "projectless",
              scopeId: "ask-agent",
              displayName: "Ask Agent",
            },
            status: "connected",
            capabilities: [],
            lastHeartbeatAt: 1,
          },
          {
            ownerId: "workspace-owner",
            ownerGenerationId: "workspace-generation",
            ownerKind: "vscode",
            displayName: "Workspace",
            instanceId: "instance-1",
            scope: {
              kind: "workspace",
              workspaceId: "workspace-1",
              displayName: "Workspace",
            },
            status: "connected",
            capabilities: [],
            lastHeartbeatAt: 1,
          },
        ],
      });
    });
    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            String(input).includes("/api/relay/subscription"),
          ),
      ).toBe(true);
    });
    await act(async () => {
      source.emit("checkpoint", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        subscriptionId: `subscription-${BROWSER_GATEWAY_ASK_AGENT_OWNER_ID}`,
        ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
        ownerGenerationId: "ask-generation",
        record: {
          kind: "checkpoint",
          relaySequence: 1,
          ownerSequence: 1,
          checkpoint: {
            protocolVersion: "1",
            helperGenerationId: "helper-1",
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
            ownerGenerationId: "ask-generation",
            checkpointId: "checkpoint-ask-agent",
            checkpointSequence: 1,
            emittedAt: 2,
            foreground: {
              sessionId: "browser-gateway:ask-agent:default",
              title: "Ask Agent",
              mode: "ask",
              model: "gpt-5.3-codex",
              status: "idle",
              streaming: false,
            },
            catalog: {
              projects: [],
              sessions: [
                {
                  sessionId: "browser-gateway:ask-agent:default",
                  projectId: null,
                  title: "Ask Agent",
                  mode: "ask",
                  model: "gpt-5.3-codex",
                  messageCount: 0,
                  createdAt: 1,
                  updatedAt: 2,
                },
              ],
              defaultProjectId: null,
              foregroundSessionId: "browser-gateway:ask-agent:default",
            },
            transcript: {
              messages: [],
              earlierCursor: null,
              hasEarlier: false,
            },
            ui: {
              interaction: null,
              queue: [],
              todos: [],
              operations: [],
            },
            background: [],
            fleet: [],
            diffs: [],
            repository: null,
            theme: {
              revision: "theme-ask-agent",
              colorScheme: "dark",
              variables: [],
            },
            modelCatalogRevision: "models-ask-agent",
            capabilities: [],
          },
        },
      });
    });

    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            String(input).includes(
              "/api/ask-agent/models?instanceId=instance-1",
            ),
          ),
      ).toBe(true);
      expect(screen.queryByText("Loading Ask Agent session…")).toBeNull();
      expect(screen.getByTestId("model-count").textContent).toBe("1");
    });

    fireEvent.click(screen.getByTestId("trigger-select-model"));
    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([input]) => String(input) === "/api/ask-agent/model",
          ),
      ).toBe(true);
    });
    expect(screen.getByTestId("mock-input-area")).toBeTruthy();
    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(screen.getByText("Waiting for model switch…")).toBeTruthy();
    });
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(([input]) => String(input) === "/api/ask-agent/send"),
    ).toBe(false);

    await act(async () => resolveModelSelection());

    await waitFor(() => {
      const modelCall = vi
        .mocked(globalThis.fetch)
        .mock.calls.find(([input]) => String(input) === "/api/ask-agent/model");
      const sendCall = vi
        .mocked(globalThis.fetch)
        .mock.calls.find(([input]) => String(input) === "/api/ask-agent/send");
      expect(modelCall).toBeTruthy();
      expect(sendCall).toBeTruthy();
      expect(JSON.parse(String(modelCall?.[1]?.body))).toMatchObject({
        model: "moonshotai/kimi-k2",
        instanceId: "instance-1",
      });
      expect(JSON.parse(String(sendCall?.[1]?.body))).toMatchObject({
        instanceId: "instance-1",
      });
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([input]) =>
            String(input).includes("/api/relay/commands"),
          ),
      ).toBe(false);
    });

    failModelSelection = true;
    fireEvent.click(screen.getByTestId("trigger-select-model"));
    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(
        screen.getByText("Message not sent because the model switch failed."),
      ).toBeTruthy();
    });
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.filter(
          ([input]) => String(input) === "/api/ask-agent/send",
        ),
    ).toHaveLength(1);

    fireEvent.click(screen.getByTitle("Session History"));
    fireEvent.click(await screen.findByText("Saved relay Ask Agent chat"));
    await screen.findByText("Selected relay history transcript");
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(
          ([input]) => String(input) === "/api/ask-agent/session/load",
        ),
    ).toBe(true);
  });

  it("opens workspace file mentions through the owning VS Code instance", async () => {
    const snapshot = createSnapshot();
    snapshot.session.foreground.projectedMessages = [
      {
        id: "user-file-mention",
        role: "user",
        content: "Review @README.md",
        timestamp: 1,
        blocks: [],
      },
    ];
    const legacyFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
        if (url.includes("/api/open-file")) return jsonResponse({ ok: true });
        return legacyFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByText("@README.md"));

    await waitFor(() => {
      const openCall = vi
        .mocked(globalThis.fetch)
        .mock.calls.find(([input]) => String(input).includes("/api/open-file"));
      expect(openCall).toBeTruthy();
      expect(JSON.parse(String(openCall?.[1]?.body))).toEqual({
        path: "README.md",
        projectId: "project-1",
      });
    });
  });

  it("uses one relay EventSource across collision-safe tab subscriptions when mode is on", async () => {
    const legacyFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/relay/subscription")) {
          const request = JSON.parse(String(init?.body)) as {
            browserConnectionId: string;
            ownerId: string;
            ownerGenerationId: string;
          };
          return jsonResponse(
            {
              ok: true,
              protocolVersion: "1",
              helperGenerationId: "helper-1",
              browserConnectionId: request.browserConnectionId,
              subscriptionId: `subscription-${request.ownerId}`,
              ownerId: request.ownerId,
              ownerGenerationId: request.ownerGenerationId,
            },
            202,
          );
        }
        return legacyFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "on",
      }),
    );

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0]!;
    expect(source.url).toBe("/api/relay/events");
    await act(async () => {
      source.emit("hello", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        browserConnectionId: "connection-1",
        csrfNonce: "nonce-1",
        emittedAt: 1,
      });
      source.emit("catalog", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        emittedAt: 1,
        owners: [
          {
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
            ownerGenerationId: "ask-generation",
            ownerKind: "browser-gateway",
            displayName: "Ask Agent",
            scope: {
              kind: "projectless",
              scopeId: "ask-agent",
              displayName: "Ask Agent",
            },
            status: "connected",
            capabilities: [],
            lastHeartbeatAt: 1,
          },
          {
            ownerId: "collision-adjusted-owner",
            ownerGenerationId: "workspace-generation",
            ownerKind: "vscode",
            displayName: "Workspace",
            instanceId: "instance-1",
            scope: {
              kind: "workspace",
              workspaceId: "workspace-1",
              displayName: "Workspace",
            },
            status: "connected",
            capabilities: [],
            lastHeartbeatAt: 1,
          },
        ],
      });
    });
    await selectWorkspaceTab();
    await waitFor(() => {
      const subscriptionCalls = vi
        .mocked(globalThis.fetch)
        .mock.calls.filter(([url]) =>
          String(url).includes("/api/relay/subscription"),
        );
      expect(subscriptionCalls).toHaveLength(2);
      expect(JSON.parse(String(subscriptionCalls[1]?.[1]?.body))).toMatchObject(
        {
          ownerId: "collision-adjusted-owner",
          ownerGenerationId: "workspace-generation",
        },
      );
    });

    expect(MockEventSource.instances).toHaveLength(1);
    expect(source.close).not.toHaveBeenCalled();
    expect(source.url).not.toContain("/events?instanceId=");
    expect(source.url).not.toBe("/api/ask-agent/events");
  });

  it("waits for the selected relay project and reuses the optimistic message id for sends", async () => {
    const legacyFetch = globalThis.fetch;
    let relayCommandRequest: {
      operationId: string;
      command: { kind: string; sessionId?: string; text?: string };
    } | null = null;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/instances")) {
          return jsonResponse({
            currentInstanceId: "openapi-generation-oss",
            instances: [
              {
                instanceId: "openapi-generation-oss",
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "idle", label: "Idle" },
              },
            ],
          });
        }
        if (url.includes("/api/relay/subscription")) {
          const request = JSON.parse(String(init?.body)) as {
            browserConnectionId: string;
            ownerId: string;
            ownerGenerationId: string;
          };
          return jsonResponse(
            {
              ok: true,
              protocolVersion: "1",
              helperGenerationId: "helper-1",
              browserConnectionId: request.browserConnectionId,
              subscriptionId: `subscription-${request.ownerId}`,
              ownerId: request.ownerId,
              ownerGenerationId: request.ownerGenerationId,
            },
            202,
          );
        }
        if (url.includes("/api/relay/commands")) {
          relayCommandRequest = JSON.parse(String(init?.body)) as {
            operationId: string;
            command: { kind: string; sessionId?: string; text?: string };
          };
          return jsonResponse({
            ok: true,
            ownerId: "openapi-owner",
            ownerGenerationId: "openapi-generation",
            operation: {
              operationId: relayCommandRequest.operationId,
              kind: relayCommandRequest.command.kind,
              state: "completed",
            },
          });
        }
        return legacyFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "openapi-generation-oss",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "on",
      }),
    );

    await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
    const source = MockEventSource.instances[0]!;
    await act(async () => {
      source.emit("hello", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        browserConnectionId: "connection-1",
        csrfNonce: "nonce-1",
        emittedAt: 1,
      });
      source.emit("catalog", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        emittedAt: 1,
        owners: [
          {
            ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
            ownerGenerationId: "ask-generation",
            ownerKind: "browser-gateway",
            displayName: "Ask Agent",
            scope: {
              kind: "projectless",
              scopeId: "ask-agent",
              displayName: "Ask Agent",
            },
            status: "connected",
            capabilities: [],
            lastHeartbeatAt: 1,
          },
          {
            ownerId: "openapi-owner",
            ownerGenerationId: "openapi-generation",
            ownerKind: "vscode",
            displayName: "Workspace",
            instanceId: "openapi-generation-oss",
            scope: {
              kind: "workspace",
              workspaceId: "openapi-workspace",
              displayName: "Workspace",
            },
            status: "connected",
            capabilities: [{ capabilityId: "session.send", state: "enabled" }],
            lastHeartbeatAt: 1,
          },
        ],
      });
    });
    await selectWorkspaceTab();
    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([url]) =>
            String(url).includes(
              "/api/models?instanceId=openapi-generation-oss",
            ),
          ),
      ).toBe(true);
    });

    const requestedUrls = () =>
      vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url));
    expect(requestedUrls()).not.toContain(
      "/api/modes?instanceId=openapi-generation-oss",
    );
    expect(requestedUrls()).not.toContain(
      "/api/slash-commands?instanceId=openapi-generation-oss",
    );

    await act(async () => {
      source.emit("checkpoint", {
        protocolVersion: "1",
        helperGenerationId: "helper-1",
        subscriptionId: "subscription-openapi-owner",
        ownerId: "openapi-owner",
        ownerGenerationId: "openapi-generation",
        record: {
          kind: "checkpoint",
          relaySequence: 1,
          ownerSequence: 1,
          checkpoint: {
            protocolVersion: "1",
            helperGenerationId: "helper-1",
            ownerId: "openapi-owner",
            ownerGenerationId: "openapi-generation",
            checkpointId: "checkpoint-openapi",
            checkpointSequence: 1,
            emittedAt: 2,
            foreground: {
              sessionId: "session-openapi",
              title: "OpenAPI Session",
              mode: "code",
              model: "gpt-5.6-sol",
              status: "idle",
              streaming: false,
            },
            catalog: {
              projects: [
                {
                  projectId: "project-other",
                  displayName: "Other",
                  availability: "available",
                },
                {
                  projectId: "project-openapi",
                  displayName: "OpenAPI",
                  availability: "available",
                },
              ],
              sessions: [
                {
                  sessionId: "session-openapi",
                  projectId: "project-openapi",
                  title: "OpenAPI Session",
                  mode: "code",
                  model: "gpt-5.6-sol",
                  messageCount: 0,
                  createdAt: 1,
                  updatedAt: 2,
                },
              ],
              defaultProjectId: "project-openapi",
              foregroundSessionId: "session-openapi",
            },
            transcript: {
              messages: [],
              earlierCursor: null,
              hasEarlier: false,
            },
            ui: {
              interaction: null,
              queue: [],
              todos: [],
              operations: [],
            },
            background: [],
            fleet: [],
            diffs: [],
            repository: null,
            theme: {
              revision: "theme-openapi",
              colorScheme: "dark",
              variables: [],
            },
            modelCatalogRevision: "models-openapi",
            capabilities: [],
          },
        },
      });
    });

    await waitFor(() => {
      expect(requestedUrls()).toContain(
        "/api/modes?projectId=project-openapi&instanceId=openapi-generation-oss",
      );
      expect(requestedUrls()).toContain(
        "/api/slash-commands?projectId=project-openapi&instanceId=openapi-generation-oss",
      );
    });
    expect(requestedUrls()).not.toContain(
      "/api/modes?instanceId=openapi-generation-oss",
    );
    expect(requestedUrls()).not.toContain(
      "/api/slash-commands?instanceId=openapi-generation-oss",
    );

    const optimisticMessageId = "11111111-1111-4111-8111-111111111111";
    const randomUuid = vi
      .spyOn(globalThis.crypto, "randomUUID")
      .mockReturnValueOnce(optimisticMessageId);
    fireEvent.click(screen.getByTestId("trigger-send"));

    await waitFor(() => expect(relayCommandRequest).not.toBeNull());
    expect(relayCommandRequest).toMatchObject({
      operationId: optimisticMessageId,
      command: {
        kind: "session.send",
        sessionId: "session-openapi",
        text: "Ship it",
      },
    });
    expect(screen.getAllByText("Ship it")).toHaveLength(1);
    randomUuid.mockRestore();
  });

  it("fetches project-scoped workspace metadata after a legacy SSE snapshot", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    await selectWorkspaceTab();
    const source = MockEventSource.instances.at(-1)!;
    const snapshot = createSnapshot();
    snapshot.session.defaultProjectId = "project-legacy";
    snapshot.session.foreground.project.projectId = "project-legacy";
    snapshot.session.projects = [
      {
        projectId: "project-legacy",
        displayName: "Legacy",
        availability: "available",
      },
    ];
    source.emit("update", snapshot);

    await waitFor(() => {
      const urls = vi
        .mocked(globalThis.fetch)
        .mock.calls.map(([url]) => String(url));
      expect(urls).toContain(
        "/api/modes?projectId=project-legacy&instanceId=instance-1",
      );
      expect(urls).toContain(
        "/api/slash-commands?projectId=project-legacy&instanceId=instance-1",
      );
    });
  });

  it("ignores stale workspace metadata responses after an in-tab project switch", async () => {
    const legacyFetch = globalThis.fetch;
    let resolveProjectOneCommands!: (response: Response) => void;
    const projectOneCommands = new Promise<Response>((resolve) => {
      resolveProjectOneCommands = resolve;
    });
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/slash-commands?projectId=project-1")) {
          return projectOneCommands;
        }
        if (url.includes("/api/slash-commands?projectId=project-2")) {
          return jsonResponse({
            commands: [
              {
                name: "project-two",
                description: "Project two command",
                source: "builtin",
                builtin: true,
              },
            ],
          });
        }
        return legacyFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    await selectWorkspaceTab();
    const source = MockEventSource.instances.at(-1)!;
    const projectOneSnapshot = createSnapshot();
    source.emit("update", projectOneSnapshot);
    await waitFor(() => {
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(([url]) =>
            String(url).includes("/api/slash-commands?projectId=project-1"),
          ),
      ).toBe(true);
    });

    const projectTwoSnapshot = createSnapshot();
    projectTwoSnapshot.session.defaultProjectId = "project-2";
    projectTwoSnapshot.session.foreground.project.projectId = "project-2";
    projectTwoSnapshot.session.projects = [
      {
        projectId: "project-2",
        displayName: "Project Two",
        availability: "available",
      },
    ];
    source.emit("update", projectTwoSnapshot);
    await waitFor(() => {
      expect(screen.getByTestId("slash-command-names").textContent).toBe(
        "project-two",
      );
    });

    resolveProjectOneCommands(
      jsonResponse({
        commands: [
          {
            name: "stale-project-one",
            description: "Stale project one command",
            source: "builtin",
            builtin: true,
          },
        ],
      }),
    );
    await act(async () => {});
    expect(screen.getByTestId("slash-command-names").textContent).toBe(
      "project-two",
    );
  });

  it("rolls a relay selection to a live workspace replacement without stale model errors or EventSource churn", async () => {
    vi.useFakeTimers();
    const legacyFetch = globalThis.fetch;
    let instanceGeneration: "old" | "new" = "old";
    let resolveOldModels!: (response: Response) => void;
    const oldModelsResponse = new Promise<Response>((resolve) => {
      resolveOldModels = resolve;
    });
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/instances")) {
          const suffix = instanceGeneration === "old" ? "old" : "new";
          return jsonResponse({
            currentInstanceId: `workspace-${suffix}`,
            instances: [
              {
                instanceId: `workspace-${suffix}`,
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "idle", label: "Idle" },
              },
            ],
          });
        }
        if (url.includes("/api/relay/subscription")) {
          const request = JSON.parse(String(init?.body)) as {
            browserConnectionId: string;
            ownerId: string;
            ownerGenerationId: string;
          };
          return jsonResponse(
            {
              ok: true,
              protocolVersion: "1",
              helperGenerationId: "helper-1",
              browserConnectionId: request.browserConnectionId,
              subscriptionId: `subscription-${request.ownerId}`,
              ownerId: request.ownerId,
              ownerGenerationId: request.ownerGenerationId,
            },
            202,
          );
        }
        if (
          url.includes("/api/models") &&
          url.includes("instanceId=workspace-old")
        ) {
          return oldModelsResponse;
        }
        if (
          url.includes("/api/models") &&
          url.includes("instanceId=workspace-new")
        ) {
          return jsonResponse({
            models: [
              {
                id: "gpt-5.6-sol",
                displayName: "GPT-5.6 Sol",
                provider: "codex",
                contextWindow: 200000,
                authenticated: true,
              },
            ],
          });
        }
        return legacyFetch(input, init);
      },
    ) as unknown as typeof fetch;

    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "workspace-old",
          workspaceName: "Workspace",
          routeByInstance: true,
          dataPlaneMode: "on",
        }),
      );

      await waitFor(() => expect(MockEventSource.instances).toHaveLength(1));
      const source = MockEventSource.instances[0]!;
      await act(async () => {
        source.emit("hello", {
          protocolVersion: "1",
          helperGenerationId: "helper-1",
          browserConnectionId: "connection-1",
          csrfNonce: "nonce-1",
          emittedAt: 1,
        });
        source.emit("catalog", {
          protocolVersion: "1",
          helperGenerationId: "helper-1",
          emittedAt: 1,
          owners: [
            {
              ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
              ownerGenerationId: "ask-generation",
              ownerKind: "browser-gateway",
              displayName: "Ask Agent",
              scope: {
                kind: "projectless",
                scopeId: "ask-agent",
                displayName: "Ask Agent",
              },
              status: "connected",
              capabilities: [],
              lastHeartbeatAt: 1,
            },
            {
              ownerId: "workspace-owner-old",
              ownerGenerationId: "workspace-generation-old",
              ownerKind: "vscode",
              displayName: "Workspace",
              instanceId: "workspace-old",
              scope: {
                kind: "workspace",
                workspaceId: "workspace-1",
                displayName: "Workspace",
              },
              status: "connected",
              capabilities: [],
              lastHeartbeatAt: 1,
            },
          ],
        });
      });
      await selectWorkspaceTab();
      await waitFor(() => {
        expect(
          vi
            .mocked(globalThis.fetch)
            .mock.calls.some(([url]) =>
              String(url).includes("/api/models?instanceId=workspace-old"),
            ),
        ).toBe(true);
      });

      instanceGeneration = "new";
      await act(async () => {
        source.emit("catalog", {
          protocolVersion: "1",
          helperGenerationId: "helper-1",
          emittedAt: 2,
          owners: [
            {
              ownerId: BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
              ownerGenerationId: "ask-generation",
              ownerKind: "browser-gateway",
              displayName: "Ask Agent",
              scope: {
                kind: "projectless",
                scopeId: "ask-agent",
                displayName: "Ask Agent",
              },
              status: "connected",
              capabilities: [],
              lastHeartbeatAt: 2,
            },
            {
              ownerId: "workspace-owner-new",
              ownerGenerationId: "workspace-generation-new",
              ownerKind: "vscode",
              displayName: "Workspace",
              instanceId: "workspace-new",
              scope: {
                kind: "workspace",
                workspaceId: "workspace-1",
                displayName: "Workspace",
              },
              status: "connected",
              capabilities: [],
              lastHeartbeatAt: 2,
            },
          ],
        });
        await vi.advanceTimersByTimeAsync(5_000);
      });

      await waitFor(() => {
        const tabs = screen.getAllByRole("tab", { name: /Workspace/ });
        expect(tabs).toHaveLength(1);
        expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
        expect(tabs[0]?.textContent).not.toContain("Disconnected");
      });
      await waitFor(() => {
        expect(
          vi
            .mocked(globalThis.fetch)
            .mock.calls.some(([url]) =>
              String(url).includes("/api/models?instanceId=workspace-new"),
            ),
        ).toBe(true);
      });

      await act(async () => resolveOldModels(jsonResponse({}, 404)));
      expect(screen.queryByText(/Model list unavailable/)).toBeNull();
      expect(MockEventSource.instances).toHaveLength(1);
      expect(source.close).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies injected initial theme when no cached theme exists", () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        initialTheme: {
          cssVariables: {
            "--vscode-editor-background": "rgb(9, 8, 7)",
            "--vscode-foreground": "rgb(6, 5, 4)",
          },
          colorScheme: "dark",
          themeLabel: "Initial Dark",
          source: "baked-default",
        },
      }),
    );

    expect(
      document.documentElement.style.getPropertyValue(
        "--vscode-editor-background",
      ),
    ).toBe("rgb(9, 8, 7)");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("applies cached runtime theme variables before the live snapshot arrives", async () => {
    window.localStorage.setItem(
      "agentlink.browserGateway.themeSnapshot.v1",
      JSON.stringify({
        cssVariables: {
          "--vscode-editor-background": "rgb(1, 2, 3)",
          "--vscode-foreground": "rgb(4, 5, 6)",
        },
        colorScheme: "light",
        themeLabel: "Cached Light",
        source: "webview-dom",
      }),
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    expect(
      document.documentElement.style.getPropertyValue(
        "--vscode-editor-background",
      ),
    ).toBe("rgb(1, 2, 3)");
    expect(document.documentElement.style.colorScheme).toBe("light");

    await waitFor(() => {
      expect(
        window.localStorage.getItem(
          "agentlink.browserGateway.themeSnapshot.v1",
        ),
      ).toContain("Dark");
    });
  });

  it("shows helper-owned Ask Agent messages queued while a turn is running", async () => {
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    askSnapshot.session.foreground.status = "streaming";
    askSnapshot.session.foreground.streaming = true;
    const queuedSnapshot = structuredClone(askSnapshot);
    queuedSnapshot.session.foreground.messageQueue = [
      { id: "ask-queued", text: "Ship it", source: "browser" },
    ];
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const queueRequests: Array<Record<string, unknown>> = [];
    let queuedId = "";
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input).split("?")[0];
        if (url === "/api/instances") {
          return jsonResponse({ currentInstanceId: "", instances: [] });
        }
        if (url === "/api/ask-agent/session") {
          return jsonResponse(createAskAgentSessionResponse(askSnapshot));
        }
        if (url === "/api/ask-agent/send") {
          const request = JSON.parse(String(init?.body ?? "{}")) as {
            id?: string;
          };
          const responseSnapshot = structuredClone(queuedSnapshot);
          queuedId = request.id ?? "";
          responseSnapshot.session.foreground.messageQueue[0]!.id = queuedId;
          return jsonResponse({
            ok: true,
            queued: true,
            snapshot: responseSnapshot,
          });
        }
        if (url === "/api/ask-agent/queue") {
          queueRequests.push(
            JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
          );
          return jsonResponse({ ok: true, snapshot: askSnapshot });
        }
        if (url === "/api/ask-agent/sessions")
          return jsonResponse({ sessions: [] });
        if (url === "/api/ask-agent/models")
          return jsonResponse({ models: [] });
        if (url === "/api/ask-agent/slash-commands") {
          return jsonResponse({ commands: [] });
        }
        if (url === "/api/ask-agent/log") return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );

    await screen.findByRole("heading", { name: "What can I help you with?" });
    fireEvent.click(screen.getByTestId("trigger-send"));
    expect(await screen.findByText("Queued.")).toBeTruthy();
    expect(screen.getByText("Queued (1)")).toBeTruthy();
    expect(screen.getByText("Ship it")).toBeTruthy();
    expect(screen.getByTitle("Edit")).toBeTruthy();
    expect(screen.getByTitle("Remove")).toBeTruthy();
    // The helper-owned runtime cannot inject mid-turn, so only steer is offered.
    expect(screen.queryByTitle("Interject at next break")).toBeNull();

    await waitFor(() =>
      expect(
        (screen.getByTitle("Steer now") as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByTitle("Steer now"));
    await waitFor(() =>
      expect(queueRequests).toEqual([
        expect.objectContaining({ action: "steer", id: queuedId }),
      ]),
    );
    await waitFor(() => expect(screen.queryByText("Queued (1)")).toBeNull());
  });

  it("shows an Ask Agent send during a running turn in the queue before the helper answers", async () => {
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    askSnapshot.session.foreground.status = "streaming";
    askSnapshot.session.foreground.streaming = true;
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    let releaseSend: (() => void) | undefined;
    const sendGate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    let sendSeen = false;
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input).split("?")[0];
        if (url === "/api/instances") {
          return jsonResponse({ currentInstanceId: "", instances: [] });
        }
        if (url === "/api/ask-agent/session") {
          return jsonResponse(createAskAgentSessionResponse(askSnapshot));
        }
        if (url === "/api/ask-agent/send") {
          const request = JSON.parse(String(init?.body ?? "{}")) as {
            id?: string;
          };
          sendSeen = true;
          await sendGate;
          const responseSnapshot = structuredClone(askSnapshot);
          responseSnapshot.session.foreground.messageQueue = [
            { id: request.id ?? "", text: "Ship it", source: "browser" },
          ];
          return jsonResponse({
            ok: true,
            queued: true,
            snapshot: responseSnapshot,
          });
        }
        if (url === "/api/ask-agent/sessions")
          return jsonResponse({ sessions: [] });
        if (url === "/api/ask-agent/models")
          return jsonResponse({ models: [] });
        if (url === "/api/ask-agent/slash-commands") {
          return jsonResponse({ commands: [] });
        }
        if (url === "/api/ask-agent/log") return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );

    await screen.findByRole("heading", { name: "What can I help you with?" });
    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => expect(sendSeen).toBe(true));
    // While the send is in flight it sits in the queue, not the transcript.
    expect(screen.getByText("Queued (1)")).toBeTruthy();
    expect(screen.getAllByText("Ship it")).toHaveLength(1);

    releaseSend?.();
    expect(await screen.findByText("Queued.")).toBeTruthy();
    expect(screen.getByText("Queued (1)")).toBeTruthy();
    expect(screen.getAllByText("Ship it")).toHaveLength(1);
  });

  it("interjects helper-owned Ask Agent queued messages and keeps them through stale updates", async () => {
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    askSnapshot.session.foreground.status = "streaming";
    askSnapshot.session.foreground.streaming = true;
    (
      askSnapshot.session.foreground as { queueInterjectionAvailable?: boolean }
    ).queueInterjectionAvailable = true;
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const queueRequests: Array<Record<string, unknown>> = [];
    let queuedId = "";
    const queuedSnapshot = (interjectionReady: boolean) => {
      const next = structuredClone(askSnapshot);
      next.session.foreground.messageQueue = [
        {
          id: queuedId,
          text: "Ship it",
          source: "browser",
          ...(interjectionReady ? { interjectionReady: true } : {}),
        },
      ];
      return next;
    };
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input).split("?")[0];
        if (url === "/api/instances") {
          return jsonResponse({ currentInstanceId: "", instances: [] });
        }
        if (url === "/api/ask-agent/session") {
          return jsonResponse(createAskAgentSessionResponse(askSnapshot));
        }
        if (url === "/api/ask-agent/send") {
          const request = JSON.parse(String(init?.body ?? "{}")) as {
            id?: string;
          };
          queuedId = request.id ?? "";
          return jsonResponse({
            ok: true,
            queued: true,
            snapshot: queuedSnapshot(false),
          });
        }
        if (url === "/api/ask-agent/queue") {
          const request = JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >;
          queueRequests.push(request);
          return jsonResponse({
            ok: true,
            snapshot: queuedSnapshot(request.action === "interject"),
          });
        }
        if (url === "/api/ask-agent/sessions")
          return jsonResponse({ sessions: [] });
        if (url === "/api/ask-agent/models")
          return jsonResponse({ models: [] });
        if (url === "/api/ask-agent/slash-commands") {
          return jsonResponse({ commands: [] });
        }
        if (url === "/api/ask-agent/log") return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );

    await screen.findByRole("heading", { name: "What can I help you with?" });
    fireEvent.click(screen.getByTestId("trigger-send"));
    expect(await screen.findByText("Queued.")).toBeTruthy();
    expect(screen.getByText("Queued (1)")).toBeTruthy();

    // A live update built before the message was queued lands afterwards:
    // the confirmed message must stay in the queue while the turn runs.
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", askSnapshot);
    });
    expect(screen.getByText("Queued (1)")).toBeTruthy();
    expect(screen.getByText("Ship it")).toBeTruthy();

    await waitFor(() =>
      expect(
        (screen.getByTitle("Interject at next break") as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByTitle("Interject at next break"));
    await waitFor(() =>
      expect(queueRequests).toEqual([
        expect.objectContaining({ action: "interject", id: queuedId }),
      ]),
    );
    expect(
      await screen.findByTitle("Ready to interject at next break"),
    ).toBeTruthy();

    fireEvent.click(screen.getByTitle("Ready to interject at next break"));
    await waitFor(() =>
      expect(queueRequests.at(-1)).toEqual(
        expect.objectContaining({ action: "pause-interjection", id: queuedId }),
      ),
    );
    expect(await screen.findByTitle("Interject at next break")).toBeTruthy();

    // Once the grace period has passed, the owner's queue is authoritative
    // again: removed elsewhere means gone here too.
    const realNow = Date.now;
    const nowSpy = vi
      .spyOn(Date, "now")
      .mockImplementation(() => realNow() + 10_000);
    try {
      await act(async () => {
        MockEventSource.instances.at(-1)?.emit("snapshot", askSnapshot);
      });
      await waitFor(() => expect(screen.queryByText("Queued (1)")).toBeNull());
    } finally {
      nowSpy.mockRestore();
    }

    // Taken into the turn: shown once, in the transcript, not in the queue.
    const admitted = structuredClone(askSnapshot);
    admitted.session.foreground.projectedMessages = [
      {
        id: queuedId,
        role: "user",
        content: "Ship it",
        timestamp: Date.now(),
        blocks: [{ type: "text", text: "Ship it" }],
      },
    ];
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", admitted);
    });
    await waitFor(() => expect(screen.queryByText("Queued (1)")).toBeNull());
  });

  it("reconciles a queued send when its transcript turn skips the queue snapshot", async () => {
    let queuedMessageId = "";
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/send")) {
          const request = JSON.parse(String(init?.body ?? "{}")) as {
            id?: string;
          };
          queuedMessageId = request.id ?? "";
          return jsonResponse({ ok: true, queued: true });
        }
        if (url.includes("/api/ui-state"))
          return jsonResponse(createSnapshot());
        if (url.includes("/api/instances")) {
          return jsonResponse({
            currentInstanceId: "instance-1",
            instances: [
              {
                instanceId: "instance-1",
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "idle", label: "Idle" },
              },
            ],
          });
        }
        if (url.includes("/api/slash-commands"))
          return jsonResponse({ commands: [] });
        if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
        if (url.includes("/api/models")) return jsonResponse({ models: [] });
        if (url.includes("/api/sessions"))
          return jsonResponse({ sessions: [] });
        if (url.includes("/api/debug/refresh"))
          return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ui-state"),
        ),
      ).toBe(true);
      expect(screen.queryByText("Loading session…")).toBeNull();
    });
    fireEvent.click(await screen.findByTestId("trigger-send"));

    await waitFor(() => {
      expect(screen.getByText("Queued.")).toBeTruthy();
      expect(screen.getAllByText("Ship it")).toHaveLength(1);
      expect(screen.getByText("Queued (1)")).toBeTruthy();
    });

    const committedSnapshot = createSnapshot();
    committedSnapshot.session.foreground.projectedMessages = [
      {
        id: queuedMessageId,
        role: "user",
        content: "Ship it",
        timestamp: Date.now(),
        blocks: [{ type: "text", text: "Ship it" }],
      },
    ];
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", committedSnapshot);
    });
    await waitFor(() => {
      expect(screen.queryByText("Queued (1)")).toBeNull();
      expect(document.querySelectorAll(".message.user-message")).toHaveLength(
        1,
      );
    });
  });

  it("replaces a browser send with its committed transcript row even when the ids differ", async () => {
    const initial = createSnapshot();
    initial.session.foreground.projectedMessages = [
      {
        id: "previous-user",
        role: "user",
        content: "Ship it",
        timestamp: 1,
        blocks: [],
        origin: "browser",
      },
    ];
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/send")) return jsonResponse({ ok: true });
      if (url.includes("/api/ui-state")) return jsonResponse(initial);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.queryByText("Loading session…")).toBeNull();
      expect(screen.getByText("Ship it")).toBeTruthy();
    });
    fireEvent.click(await screen.findByTestId("trigger-send"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/send"),
        ),
      ).toBe(true);
      expect(document.querySelectorAll(".message.user-message")).toHaveLength(
        2,
      );
    });

    const committed = structuredClone(initial);
    committed.session.foreground.projectedMessages.push(
      {
        id: "committed-browser-user",
        role: "user",
        content: "Ship it",
        timestamp: 2,
        blocks: [],
        origin: "browser",
      },
      {
        id: "assistant-after-send",
        role: "assistant",
        content: "Done",
        timestamp: 3,
        blocks: [{ type: "text", text: "Done" }],
      },
    );
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", committed);
    });
    await waitFor(() => {
      expect(document.querySelectorAll(".message.user-message")).toHaveLength(
        2,
      );
      expect(
        document.querySelectorAll(".message.user-message .markdown-body p"),
      ).toHaveLength(2);
    });
    const transcript =
      document.querySelector(".chat-messages") ?? document.body;
    const committedRow = Array.from(
      transcript.querySelectorAll(".message.user-message"),
    ).at(-1);
    expect(committedRow?.textContent).toContain("Remote");
    expect(committedRow?.nextElementSibling?.textContent).toContain("Done");
  });

  it("sets the speed tier for the foreground VS Code session with optimistic state", async () => {
    const snapshot = createSnapshot();
    snapshot.session.foreground.sessionId = "session-tier-browser";
    snapshot.session.foreground.serviceTier = "standard";
    let resolveServiceTier: (() => void) | undefined;
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/service-tier")) {
        await new Promise<void>((resolve) => {
          resolveServiceTier = resolve;
        });
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByTestId("trigger-service-tier"));

    await waitFor(() => {
      expect(screen.getByTestId("service-tier-state").textContent).toBe("fast");
      const call = fetchMock.mock.calls.find(([input]) =>
        String(input).includes("/api/service-tier"),
      );
      expect(call).toBeTruthy();
      const init = call?.[1] as RequestInit | undefined;
      expect(JSON.parse(String(init?.body))).toEqual({
        tier: "fast",
        sessionId: "session-tier-browser",
      });
    });

    const confirmed = structuredClone(snapshot);
    confirmed.session.foreground.serviceTier = "fast";
    await act(async () => {
      resolveServiceTier?.();
      MockEventSource.instances.at(-1)?.emit("snapshot", confirmed);
    });
    await waitFor(() => {
      expect(screen.getByTestId("service-tier-state").textContent).toBe("fast");
    });
  });

  it("keeps an interjection queued until its different-id transcript turn arrives", async () => {
    const snapshot = createSnapshot();
    snapshot.session.foreground.status = "streaming";
    snapshot.session.foreground.streaming = true;
    let interjectionMessageId = "";
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/send")) {
          const request = JSON.parse(String(init?.body ?? "{}")) as {
            id?: string;
          };
          interjectionMessageId = request.id ?? "";
          return jsonResponse({ ok: true, queued: true, interjected: true });
        }
        if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
        if (url.includes("/api/instances")) {
          return jsonResponse({
            currentInstanceId: "instance-1",
            instances: [
              {
                instanceId: "instance-1",
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "streaming", label: "Streaming" },
              },
            ],
          });
        }
        if (url.includes("/api/slash-commands")) {
          return jsonResponse({ commands: [] });
        }
        if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
        if (url.includes("/api/models")) return jsonResponse({ models: [] });
        if (url.includes("/api/sessions"))
          return jsonResponse({ sessions: [] });
        if (url.includes("/api/debug/refresh"))
          return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await screen.findByText("Working…");
    fireEvent.click(await screen.findByTestId("trigger-interject"));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (!String(input).includes("/api/send")) return false;
          const body = JSON.parse(String((init as RequestInit).body ?? "{}"));
          return body.text === "Change course" && body.interject === true;
        }),
      ).toBe(true);
      expect(
        screen.getByText("Ready to interject at the next break."),
      ).toBeTruthy();
      expect(screen.getAllByText("Change course")).toHaveLength(1);
      expect(screen.getByText("Queued (1)")).toBeTruthy();
    });

    const queuedSnapshot = structuredClone(snapshot);
    queuedSnapshot.session.foreground.messageQueue = [
      {
        id: interjectionMessageId,
        text: "Change course",
        fullText: "Change course",
        source: "browser",
        interjectionReady: true,
      },
    ];
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", queuedSnapshot);
    });
    await waitFor(() => {
      expect(screen.getAllByText("Change course")).toHaveLength(1);
      expect(screen.getByText("Queued (1)")).toBeTruthy();
    });

    const committedSnapshot = structuredClone(snapshot);
    committedSnapshot.session.foreground.status = "streaming";
    committedSnapshot.session.foreground.streaming = true;
    committedSnapshot.session.foreground.projectedMessages = [
      {
        id: "committed-interjection-id",
        role: "user",
        content: "Change course",
        // Simulate the remote browser clock being ahead of the VS Code host.
        timestamp: 1,
        blocks: [{ type: "text", text: "Change course" }],
      },
    ];
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", committedSnapshot);
    });
    await waitFor(() => {
      expect(screen.queryByText("Queued (1)")).toBeNull();
      expect(document.querySelectorAll(".message.user-message")).toHaveLength(
        1,
      );
    });
  });

  it("moves an interjection to the transcript when the turn ends mid-request", async () => {
    const snapshot = createSnapshot();
    snapshot.session.foreground.status = "streaming";
    snapshot.session.foreground.streaming = true;
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/send")) return jsonResponse({ ok: true });
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "streaming", label: "Streaming" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await screen.findByText("Working…");
    fireEvent.click(await screen.findByTestId("trigger-interject"));

    await waitFor(() => {
      expect(screen.getByText("Sent")).toBeTruthy();
      expect(screen.queryByText("Queued (1)")).toBeNull();
      expect(document.querySelectorAll(".message.user-message")).toHaveLength(
        1,
      );
    });
  });

  it("renders browser queue steering controls and posts queue actions", async () => {
    const queuedSnapshot = createSnapshot();
    queuedSnapshot.session.foreground.status = "streaming";
    queuedSnapshot.session.foreground.streaming = true;
    queuedSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Please steer this",
        fullText: "Please steer this",
        source: "browser",
      },
    ];
    const interjectionSnapshot = createSnapshot();
    interjectionSnapshot.session.foreground.status = "streaming";
    interjectionSnapshot.session.foreground.streaming = true;
    interjectionSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Please steer this",
        fullText: "Please steer this",
        source: "browser",
        interjectionReady: true,
      },
    ];
    const pausedSnapshot = createSnapshot();
    pausedSnapshot.session.foreground.status = "streaming";
    pausedSnapshot.session.foreground.streaming = true;
    pausedSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Please steer this",
        fullText: "Please steer this",
        source: "browser",
      },
    ];
    const drainedSnapshot = createSnapshot();

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(queuedSnapshot);
      if (url.includes("/api/queue/interject")) {
        return jsonResponse({ ok: true, snapshot: interjectionSnapshot });
      }
      if (url.includes("/api/queue/pause-interjection")) {
        return jsonResponse({ ok: true, snapshot: pausedSnapshot });
      }
      if (url.includes("/api/queue/steer")) {
        return jsonResponse({ ok: true, snapshot: drainedSnapshot });
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    expect(await screen.findByText("Queued (1)")).toBeTruthy();
    expect(screen.getByTitle("Steer now")).toBeTruthy();
    expect(screen.getByTitle("Interject at next break")).toBeTruthy();

    fireEvent.click(screen.getByTitle("Interject at next break"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/queue/interject"),
        ),
      ).toBe(true);
    });
    expect(
      await screen.findByTitle("Ready to interject at next break"),
    ).toBeTruthy();

    fireEvent.click(screen.getByTitle("Ready to interject at next break"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/queue/pause-interjection"),
        ),
      ).toBe(true);
    });
    expect(await screen.findByTitle("Interject at next break")).toBeTruthy();

    fireEvent.click(screen.getByTitle("Steer now"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/queue/steer"),
        ),
      ).toBe(true);
    });
  });

  it("serializes a queued interjection pause behind an in-flight interjection", async () => {
    const queuedSnapshot = createSnapshot();
    queuedSnapshot.session.foreground.status = "streaming";
    queuedSnapshot.session.foreground.streaming = true;
    queuedSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Please steer this",
        fullText: "Please steer this",
        source: "browser",
      },
    ];
    const interjectionSnapshot = createSnapshot();
    interjectionSnapshot.session.foreground.status = "streaming";
    interjectionSnapshot.session.foreground.streaming = true;
    interjectionSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Please steer this",
        fullText: "Please steer this",
        source: "browser",
        interjectionReady: true,
      },
    ];
    const pausedSnapshot = createSnapshot();
    pausedSnapshot.session.foreground.status = "streaming";
    pausedSnapshot.session.foreground.streaming = true;
    pausedSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Please steer this",
        fullText: "Please steer this",
        source: "browser",
      },
    ];
    let resolveInterjection: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(queuedSnapshot);
      if (url.includes("/api/queue/interject")) {
        return new Promise<Response>((resolve) => {
          resolveInterjection = resolve;
        });
      }
      if (url.includes("/api/queue/pause-interjection")) {
        return jsonResponse({ ok: true, snapshot: pausedSnapshot });
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByTitle("Interject at next break"));
    await waitFor(() => expect(resolveInterjection).toBeTypeOf("function"));
    fireEvent.click(screen.getByTitle("Ready to interject at next break"));
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/queue/pause-interjection"),
      ),
    ).toBe(false);

    await act(async () => {
      resolveInterjection?.(
        jsonResponse({ ok: true, snapshot: interjectionSnapshot }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/queue/pause-interjection"),
        ),
      ).toBe(true);
    });
    expect(await screen.findByTitle("Interject at next break")).toBeTruthy();
  });

  it("ignores a queue response after the browser selection changes", async () => {
    const queuedSnapshot = createSnapshot();
    queuedSnapshot.session.foreground.status = "streaming";
    queuedSnapshot.session.foreground.streaming = true;
    queuedSnapshot.session.foreground.messageQueue = [
      {
        id: "queue-1",
        text: "Origin queue item",
        fullText: "Origin queue item",
        source: "browser",
      },
    ];
    let resolveInterjection: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) return jsonResponse(queuedSnapshot);
      if (url.includes("/api/queue/interject")) {
        return new Promise<Response>((resolve) => {
          resolveInterjection = resolve;
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByTitle("Interject at next break"));
    expect(screen.getByTitle("Ready to interject at next break")).toBeTruthy();
    await waitFor(() => expect(resolveInterjection).toBeTypeOf("function"));
    const askAgentTab = screen.getByRole("tab", { name: /Ask Agent/ });
    fireEvent.click(askAgentTab);
    await waitFor(() =>
      expect(askAgentTab.getAttribute("aria-selected")).toBe("true"),
    );

    const lateSnapshot = createSnapshot();
    lateSnapshot.session.foreground.projectedMessages = [
      {
        id: "late-origin-message",
        role: "assistant",
        content: "Late origin response",
        timestamp: 3,
        blocks: [{ type: "text", text: "Late origin response" }],
      },
    ];
    await act(async () => {
      resolveInterjection?.(jsonResponse({ ok: true, snapshot: lateSnapshot }));
      await Promise.resolve();
    });

    expect(askAgentTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("Late origin response")).toBeNull();
  });

  it("prefills project Continue prompts and sends only after the user edits and submits", async () => {
    const snapshot = createSnapshot();
    snapshot.session.foreground.projectedMessages = [
      {
        id: "assistant-final",
        role: "assistant",
        content: "Ready for the next slice.",
        timestamp: 100,
        blocks: [{ type: "text", text: "Ready for the next slice." }],
        finalMarker: {
          status: "completed",
          source: "tool",
          summary: "Ready for the next slice.",
          result: { type: "text", text: "Distinct project result details." },
          continueAction: {
            label: "Continue",
            prompt: "Please continue the next slice.",
          },
          toolCall: {
            id: "call-final",
            name: "set_task_status",
            inputJson: JSON.stringify({
              status: "completed",
              summary: "Ready for the next slice.",
              continueLabel: "Continue",
              continuePrompt: "Please continue the next slice.",
            }),
          },
        },
      },
    ];

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/send")) {
        return jsonResponse({ ok: true, snapshot });
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    expect(
      await screen.findByText("Distinct project result details."),
    ).toBeTruthy();
    expect(screen.getByText("Please continue the next slice.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));

    const draft = screen.getByTestId(
      "continuation-draft",
    ) as HTMLTextAreaElement;
    expect(draft.value).toBe("Please continue the next slice.");
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    fireEvent.input(draft, {
      target: { value: "Only continue the UI slice." },
    });
    fireEvent.click(screen.getByTestId("send-continuation-draft"));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (!String(input).includes("/api/send")) return false;
          const body = JSON.parse(String((init as RequestInit).body ?? "{}"));
          return (
            body.text === "Only continue the UI slice." &&
            body.sessionId === "session-1" &&
            body.projectId === "project-1"
          );
        }),
      ).toBe(true);
    });
  });

  it("prefills Ask Agent Continue prompts without sending until submission", async () => {
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    askSnapshot.session.foreground.projectedMessages = [
      {
        id: "ask-assistant-final",
        role: "assistant",
        content: "Ready for the next Ask Agent step.",
        timestamp: 100,
        blocks: [{ type: "text", text: "Ready for the next Ask Agent step." }],
        finalMarker: {
          status: "completed",
          source: "tool",
          summary: "Ready for the next Ask Agent step.",
          result: {
            type: "verification",
            passed: true,
            summary: "Distinct Ask Agent verification details.",
            logs: ["Ask Agent validation passed"],
          },
          continueAction: {
            label: "Continue",
            prompt: "Please continue in Ask Agent.",
          },
          toolCall: {
            id: "call-final",
            name: "set_task_status",
            inputJson: JSON.stringify({
              status: "completed",
              summary: "Ready for the next Ask Agent step.",
              continueLabel: "Continue",
              continuePrompt: "Please continue in Ask Agent.",
            }),
          },
        },
      },
    ];

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse({
          ok: true,
          ownerRegistration: { capabilities: [] },
          session: { capabilities: [] },
          snapshot: askSnapshot,
        });
      }
      if (pathname === "/api/ask-agent/send") {
        return jsonResponse({ ok: true, snapshot: askSnapshot });
      }
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({ sessions: [] });
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({ models: [], source: "fallback", modelCount: 0 });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));

    const draft = screen.getByTestId(
      "continuation-draft",
    ) as HTMLTextAreaElement;
    // Markdown bodies render asynchronously.
    expect(
      await screen.findByText("Distinct Ask Agent verification details."),
    ).toBeTruthy();
    expect(screen.getByText("Ask Agent validation passed")).toBeTruthy();
    expect(screen.getByText("Please continue in Ask Agent.")).toBeTruthy();
    expect(draft.value).toBe("Please continue in Ask Agent.");
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes("/send")),
    ).toBe(false);
    fireEvent.click(screen.getByTestId("send-continuation-draft"));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/send") return false;
          const body = JSON.parse(String((init as RequestInit).body ?? "{}"));
          return (
            body.text === "Please continue in Ask Agent." &&
            body.sessionId === "browser-gateway:ask-agent:default"
          );
        }),
      ).toBe(true);
    });
  });

  it("disables submit-on-enter for coarse pointer browser input", async () => {
    installMatchMediaMock((query) => query.includes("pointer: coarse"));

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("submit-on-enter").textContent).toBe("false");
    });
  });

  it("opens routed browser pages on Ask Agent by default", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const askAgentTab = await screen.findByRole("tab", { name: /Ask Agent/ });
    await screen.findByRole("tab", { name: /Workspace/ });

    expect(askAgentTab.getAttribute("aria-selected")).toBe("true");
    await waitFor(() => {
      expect(MockEventSource.instances.at(-1)?.url).toBe(
        "/api/ask-agent/events",
      );
    });
  });

  it("shares the desktop-style shell in browsers without exposing native Work mode", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        browserShell: true,
      }),
    );
    await screen.findByRole("heading", { name: "What can I help you with?" });
    expect(document.querySelector(".browser-shell-web")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open browser settings" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Work" })).toBeNull();
    const chat = document.querySelector(".browser-main");
    fireEvent.click(screen.getByRole("button", { name: "VS Code" }));
    const frame = screen.getByTitle("VS Code workspaces");
    expect(frame.getAttribute("src")).toBe("/?browserWorkspace=1");
    fireEvent.click(screen.getByRole("button", { name: "Ask AgentLink" }));
    expect(screen.getByTitle("VS Code workspaces")).toBe(frame);
    expect(frame.hasAttribute("hidden")).toBe(true);
    expect(document.querySelector(".browser-main")).toBe(chat);
  });

  it("links the browser shell to the Assistant in its own tab, at an address this browser remembers", async () => {
    window.localStorage.removeItem("agentlink.assistantOrigin");
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          browserShell: true,
        }),
      );
      await screen.findByRole("heading", { name: "What can I help you with?" });
      const link = screen.getByRole("link", { name: /Assistant/u });
      expect(link.getAttribute("href")).toBe(
        "https://agentlink-assistant.local:8443/",
      );
      expect(link.getAttribute("target")).toBe("_blank");
      expect(link.getAttribute("rel")).toBe("noopener noreferrer");
      // Never framed inside the gateway page.
      expect(
        document.querySelector("iframe[src*='agentlink-assistant']"),
      ).toBeNull();

      fireEvent.click(
        screen.getByRole("button", { name: "Change the Assistant's address" }),
      );
      const input = screen.getByRole("textbox", { name: "Assistant address" });
      fireEvent.input(input, { target: { value: "http://insecure.local" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(screen.getByRole("alert").textContent).toContain("https://");
      expect(link.getAttribute("href")).toBe(
        "https://agentlink-assistant.local:8443/",
      );

      fireEvent.input(input, {
        target: { value: "192.168.50.160:8443/devices" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(
        screen.getByRole("link", { name: /Assistant/u }).getAttribute("href"),
      ).toBe("https://192.168.50.160:8443/");
      expect(window.localStorage.getItem("agentlink.assistantOrigin")).toBe(
        "https://192.168.50.160:8443",
      );
    } finally {
      window.localStorage.removeItem("agentlink.assistantOrigin");
    }
  });

  it("collapses browser navigation after selecting a view on narrow screens", async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          browserShell: true,
        }),
      );
      await screen.findByRole("heading", { name: "What can I help you with?" });
      fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
      fireEvent.click(screen.getByRole("button", { name: "VS Code" }));
      expect(screen.getByRole("button", { name: "Show sidebar" })).toBeTruthy();
      expect(
        screen.getByTitle("VS Code workspaces").hasAttribute("hidden"),
      ).toBe(false);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: width,
      });
    }
  });

  it("shows only workspace tabs in the embedded desktop remote presentation", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        workspaceOnly: true,
      }),
    );
    await screen.findByRole("tab", { name: /Workspace/ });
    expect(screen.queryByRole("tab", { name: /Ask Agent/ })).toBeNull();
    expect(document.querySelector(".browser-header")).toBeNull();
    expect(document.querySelector(".browser-shell-desktop")).toBeNull();
  });

  it("publishes Desktop workspace tabs and hides the strip only after the shell hosts them", async () => {
    const publishTabs = vi.fn();
    let host = () => {};
    const stopHosted = vi.fn();
    const stopAction = vi.fn();
    window.agentlinkDesktopWorkspace = {
      publishTabs,
      onHosted: (listener) => {
        host = listener;
        return stopHosted;
      },
      onAction: () => stopAction,
    };
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          workspaceOnly: true,
        }),
      );
      await screen.findByRole("tab", { name: /Workspace/ });
      await waitFor(() =>
        expect(publishTabs).toHaveBeenCalledWith(
          expect.arrayContaining([
            expect.objectContaining({
              instanceId: "instance-1",
              workspaceName: "Workspace",
            }),
          ]),
        ),
      );
      act(() => host());
      await waitFor(() =>
        expect(screen.queryByRole("tablist", { name: "Instances" })).toBeNull(),
      );
    } finally {
      cleanup();
      delete window.agentlinkDesktopWorkspace;
    }
    await waitFor(() => expect(stopHosted).toHaveBeenCalled());
    expect(stopAction).toHaveBeenCalled();
  });

  it("switches desktop modes without unmounting the Ask Agent composer", async () => {
    const setRemoteLayout = vi.fn();
    const sendRemoteTabAction = vi.fn();
    let publishTabs: ((groups: WorkspaceTabGroup[] | null) => void) | undefined;
    window.agentlinkDesktopShell = {
      sendRemoteTabAction,
      onRemoteTabs: (listener) => {
        publishTabs = listener;
        return () => {};
      },
      askAgentOwnerId: "agentlink-desktop",
      onAskAgentOwnerIdChanged: () => () => {},
      setRemoteLayout,
      retryRemote: vi.fn(),
      onRemoteState: () => () => {},
    };
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
        }),
      );
      await screen.findByRole("heading", { name: "What can I help you with?" });
      const composer = document.querySelector(".browser-main");
      fireEvent.click(screen.getByRole("button", { name: "VS Code" }));
      await screen.findByRole("heading", { name: "Your VS Code workspaces" });
      expect(setRemoteLayout).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "vscode" }),
      );
      expect(document.querySelector(".browser-main")).toBe(composer);
      await waitFor(() => expect(publishTabs).toBeTypeOf("function"));
      act(() =>
        publishTabs!([
          {
            instanceId: "desktop-window",
            workspaceName: "Sidebar project",
            color: "#4ec9b0",
            statusKind: "idle",
            statusLabel: "Completed",
            active: true,
            disconnected: false,
            manageable: true,
            pending: false,
            tabs: [
              {
                tabId: "desktop-tab",
                label: "T2",
                title: "Desktop sidebar chat",
                statusKind: "idle",
                statusLabel: "Completed",
                active: true,
                selectable: true,
                popped: false,
              },
            ],
          },
        ]),
      );
      const tab = await screen.findByTitle(
        "T2 · Desktop sidebar chat · Completed",
      );
      expect(tab.getAttribute("aria-current")).toBe("page");
      fireEvent.click(tab);
      fireEvent.click(
        screen.getByRole("button", { name: "New tab in Sidebar project" }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Close T2 · Desktop sidebar chat" }),
      );
      expect(sendRemoteTabAction.mock.calls).toEqual([
        [
          {
            action: "select",
            instanceId: "desktop-window",
            tabId: "desktop-tab",
          },
        ],
        [{ action: "new", instanceId: "desktop-window" }],
        [
          {
            action: "close",
            instanceId: "desktop-window",
            tabId: "desktop-tab",
          },
        ],
      ]);
      act(() => publishTabs!(null));
      expect(
        screen.queryByRole("navigation", { name: "VS Code chat tabs" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Ask AgentLink" }));
      expect(document.querySelector(".browser-main")).toBe(composer);
      expect((composer as HTMLElement).style.display).not.toBe("none");
    } finally {
      cleanup();
      delete window.agentlinkDesktopShell;
      globalThis.ResizeObserver = originalObserver;
    }
  });

  it("shows the desktop's native Assistant view and explains a certificate it does not trust", async () => {
    const setRemoteLayout = vi.fn();
    const retryAssistant = vi.fn();
    const openSettings = vi.fn();
    let publish: (state: DesktopAssistantState) => void = () => {};
    window.agentlinkDesktopShell = {
      askAgentOwnerId: "agentlink-desktop",
      onAskAgentOwnerIdChanged: () => () => {},
      setRemoteLayout,
      retryRemote: vi.fn(),
      onRemoteState: () => () => {},
      retryAssistant,
      openSettings,
      onAssistantState: (listener) => {
        publish = listener;
        return () => {};
      },
    };
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
        }),
      );
      await screen.findByRole("heading", { name: "What can I help you with?" });
      const composer = document.querySelector(".browser-main") as HTMLElement;
      // The desktop embeds the Assistant; it does not link out to it.
      expect(screen.queryByRole("link", { name: /Assistant/u })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
      expect(setRemoteLayout).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "assistant" }),
      );
      expect(composer.style.display).toBe("none");
      await act(async () =>
        publish({
          status: "unavailable",
          origin: "https://agentlink-assistant.local:8443",
          pinned: false,
          error: "certificate",
        }),
      );
      expect(
        screen.getByText(/does not trust the Assistant's certificate/u),
      ).toBeTruthy();
      fireEvent.click(screen.getAllByRole("button", { name: "Reconnect" })[0]!);
      expect(retryAssistant).toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      expect(openSettings).toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Ask AgentLink" }));
      expect(composer.style.display).not.toBe("none");
    } finally {
      cleanup();
      delete window.agentlinkDesktopShell;
      globalThis.ResizeObserver = originalObserver;
    }
  });

  it("hands the sidebar to an embedded Assistant that draws it and turns the shell violet", async () => {
    const setAssistantChrome = vi.fn();
    let publish: (state: DesktopAssistantState) => void = () => {};
    let requestView: (mode: "ask" | "vscode") => void = () => {};
    window.agentlinkDesktopShell = {
      askAgentOwnerId: "agentlink-desktop",
      onAskAgentOwnerIdChanged: () => () => {},
      setRemoteLayout: vi.fn(),
      retryRemote: vi.fn(),
      onRemoteState: () => () => {},
      retryAssistant: vi.fn(),
      setAssistantChrome,
      onViewRequest: (listener) => {
        requestView = listener;
        return () => {};
      },
      onAssistantState: (listener) => {
        publish = listener;
        return () => {};
      },
    };
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
        }),
      );
      await screen.findByRole("heading", { name: "What can I help you with?" });
      const shell = document.querySelector(".browser-shell") as HTMLElement;
      const composer = document.querySelector(".browser-main") as HTMLElement;
      expect(shell.classList.contains("assistant-product")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Assistant" }));
      expect(shell.classList.contains("assistant-product")).toBe(true);
      expect(document.querySelector(".browser-title")?.textContent).toBe(
        "AgentLink Assistant",
      );
      expect(setAssistantChrome).toHaveBeenLastCalledWith(
        expect.objectContaining({ sidebarOpen: true }),
      );

      // A page that does not draw the sidebar (sign-in, an older
      // Assistant) keeps the shell's own sidebar beside it.
      const origin = "https://agentlink-assistant.local:8443";
      await act(async () =>
        publish({ status: "ready", origin, pinned: false }),
      );
      expect(document.querySelector(".desktop-sidebar")).not.toBeNull();
      await act(async () =>
        publish({ status: "ready", origin, pinned: false, embedded: true }),
      );
      expect(document.querySelector(".desktop-sidebar")).toBeNull();
      expect(shell.classList.contains("desktop-assistant-embedded")).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
      expect(setAssistantChrome).toHaveBeenLastCalledWith(
        expect.objectContaining({ sidebarOpen: false }),
      );
      await act(async () => requestView("ask"));
      expect(composer.style.display).not.toBe("none");
      expect(shell.classList.contains("assistant-product")).toBe(false);
      expect(shell.classList.contains("desktop-assistant-embedded")).toBe(
        false,
      );
    } finally {
      cleanup();
      delete window.agentlinkDesktopShell;
      globalThis.ResizeObserver = originalObserver;
    }
  });

  it("marks all Assistant chats read from the sidebar even with a search active", async () => {
    const originalFetch = globalThis.fetch;
    let unread = true;
    globalThis.fetch = async (input, init) => {
      if (
        input === "/api/ask-agent/sessions/mark-all-read" &&
        init?.method === "POST"
      ) {
        unread = false;
        return jsonResponse({ ok: true });
      }
      if (input === "/api/ask-agent/sessions") {
        return jsonResponse({
          sessions: [
            {
              id: "brief",
              title: "Morning briefing",
              activity: unread ? "unread" : undefined,
            },
          ],
        });
      }
      return originalFetch(input, init);
    };
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
          product: "assistant",
        }),
      );
      const name = "Mark all chats in this project as read";
      const button = await screen.findByRole("button", { name });
      fireEvent.input(screen.getByLabelText("Search chats"), {
        target: { value: "other" },
      });
      fireEvent.click(button);
      await waitFor(() =>
        expect(screen.queryByRole("button", { name })).toBeNull(),
      );
      expect(unread).toBe(false);
      fireEvent.input(screen.getByLabelText("Search chats"), {
        target: { value: "" },
      });
      screen.getByRole("button", { name: "Morning briefing" });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("draws the desktop's sidebar and view navigation inside the desktop's Assistant view", async () => {
    let applyChrome: (chrome: DesktopAssistantChrome) => void = () => {};
    const ready = vi.fn();
    const showView = vi.fn();
    window.agentlinkDesktopEmbed = {
      ready,
      showView,
      onChrome: (listener) => {
        applyChrome = listener;
        return () => {};
      },
    };
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
          product: "assistant",
        }),
      );
      await screen.findByRole("heading", { name: "What should we work on?" });
      expect(ready).toHaveBeenCalledOnce();
      const shell = document.querySelector(".browser-shell") as HTMLElement;
      expect(shell.classList.contains("desktop-embedded")).toBe(true);
      const assistantView = screen.getByRole("button", {
        name: "Assistant",
      });
      expect(assistantView.getAttribute("aria-current")).toBe("page");
      expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
      expect(
        document.querySelector(".desktop-sidebar-resize-handle"),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "VS Code" }));
      expect(showView).toHaveBeenCalledExactlyOnceWith("vscode");
      fireEvent.click(assistantView);
      expect(showView).toHaveBeenCalledOnce();

      await act(async () =>
        applyChrome({ sidebarOpen: true, sidebarWidth: 312 }),
      );
      expect(shell.style.getPropertyValue("--desktop-sidebar-user-width")).toBe(
        "312px",
      );
      await act(async () => applyChrome({ sidebarOpen: false }));
      expect(document.querySelector(".desktop-sidebar")).toBeNull();
    } finally {
      cleanup();
      delete window.agentlinkDesktopEmbed;
    }
  });

  it("starts a new Ask Agent chat and sends a desktop quick-ask submission", async () => {
    let deliver: ((submission: DesktopQuickAskSubmission) => void) | undefined;
    window.agentlinkDesktopShell = {
      askAgentOwnerId: "agentlink-desktop",
      onAskAgentOwnerIdChanged: () => () => {},
      setRemoteLayout: vi.fn(),
      retryRemote: vi.fn(),
      onRemoteState: () => () => {},
      onQuickAskSubmission: (listener) => {
        deliver = listener;
        return () => {
          deliver = undefined;
        };
      },
    };
    const fallbackFetch = globalThis.fetch;
    const newSessionIds: string[] = [];
    const sendBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/session/new") {
          const { sessionId } = JSON.parse(String(init?.body ?? "{}")) as {
            sessionId: string;
          };
          newSessionIds.push(sessionId);
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.sessionId = sessionId;
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (pathname === "/api/ask-agent/send") {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<
            string,
            unknown
          >;
          sendBodies.push(body);
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.sessionId = String(
            body.sessionId,
          );
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;
    const originalObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
        }),
      );
      await screen.findByRole("heading", { name: "What can I help you with?" });
      expect(deliver).toBeDefined();
      act(() =>
        deliver?.({
          text: "What's the capital of Australia?",
          media: [
            {
              name: "map.png",
              mimeType: "image/png",
              base64: "iVBORw0KGgo=",
              kind: "image",
            },
          ],
        }),
      );
      await waitFor(() => expect(sendBodies).toHaveLength(1));
      expect(newSessionIds).toHaveLength(1);
      expect(sendBodies[0]).toMatchObject({
        sessionId: newSessionIds[0],
        text: "What's the capital of Australia?",
        images: [
          { name: "map.png", mimeType: "image/png", base64: "iVBORw0KGgo=" },
        ],
      });
    } finally {
      cleanup();
      delete window.agentlinkDesktopShell;
      globalThis.ResizeObserver = originalObserver;
    }
  });

  it("hands quick-ask panel sends to the desktop shell instead of sending directly", async () => {
    const submitQuickAsk = vi.fn();
    window.agentlinkDesktopShell = {
      askAgentOwnerId: "agentlink-desktop",
      onAskAgentOwnerIdChanged: () => () => {},
      setRemoteLayout: vi.fn(),
      retryRemote: vi.fn(),
      onRemoteState: () => () => {},
      submitQuickAsk,
      dismissQuickAsk: vi.fn(),
      onQuickAskShown: () => () => {},
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          askAgentOnly: true,
          quickAsk: true,
        }),
      );
      fireEvent.click(await screen.findByTestId("trigger-send"));
      await waitFor(() =>
        expect(submitQuickAsk).toHaveBeenCalledExactlyOnceWith({
          text: "Ship it",
        }),
      );
      expect(
        fetchSpy.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/send"),
        ),
      ).toBe(false);
      expect(document.querySelector(".browser-sidebar, .browser-header")).toBe(
        null,
      );
    } finally {
      fetchSpy.mockRestore();
      cleanup();
      delete window.agentlinkDesktopShell;
    }
  });

  it("hides VS Code instance tabs on the desktop Ask Agent surface", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );

    await screen.findByRole("heading", { name: "What can I help you with?" });
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("tab", { name: /Workspace/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Worker/ })).toBeNull();
    expect(screen.getByRole("region", { name: "Ask Agent" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open browser settings" }),
    ).toBeNull();
    expect(
      screen.queryByText("Stay informed while AgentLink works"),
    ).toBeNull();
  });

  it("leaves Ask Agent live activity inline instead of pinning a status row", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );
    await screen.findByRole("heading", { name: "What can I help you with?" });
    const response = createAskAgentSessionResponse();
    response.snapshot.session.foreground.streaming = true;
    response.snapshot.session.foreground.status = "streaming";
    response.snapshot.session.foreground.statusOverride = "Preparing response";
    response.snapshot.ui.approval = {
      kind: "mcp",
      id: "desktop-oauth",
      mcpServerName: "linear",
      mcpToolName: "OAuth authorization",
      mcpChoices: [
        { label: "Open browser", value: "allow-once", isPrimary: true },
        { label: "Deny", value: "deny", isDanger: true },
      ],
    };
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", response.snapshot);
    });
    await screen.findByRole("button", { name: "Open browser" });
    expect(document.querySelector(".browser-streaming-row")).toBeNull();
  });

  it("keeps the current instance selected instead of jumping to an active one", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    expect(
      (await screen.findByRole("tab", { name: /Ask Agent/ })).getAttribute(
        "aria-selected",
      ),
    ).toBe("true");
    const workspaceTab = await selectWorkspaceTab();
    const workerTab = await screen.findByRole("tab", { name: /Worker/ });

    // Worker is "working" in the default mock, but selection must stay put.
    await waitFor(() => {
      expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
    });
    expect(workerTab.getAttribute("aria-selected")).toBe("false");

    fireEvent.click(workerTab);

    await waitFor(() => {
      expect(workerTab.getAttribute("aria-selected")).toBe("true");
    });
  });

  it("renders instance tabs sorted by name regardless of response order", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    // The default mock lists Workspace before Worker; workspace tabs sort by name
    // after the pinned projectless Ask Agent tab.
    await waitFor(() => {
      expect(getInstanceTabs()).toHaveLength(3);
    });
    const tabs = getInstanceTabs();
    expect(tabs[0]?.textContent).toContain("Ask Agent");
    expect(tabs[1]?.textContent).toContain("Worker");
    expect(tabs[2]?.textContent).toContain("Workspace");
  });

  it("renders grouped logical tabs and hydrates detached detail without selecting the VS Code session", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/instances")) {
          return jsonResponse({
            currentInstanceId: "instance-1",
            instances: [
              {
                instanceId: "instance-1",
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "idle", label: "Idle" },
              },
            ],
          });
        }
        if (url.includes("/api/ask-agent/session")) {
          return jsonResponse(createAskAgentSessionResponse());
        }
        if (url.includes("/api/ui-state")) return jsonResponse(groupedSnapshot);
        if (url.includes("/api/session-detail")) {
          expect(init).toMatchObject({
            credentials: "same-origin",
            headers: { Authorization: "Bearer test-token" },
          });
          return directSessionDetailResponse(
            groupedSnapshot,
            "Detached T2 transcript",
          );
        }
        if (url.includes("/api/models")) return jsonResponse({ models: [] });
        if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
        if (url.includes("/api/slash-commands")) {
          return jsonResponse({ commands: [] });
        }
        if (url.includes("/api/sessions"))
          return jsonResponse({ sessions: [] });
        if (url.includes("/api/debug/refresh"))
          return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    const t1 = await screen.findByRole("tab", {
      name: /T1.*Foreground chat/,
    });
    const t2 = screen.getByRole("tab", { name: /T2.*Detached chat/ });
    const tablist = screen.getByRole("tablist", { name: "Instances" });
    expect(tablist.contains(t1)).toBe(true);
    expect(tablist.contains(t2)).toBe(true);
    await waitFor(() => {
      expect(t1.getAttribute("aria-selected")).toBe("true");
    });
    expect(t2.getAttribute("aria-selected")).toBe("false");
    expect(
      t1.querySelector(".instance-tab-status .codicon-check"),
    ).toBeTruthy();
    expect(t2.querySelector(".instance-tab-status .codicon-check")).toBeNull();
    expect(screen.queryByRole("region", { name: "Workspace" })).toBeNull();

    fireEvent.click(t2);

    expect(await screen.findByText("Detached T2 transcript")).toBeTruthy();
    expect(t2.getAttribute("aria-selected")).toBe("true");
    const detailUrl = fetchMock.mock.calls
      .map(([input]) => String(input))
      .find((url) => url.includes("/api/session-detail"));
    expect(detailUrl).toContain("controllerEpoch=controller-1");
    expect(detailUrl).toContain("tabId=tab-2");
    expect(detailUrl).toContain("sessionId=session-2");
    expect(detailUrl).toContain("instanceId=instance-1");
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/session/load"),
      ),
    ).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/session/load"),
      ),
    ).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/relay/commands"),
      ),
    ).toBe(false);
  });

  it.each([false, true])(
    "creates a tab from its workspace group (workspace-only surface: %s)",
    async (workspaceOnly) => {
      const owner = createGroupedSnapshot();
      const workspace = owner.session.chatWorkspace!;
      const newTab = {
        ...workspace.tabs[0],
        tabId: "tab-3",
        sessionId: "session-3",
        displayNumber: 3,
        label: "T3",
        title: "New remote chat",
      };
      const created = {
        ...owner,
        session: {
          ...owner.session,
          chatWorkspace: { ...workspace, tabs: [...workspace.tabs, newTab] },
        },
      };
      let current = owner;
      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, _init?: RequestInit) => {
          const url = String(input);
          if (url.includes("/api/instances"))
            return jsonResponse({
              currentInstanceId: "instance-1",
              instances: [
                {
                  instanceId: "instance-1",
                  workspaceName: "Workspace",
                  workspacePath: "/workspace",
                  url: "http://127.0.0.1:3333",
                  status: { kind: "idle", label: "Idle" },
                },
              ],
            });
          if (url.includes("/api/ask-agent/session"))
            return jsonResponse(createAskAgentSessionResponse());
          if (url.includes("/api/ui-state")) return jsonResponse(current);
          if (url.includes("/api/tabs/new")) {
            current = created;
            return jsonResponse({
              ok: true,
              tabId: "tab-3",
              sessionId: "session-3",
              controllerEpoch: "controller-1",
              snapshot: created,
            });
          }
          if (url.includes("/api/session-detail"))
            return jsonResponse({
              selection: {
                controllerEpoch: "controller-1",
                tabId: "tab-3",
                sessionId: "session-3",
              },
              session: {
                ...owner.session.foreground,
                sessionId: "session-3",
                title: "New remote chat",
                projectedMessages: [],
              },
              ui: {
                approval: null,
                question: null,
                questionProgress: null,
                formElicitation: null,
                urlElicitation: null,
              },
              revertRecoveryState: null,
            });
          if (url.includes("/api/models")) return jsonResponse({ models: [] });
          if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
          if (url.includes("/api/slash-commands"))
            return jsonResponse({ commands: [] });
          if (url.includes("/api/sessions"))
            return jsonResponse({ sessions: [] });
          return jsonResponse({ ok: true });
        },
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
          workspaceOnly,
        }),
      );

      const add = await screen.findByRole("button", {
        name: "New tab in Workspace",
      });
      expect(add.previousElementSibling?.textContent).toContain(
        "Detached chat",
      );
      fireEvent.click(add);
      await waitFor(() =>
        expect(
          screen
            .getByRole("tab", { name: /T3.*New remote chat/ })
            .getAttribute("aria-selected"),
        ).toBe("true"),
      );
      const request = fetchMock.mock.calls.find(([input]) =>
        String(input).includes("/api/tabs/new"),
      );
      expect(String(request?.[0])).toBe("/api/tabs/new?instanceId=instance-1");
      expect(request?.[1]).toMatchObject({
        method: "POST",
        headers: { Authorization: "Bearer test-token" },
      });
      expect(JSON.parse(String(request?.[1]?.body))).toEqual({
        selection: {
          controllerEpoch: "controller-1",
          tabId: "tab-1",
          sessionId: "session-1",
        },
      });
      expect(workspace.focusedTabId).toBe("tab-1");
      expect(
        screen.getByRole("tab", { name: /T1.*Foreground chat/ }),
      ).toBeTruthy();
      expect(
        fetchMock.mock.calls.some(([input]) =>
          /\/api\/session\/(load|new)/.test(String(input)),
        ),
      ).toBe(false);
    },
  );

  it("restores the selected workspace and logical tab after remount", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) return jsonResponse(groupedSnapshot);
      if (url.includes("/api/session-detail")) {
        return directSessionDetailResponse(
          groupedSnapshot,
          "Restored T2 transcript",
        );
      }
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const props = {
      authToken: "test-token",
      currentInstanceId: "instance-1",
      workspaceName: "Workspace",
      routeByInstance: true,
      dataPlaneMode: "off" as const,
    };

    render(h(BrowserGatewayApp, props));
    await selectWorkspaceTab();
    fireEvent.click(
      await screen.findByRole("tab", { name: /T2.*Detached chat/ }),
    );
    await screen.findByText("Restored T2 transcript");

    cleanup();
    MockEventSource.instances = [];
    render(h(BrowserGatewayApp, props));

    const workspaceTab = await screen.findByRole("tab", { name: /Workspace/ });
    const logicalTab = await screen.findByRole("tab", {
      name: /T2.*Detached chat/,
    });
    await screen.findByText("Restored T2 transcript");
    expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
    expect(logicalTab.getAttribute("aria-selected")).toBe("true");
    expect(MockEventSource.instances.at(-1)?.url).toContain(
      "instanceId=instance-1",
    );
  });

  it("discards a stale restored logical tab identity", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    const fallbackFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes("/api/ui-state")) {
          return jsonResponse(groupedSnapshot);
        }
        return fallbackFetch(input, init);
      },
    );
    window.sessionStorage.setItem(
      "agentlink.browserGateway.selection.v1",
      JSON.stringify({
        kind: "workspace",
        instanceId: "instance-1",
        logical: {
          instanceId: "instance-1",
          controllerEpoch: "stale-controller",
          tabId: "tab-2",
          sessionId: "session-2",
        },
      }),
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    await waitFor(() => {
      const canonicalTab = screen.getByRole("tab", {
        name: /T1.*Foreground chat.*Workspace/,
      });
      expect(canonicalTab.getAttribute("aria-selected")).toBe("true");
      expect(
        JSON.parse(
          window.sessionStorage.getItem(
            "agentlink.browserGateway.selection.v1",
          ) ?? "{}",
        ),
      ).toEqual({
        kind: "workspace",
        instanceId: "instance-1",
        workspacePath: "/workspace",
        logical: {
          instanceId: "instance-1",
          controllerEpoch: "controller-1",
          tabId: "tab-1",
          sessionId: "session-1",
        },
      });
    });
    expect(
      screen
        .getByRole("tab", { name: /T2.*Detached chat.*Workspace/ })
        .getAttribute("aria-selected"),
    ).toBe("false");
  });

  it("rebinds a restored logical tab to a replacement workspace activation", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    const fallbackFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) {
          return jsonResponse(groupedSnapshot);
        }
        if (url.includes("/api/session-detail")) {
          return directSessionDetailResponse(
            groupedSnapshot,
            "Rebound T2 transcript",
          );
        }
        return fallbackFetch(input, init);
      },
    );
    window.sessionStorage.setItem(
      "agentlink.browserGateway.selection.v1",
      JSON.stringify({
        kind: "workspace",
        instanceId: "old-instance",
        workspacePath: "/workspace",
        logical: {
          instanceId: "old-instance",
          controllerEpoch: "controller-1",
          tabId: "tab-2",
          sessionId: "session-2",
        },
      }),
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    await screen.findByText("Rebound T2 transcript");
    expect(
      screen
        .getByRole("tab", { name: /T2.*Detached chat.*Workspace/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      JSON.parse(
        window.sessionStorage.getItem(
          "agentlink.browserGateway.selection.v1",
        ) ?? "{}",
      ),
    ).toEqual({
      kind: "workspace",
      instanceId: "instance-1",
      workspacePath: "/workspace",
      logical: {
        instanceId: "instance-1",
        controllerEpoch: "controller-1",
        tabId: "tab-2",
        sessionId: "session-2",
      },
    });
  });

  it("retains a selected pending-input tab when its summary is temporarily omitted", async () => {
    const snapshot = createGroupedSnapshot();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Input" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/session-detail")) {
        return directSessionDetailResponse(
          snapshot,
          "Pending question transcript",
        );
      }
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    await selectWorkspaceTab();
    const pendingTab = await screen.findByRole("tab", {
      name: /T2.*Detached chat.*Input/,
    });
    fireEvent.click(pendingTab);
    await screen.findByText("Pending question transcript");
    expect(pendingTab.getAttribute("aria-selected")).toBe("true");

    const incompleteSnapshot = structuredClone(snapshot);
    incompleteSnapshot.session.chatWorkspace!.tabs =
      incompleteSnapshot.session.chatWorkspace!.tabs.filter(
        (tab) => tab.tabId !== "tab-2",
      );
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("snapshot", incompleteSnapshot);
    });

    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: /T2.*Detached chat.*Input/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
  });

  it("preserves a detached tab across a temporary workspace-less snapshot", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    const fallbackFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) return jsonResponse(groupedSnapshot);
        if (url.includes("/api/session-detail")) {
          return directSessionDetailResponse(
            groupedSnapshot,
            "Durable T2 transcript",
          );
        }
        return fallbackFetch(input, init);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );
    await selectWorkspaceTab();
    const logicalTab = await screen.findByRole("tab", {
      name: /T2.*Detached chat.*Workspace/,
    });
    fireEvent.click(logicalTab);
    await screen.findByText("Durable T2 transcript");

    const workspaceLessSnapshot = createSnapshot();
    workspaceLessSnapshot.session.chatWorkspace = null;
    await act(async () => {
      MockEventSource.instances.at(-1)?.emit("update", workspaceLessSnapshot);
    });

    const liveLogicalTab = screen.getByRole("tab", {
      name: /T2.*Detached chat.*Workspace/,
    });
    expect(liveLogicalTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Durable T2 transcript")).toBeTruthy();
    const tabPanel = screen.getByRole("tabpanel");
    expect(
      document.getElementById(tabPanel.getAttribute("aria-labelledby")!),
    ).toBe(liveLogicalTab);
    expect(
      JSON.parse(
        window.sessionStorage.getItem(
          "agentlink.browserGateway.selection.v1",
        ) ?? "{}",
      ),
    ).toMatchObject({
      kind: "workspace",
      instanceId: "instance-1",
      workspacePath: "/workspace",
      logical: { tabId: "tab-2", sessionId: "session-2" },
    });
  });

  it("recovers from a stored instance that is no longer registered", async () => {
    window.sessionStorage.setItem(
      "agentlink.browserGateway.selection.v1",
      JSON.stringify({ kind: "workspace", instanceId: "dead-instance" }),
    );
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
        dataPlaneMode: "off",
      }),
    );

    const workspaceTab = await screen.findByRole("tab", { name: /Workspace/ });
    await waitFor(() => {
      expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
    });
    const instancesRequests = fetchMock.mock.calls
      .map(([input]) => String(input))
      .filter((url) => url.includes("/api/instances"));
    expect(instancesRequests.length).toBeGreaterThan(0);
    expect(
      instancesRequests.every((url) =>
        url.startsWith("/api/instances?instanceId="),
      ),
    ).toBe(true);
    expect(
      JSON.parse(
        window.sessionStorage.getItem(
          "agentlink.browserGateway.selection.v1",
        ) ?? "{}",
      ),
    ).toMatchObject({ kind: "workspace", instanceId: "instance-1" });
  });

  it("omits empty logical tabs and selects an available session", async () => {
    window.sessionStorage.setItem(
      "agentlink.browserGateway.selection.v1",
      JSON.stringify({
        kind: "workspace",
        instanceId: "instance-1",
        logical: {
          instanceId: "instance-1",
          controllerEpoch: "controller-1",
          tabId: "tab-1",
          sessionId: "stale-session",
        },
      }),
    );
    const snapshot = createGroupedSnapshot();
    snapshot.session.chatWorkspace = {
      controllerEpoch: "controller-1",
      focusedTabId: "tab-1",
      tabs: [
        {
          tabId: "tab-1",
          displayNumber: 1,
          label: "T1",
          sessionId: null,
          placement: "docked",
          title: undefined,
          status: "idle",
          busy: false,
        },
        {
          tabId: "tab-2",
          displayNumber: 2,
          label: "T2",
          sessionId: "session-1",
          placement: "docked",
          title: "Available chat",
          status: "completed",
          busy: false,
        },
      ],
    };
    const fallbackFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/api/ui-state")
          ? jsonResponse(snapshot)
          : fallbackFetch(input, init),
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const availableTab = await screen.findByRole("tab", {
      name: /T2.*Available chat.*Workspace/,
    });
    expect(screen.queryByRole("tab", { name: /Empty chat/ })).toBeNull();
    await waitFor(() => {
      expect(availableTab.getAttribute("aria-selected")).toBe("true");
    });
    expect(
      getInstanceTabs().filter((tab) => tab.textContent?.includes("T1")),
    ).toEqual([]);
  });

  it("falls back to the workspace tab when every logical tab is empty", async () => {
    const snapshot = createGroupedSnapshot();
    const workspace = snapshot.session.chatWorkspace!;
    const selectedTab = workspace.tabs[0];
    workspace.tabs = [
      selectedTab,
      {
        ...workspace.tabs[1],
        sessionId: null,
        title: undefined,
        status: "idle",
        busy: false,
      },
    ];
    const fallbackFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/api/ui-state")
          ? jsonResponse(snapshot)
          : fallbackFetch(input, init),
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const logicalTab = await screen.findByRole("tab", {
      name: /T1.*Foreground chat.*Workspace/,
    });
    fireEvent.click(logicalTab);
    await waitFor(() => {
      expect(logicalTab.getAttribute("aria-selected")).toBe("true");
    });

    workspace.tabs = workspace.tabs.map((tab) => ({
      ...tab,
      sessionId: null,
      title: undefined,
    }));
    await act(async () => {
      MockEventSource.instances
        .at(-1)
        ?.addEventListener.mock.calls.find(
          ([eventName]) => eventName === "snapshot",
        )?.[1]?.({ data: JSON.stringify(snapshot) });
    });

    const workspaceTab = await screen.findByRole("tab", { name: /^Workspace/ });
    await waitFor(() => {
      expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
      expect(
        document
          .getElementById("browser-instance-panel")
          ?.getAttribute("aria-labelledby"),
      ).toBe("instance-tab-instance-1");
    });
    expect(screen.queryByRole("tab", { name: /Empty chat/ })).toBeNull();
  });

  it("hydrates every advertised workspace and renders adjacent tinted logical tabs", async () => {
    const workspaceSnapshot = createGroupedSnapshot();
    const workerSnapshot = createGroupedSnapshot();
    workerSnapshot.session.foreground.sessionId = "worker-session-1";
    workerSnapshot.session.foreground.title = "Worker foreground";
    workerSnapshot.session.chatWorkspace = {
      controllerEpoch: "worker-controller-1",
      focusedTabId: "worker-tab-1",
      tabs: [
        {
          tabId: "worker-tab-1",
          displayNumber: 1,
          label: "T1",
          sessionId: "worker-session-1",
          placement: "docked",
          title: "Worker foreground",
          status: "completed",
          busy: false,
        },
        {
          tabId: "worker-tab-2",
          displayNumber: 2,
          label: "T2",
          sessionId: "worker-session-2",
          placement: "docked",
          title: "Worker detached",
          status: "idle",
          busy: false,
        },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
            {
              instanceId: "instance-2",
              workspaceName: "Worker",
              workspacePath: "/worker",
              url: "http://127.0.0.1:3334",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) {
        return jsonResponse(
          url.includes("instanceId=instance-2")
            ? workerSnapshot
            : workspaceSnapshot,
        );
      }
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container } = render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const workerT1 = await screen.findByRole("tab", {
      name: /T1.*Worker foreground/,
    });
    const workerT2 = await screen.findByRole("tab", {
      name: /T2.*Worker detached/,
    });
    const workspaceT1 = await screen.findByRole("tab", {
      name: /T1.*Foreground chat/,
    });
    const workspaceT2 = await screen.findByRole("tab", {
      name: /T2.*Detached chat/,
    });

    const tabs = getInstanceTabs();
    expect(tabs).toEqual([
      screen.getByRole("tab", { name: /Ask Agent/ }),
      workerT1,
      workerT2,
      workspaceT1,
      workspaceT2,
    ]);
    expect(container.querySelector(".browser-instance-group")).toBeNull();
    expect(container.querySelector(".browser-instance-group-label")).toBeNull();
    expect(workerT1.style.getPropertyValue("--instance-group-color")).toBe(
      workerT2.style.getPropertyValue("--instance-group-color"),
    );
    expect(workspaceT1.style.getPropertyValue("--instance-group-color")).toBe(
      workspaceT2.style.getPropertyValue("--instance-group-color"),
    );
    expect(workerT1.style.getPropertyValue("--instance-group-color")).not.toBe(
      workspaceT1.style.getPropertyValue("--instance-group-color"),
    );
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ui-state?instanceId=instance-2"),
      ),
    ).toBe(true);

    // Every chat tab owns its own composer draft, and returning to a tab
    // selects the same draft again.
    const draftKeyFor = async (name: RegExp) => {
      fireEvent.click(screen.getByRole("tab", { name }));
      await waitFor(() =>
        expect(
          screen.getByRole("tab", { name }).getAttribute("aria-selected"),
        ).toBe("true"),
      );
      return screen.getByTestId("draft-key").textContent;
    };
    const names = [
      /Ask Agent/,
      /T1.*Worker foreground/,
      /T2.*Worker detached/,
      /T1.*Foreground chat/,
      /T2.*Detached chat/,
    ];
    const draftKeys: Array<string | null> = [];
    for (const name of names) draftKeys.push(await draftKeyFor(name));
    expect(draftKeys.every(Boolean)).toBe(true);
    expect(new Set(draftKeys).size).toBe(names.length);
    expect(await draftKeyFor(names[1])).toBe(draftKeys[1]);
  });

  it("refreshes detached session detail after accepted rapid sends", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    let detailRequestCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) return jsonResponse(groupedSnapshot);
      if (url.includes("/api/session-detail")) {
        detailRequestCount += 1;
        return directSessionDetailResponse(
          groupedSnapshot,
          detailRequestCount === 1
            ? "Detached before sends"
            : "Detached after rapid sends",
        );
      }
      if (url.includes("/api/send")) return jsonResponse({ ok: true });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(
      await screen.findByRole("tab", { name: /T2.*Detached chat/ }),
    );
    await screen.findByText("Detached before sends");

    const send = screen.getByTestId("trigger-send");
    fireEvent.click(send);
    fireEvent.click(send);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).includes("/api/send"),
        ),
      ).toHaveLength(2);
      expect(detailRequestCount).toBeGreaterThanOrEqual(2);
      expect(screen.getByText("Detached after rapid sends")).toBeTruthy();
    });
    expect(
      screen
        .getByRole("tab", { name: /T2.*Detached chat/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("ignores detached detail resolved after another logical tab becomes active", async () => {
    const groupedSnapshot = createGroupedSnapshot();
    let resolveDetail: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) return jsonResponse(groupedSnapshot);
      if (url.includes("/api/session-detail")) {
        return new Promise<Response>((resolve) => {
          resolveDetail = resolve;
        });
      }
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    const t1 = await screen.findByRole("tab", {
      name: /T1.*Foreground chat/,
    });
    const t2 = screen.getByRole("tab", { name: /T2.*Detached chat/ });
    const tablist = screen.getByRole("tablist", { name: "Instances" });
    expect(tablist.contains(t1)).toBe(true);
    expect(tablist.contains(t2)).toBe(true);
    fireEvent.click(t2);
    await waitFor(() => expect(resolveDetail).toBeTypeOf("function"));

    fireEvent.click(t1);
    await screen.findByText("Foreground T1 transcript");
    await act(async () => {
      resolveDetail?.(
        directSessionDetailResponse(
          groupedSnapshot,
          "Late detached transcript",
        ),
      );
      await Promise.resolve();
    });

    expect(t1.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Foreground T1 transcript")).toBeTruthy();
    expect(screen.queryByText("Late detached transcript")).toBeNull();
  });

  it("keeps Ask Agent pinned when no routed VS Code instances are available", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    let activeAskAgentSessionId = "browser-gateway:ask-agent:default";
    const createActiveAskAgentResponse = () => {
      const response = createAskAgentSessionResponse();
      response.snapshot.session.foreground.sessionId = activeAskAgentSessionId;
      return response;
    };
    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const pathname = url.startsWith("http")
          ? new URL(url).pathname
          : url.split("?")[0];
        if (url.includes("/api/instances")) {
          return jsonResponse({ currentInstanceId: "", instances: [] });
        }
        if (pathname === "/api/ask-agent/session") {
          return jsonResponse(createActiveAskAgentResponse());
        }
        if (pathname === "/api/ask-agent/sessions") {
          return jsonResponse({
            sessions: [
              {
                id: "browser-gateway:ask-agent:default",
                mode: "ask",
                model: "gpt-5.3-codex",
                title: "Saved Ask Agent chat",
                messageCount: 2,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                createdAt: 100,
                lastActiveAt: 200,
              },
            ],
          });
        }
        if (pathname === "/api/ask-agent/session/new") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            sessionId?: string;
          };
          activeAskAgentSessionId =
            body.sessionId ?? "browser-gateway:ask-agent:next";
          const response = createActiveAskAgentResponse();
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (pathname === "/api/ask-agent/session/copy-first-prompt") {
          return jsonResponse({ ok: true, prompt: "Copied first prompt" });
        }
        if (pathname === "/api/ask-agent/memory") {
          return jsonResponse({
            ok: true,
            memory: {
              sessionSummaryCount: 1,
              chunkSummaryCount: 2,
              totalSummaryCount: 3,
              lastUpdatedAt: 123456,
              recentSessions: [
                {
                  sessionId: "browser-gateway:ask-agent:default",
                  title: "Derived summary title",
                  messageCount: 4,
                  updatedAt: 123456,
                },
              ],
            },
          });
        }
        if (pathname === "/api/ask-agent/memory/clear") {
          return jsonResponse({
            ok: true,
            memory: {
              sessionSummaryCount: 0,
              chunkSummaryCount: 0,
              totalSummaryCount: 0,
              lastUpdatedAt: null,
              recentSessions: [],
            },
          });
        }
        if (pathname === "/api/ask-agent/autonomous-memory/health") {
          return jsonResponse({
            ok: true,
            health: {
              status: "ready",
              retrieval: "lexical-only",
              crud: true,
              dedupe: true,
              conflict: true,
              auditUndo: true,
              recordCount: 2,
              activeRecordCount: 1,
              auditEventCount: 3,
            },
          });
        }
        if (pathname === "/api/ask-agent/autonomous-memory/activity") {
          return jsonResponse({
            ok: true,
            events: [
              {
                id: "audit-browser-memory-reversible",
                operation: "remember",
                disposition: "created",
                occurredAt: "2026-07-25T12:00:00.000Z",
                actor: {
                  source: "foreground_agent",
                  observedAt: "2026-07-25T12:00:00.000Z",
                  evidence: "User stated a durable preference.",
                },
                scope: { kind: "global", id: "agentlink-user" },
                changes: [
                  {
                    recordId: "memory-browser-1",
                    before: null,
                    after: { statement: "Prefer concise browser answers." },
                  },
                ],
              },
            ],
            health: {
              status: "ready",
              retrieval: "lexical-only",
              crud: true,
              dedupe: true,
              conflict: true,
              auditUndo: true,
              recordCount: 2,
              activeRecordCount: 1,
              auditEventCount: 3,
            },
          });
        }
        if (pathname === "/api/ask-agent/autonomous-memory/query") {
          return jsonResponse({
            ok: true,
            result: { records: [], total: 0 },
            health: {
              status: "ready",
              retrieval: "lexical-only",
              crud: true,
              dedupe: true,
              conflict: true,
              auditUndo: true,
              recordCount: 2,
              activeRecordCount: 1,
              auditEventCount: 3,
            },
          });
        }
        if (pathname === "/api/ask-agent/autonomous-memory/manage") {
          const input = JSON.parse(String(init?.body ?? "{}")) as {
            operation?: string;
            statement?: string;
          };
          const response = createActiveAskAgentResponse();
          const disposition =
            input.operation === "undo"
              ? "undone"
              : input.statement === "Keep browser answers concise"
                ? "rejected-sensitive"
                : "created";
          return jsonResponse({
            ok: true,
            result: {
              disposition,
              relatedRecords: [],
              auditEventId: "audit-browser-memory-1",
            },
            snapshot: response.snapshot,
          });
        }
        if (pathname === "/api/ask-agent/memory/nudge/dismiss") {
          const response = createActiveAskAgentResponse();
          response.snapshot.session.foreground.projectedMessages = [
            {
              id: "ask-agent-user-1",
              role: "user",
              content: "Ship it",
              timestamp: 200,
              blocks: [{ type: "text", text: "Ship it" }],
            },
            {
              id: "ask-agent-assistant-1",
              role: "assistant",
              content:
                "I received your message, but Ask Agent model turns are not connected yet.",
              timestamp: 201,
              blocks: [
                {
                  type: "text",
                  text: "I received your message, but Ask Agent model turns are not connected yet.",
                },
              ],
            },
          ];
          response.snapshot.ui.memoryCandidateNudge = null;
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (pathname === "/api/ask-agent/retry") {
          const response = createActiveAskAgentResponse();
          response.snapshot.session.foreground.projectedMessages.push(
            {
              id: "ask-agent-user-retry",
              role: "user",
              content: "Retry me",
              timestamp: 250,
              blocks: [{ type: "text", text: "Retry me" }],
            },
            {
              id: "ask-agent-assistant-retry",
              role: "assistant",
              content: "Retried successfully.",
              timestamp: 251,
              blocks: [{ type: "text", text: "Retried successfully." }],
            },
          );
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (pathname === "/api/ask-agent/stop") {
          const response = createActiveAskAgentResponse();
          return jsonResponse({
            ok: true,
            stopped: true,
            snapshot: response.snapshot,
          });
        }
        if (url.includes("/api/ask-agent/send")) {
          const sendBody = JSON.parse(String(init?.body ?? "{}")) as {
            id?: string;
          };
          const snapshot = createActiveAskAgentResponse().snapshot;
          snapshot.ui.memoryCandidateNudge = {
            id: "ask-agent-memory-nudge-1",
            sessionId: activeAskAgentSessionId,
            createdAt: 200,
            kind: "preference",
            matchedPhrase:
              "Going forward, always ask me before switching modes.",
            suggestedScope: "global",
            suggestedTier: "memory",
            title: "Remember from Ask Agent",
            rationale:
              "Ask Agent detected a possible durable user preference for low-authority memory.",
            content: "Going forward, always ask me before switching modes.",
          };
          snapshot.session.foreground.projectedMessages.push(
            {
              id: sendBody.id ?? "ask-agent-user-1",
              role: "user",
              content: "Ship it",
              timestamp: 200,
              blocks: [{ type: "text", text: "Ship it" }],
            },
            {
              id: "ask-agent-assistant-1",
              role: "assistant",
              content:
                "I received your message, but Ask Agent model turns are not connected yet.",
              timestamp: 201,
              blocks: [
                {
                  type: "text",
                  text: "I received your message, but Ask Agent model turns are not connected yet.",
                },
              ],
            },
          );
          return jsonResponse({ ok: true, snapshot });
        }
        if (pathname === "/api/ask-agent/slash-commands") {
          return jsonResponse({
            commands: [
              {
                name: "remember",
                description: "Remember durable preferences",
                source: "builtin",
                builtin: false,
                body: "Review this session for durable learnings.",
              },
              {
                name: "memory",
                description:
                  "Inspect and manage autonomous low-authority memory",
                source: "builtin",
                builtin: true,
              },
              {
                name: "mcp",
                description: "Show Ask Agent MCP server connection status",
                source: "builtin",
                builtin: true,
              },
              {
                name: "mcp-config",
                description: "Show Ask Agent MCP configuration status",
                source: "builtin",
                builtin: true,
              },
              {
                name: "mcp-refresh",
                description: "Reconnect Ask Agent MCP servers",
                source: "builtin",
                builtin: true,
              },
              {
                name: "skill:skill-writing",
                description: "Write Agent Skills",
                source: "skill",
                builtin: false,
                body: "Use the skill by calling load_skill.",
              },
            ],
          });
        }
        if (pathname === "/api/ask-agent/mcp-config") {
          const configSnapshot = createAskAgentMcpConfigSnapshot();
          return jsonResponse({
            ok: true,
            infos: configSnapshot.statusInfos,
            configSnapshot,
          });
        }
        if (pathname === "/api/ask-agent/mcp-refresh") {
          const configSnapshot = createAskAgentMcpConfigSnapshot();
          return jsonResponse({
            ok: true,
            infos: configSnapshot.statusInfos,
            configSnapshot,
          });
        }
        if (pathname === "/api/ask-agent/models") {
          return jsonResponse({
            models: [
              {
                id: "gpt-5.3-codex",
                displayName: "GPT-5.3 Codex",
                provider: "browser-gateway",
                contextWindow: 200000,
                authenticated: true,
              },
              {
                id: "gpt-5.2-codex",
                displayName: "GPT-5.2 Codex",
                provider: "browser-gateway",
                contextWindow: 200000,
                authenticated: true,
              },
              {
                id: "gpt-5.1-codex",
                displayName: "GPT-5.1 Codex",
                provider: "browser-gateway",
                contextWindow: 200000,
                authenticated: true,
              },
            ],
            source: "cached",
            publishedByOwnerId: "vscode-owner",
            publishedAt: 123,
          });
        }
        if (pathname === "/api/ask-agent/model") {
          const response = createActiveAskAgentResponse();
          response.snapshot.session.foreground.model = "gpt-5.3-codex";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (url.includes("/api/ask-agent/thinking")) {
          const response = createActiveAskAgentResponse();
          response.snapshot.session.foreground.reasoningEffort = "low";
          response.snapshot.session.foreground.thinkingEnabled = true;
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (url.includes("/api/ui-state"))
          return jsonResponse(createSnapshot());
        if (url.includes("/api/slash-commands"))
          return jsonResponse({ commands: [] });
        if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
        if (url.includes("/api/models")) return jsonResponse({ models: [] });
        if (url.includes("/api/sessions"))
          return jsonResponse({ sessions: [] });
        if (url.includes("/api/debug/refresh"))
          return jsonResponse({ ok: true });
        return jsonResponse({ error: "not_found" }, 404);
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(getInstanceTabs()).toHaveLength(1);
    });
    const askAgentTab = screen.getByRole("tab", { name: /Ask Agent/ });
    expect(askAgentTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText(/Ask Agent session is ready/)).toBeNull();
    await waitFor(() => {
      expect(screen.queryByText("Loading Ask Agent session…")).toBeNull();
      expect(screen.getByText("What can I help you with?")).toBeTruthy();
    });
    const starter = screen.getByRole("button", { name: "Explore an idea" });
    expect(starter).toBeTruthy();
    fireEvent.click(starter);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/send") return false;
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            text?: string;
          };
          return (
            body.text ===
            "Help me think through an idea and turn it into a clear plan."
          );
        }),
      ).toBe(true);
    });
    expect(screen.getByTestId("mock-input-area")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("model-count").textContent).toBe("3");
    });
    await waitFor(() => {
      expect(screen.getByTestId("slash-command-count").textContent).toBe("6");
    });
    expect(screen.getByTestId("slash-command-names").textContent).toBe(
      "remember,memory,mcp,mcp-config,mcp-refresh,skill:skill-writing",
    );
    expect(screen.getByTestId("thinking-visible").textContent).toBe("true");
    expect(screen.queryByText("Model credentials needed")).toBeNull();
    expect(screen.queryByText("Model list may be stale")).toBeNull();
    expect(screen.queryByText("No pending file diffs.")).toBeNull();
    expect(screen.queryByTestId("browser-diff-viewer")).toBeNull();

    const sendCallsBeforeMemory = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/api/ask-agent/send"),
    ).length;
    fireEvent.click(screen.getByTestId("trigger-memory"));
    await screen.findByText(
      "No memories yet. Add a fact or preference you want to keep across chats.",
    );
    await waitFor(() => {
      const queryCall = fetchMock.mock.calls.find(
        ([input]) => String(input) === "/api/ask-agent/autonomous-memory/query",
      );
      expect(queryCall).toBeTruthy();
      expect(JSON.parse(String(queryCall?.[1]?.body ?? "{}"))).toEqual({
        limit: 100,
      });
    });
    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/ask-agent/send"),
      ),
    ).toHaveLength(sendCallsBeforeMemory);
    fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
    fireEvent.input(screen.getByLabelText("Memory statement"), {
      target: { value: "Keep browser answers concise" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    await screen.findByText(
      /This memory contains potentially sensitive information/,
    );
    expect(
      (screen.getByLabelText("Memory statement") as HTMLTextAreaElement).value,
    ).toBe("Keep browser answers concise");
    expect(screen.queryByText(/Memory saved/)).toBeNull();
    fireEvent.input(screen.getByLabelText("Memory statement"), {
      target: { value: "Prefer worked examples." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    await screen.findByText(/Memory saved/);
    expect(
      fetchMock.mock.calls.some(([input, init]) => {
        if (String(input) !== "/api/ask-agent/autonomous-memory/manage")
          return false;
        const body = JSON.parse(String(init?.body ?? "{}"));
        return (
          body.operation === "remember" &&
          body.statement === "Prefer worked examples." &&
          body.scope === "global" &&
          body.source_evidence === "User added memory from /memory."
        );
      }),
    ).toBe(true);
    fireEvent.click(screen.getByTitle("Close memory manager"));
    await waitFor(() => {
      expect(
        screen.queryByText(
          "No memories yet. Add a fact or preference you want to keep across chats.",
        ),
      ).toBeNull();
    });

    fireEvent.click(screen.getByTitle("Ask Agent Memory"));
    await screen.findByText("Derived Ask Agent memory");
    await screen.findByText("Autonomous memory");
    expect(screen.getByText("Session summaries")).toBeTruthy();
    expect(screen.getByText("Turn summaries")).toBeTruthy();
    expect(screen.getByText("Derived summary title")).toBeTruthy();
    expect(
      screen.getByText(
        "Local summaries used for recall. Raw transcripts and durable memory are separate.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Private derived session summary")).toBeNull();
    expect(screen.queryByText("Raw transcript text")).toBeNull();
    expect(screen.getByText("Recent global activity")).toBeTruthy();
    expect(screen.getByText("remember · created")).toBeTruthy();
    expect(screen.getByText("Prefer concise browser answers.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input) === "/api/ask-agent/autonomous-memory/health",
        ),
      ).toBe(true);
      expect(
        fetchMock.mock.calls.some(
          ([input]) =>
            String(input) === "/api/ask-agent/autonomous-memory/activity",
        ),
      ).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/autonomous-memory/manage") {
            return false;
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            operation?: string;
            source_evidence?: string;
            undo_audit_event_id?: string;
            scope?: string;
          };
          return (
            body.operation === "undo" &&
            body.source_evidence ===
              "Browser user selected undo from memory activity." &&
            body.undo_audit_event_id === "audit-browser-memory-reversible" &&
            body.scope === undefined
          );
        }),
      ).toBe(true);
    });
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.click(screen.getByText("Clear summaries…"));
    await screen.findByText(/Clear derived summaries only\?/);
    fireEvent.click(screen.getByText("Confirm clear"));
    await screen.findByText("No derived memory summaries yet.");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/memory/clear") return false;
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as {
            confirm?: boolean;
          };
          return body.confirm === true;
        }),
      ).toBe(true);
    });

    fireEvent.click(screen.getByTitle("Session History"));
    await screen.findByText("Saved Ask Agent chat");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/sessions"),
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByTitle("Copy first prompt to new session"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/session/copy-first-prompt"),
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (!String(input).includes("/api/ask-agent/send")) return false;
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as {
            sessionId?: string;
            text?: string;
          };
          return (
            typeof body.sessionId === "string" &&
            body.sessionId.startsWith("browser-gateway:ask-agent:") &&
            body.sessionId !== "browser-gateway:ask-agent:default" &&
            body.text === "Copied first prompt"
          );
        }),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/session/copy-first-prompt"),
      ),
    ).toBe(false);

    fireEvent.click(screen.getByTitle("New Chat"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/session/new"),
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByTestId("trigger-select-model"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/model"),
        ),
      ).toBe(true);
    });
    fireEvent.click(screen.getByTestId("trigger-thinking"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/thinking"),
        ),
      ).toBe(true);
    });

    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/api/ask-agent/send") &&
            (init as RequestInit | undefined)?.credentials === "same-origin",
        ),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(screen.getAllByText("Ship it").length).toBeGreaterThan(0);
    });
    await screen.findByText(
      "I received your message, but Ask Agent model turns are not connected yet.",
    );
    await screen.findByText("Possible durable memory");
    expect(
      screen.getByText("Going forward, always ask me before switching modes."),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Remember"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/autonomous-memory/manage") {
            return false;
          }
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as {
            nudgeId?: string;
            operation?: string;
            source_evidence?: string;
            kind?: string;
            statement?: string;
            scope?: string;
          };
          return (
            body.nudgeId === "ask-agent-memory-nudge-1" &&
            body.operation === "remember" &&
            body.kind === "preference" &&
            body.statement ===
              "Going forward, always ask me before switching modes." &&
            body.source_evidence ===
              "Ask Agent detected a possible durable user preference for low-authority memory." &&
            body.scope === undefined
          );
        }),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByText("Possible durable memory")).toBeNull();
    });

    fireEvent.click(screen.getByTestId("trigger-remember"));
    await screen.findByText("Memory not changed (rejected-sensitive).");
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/autonomous-memory/manage") {
            return false;
          }
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as {
            operation?: string;
            source_evidence?: string;
            kind?: string;
            statement?: string;
            nudgeId?: string;
          };
          return (
            body.operation === "remember" &&
            body.kind === "preference" &&
            body.statement === "Keep browser answers concise" &&
            body.source_evidence ===
              "User invoked /remember in Browser Ask Agent." &&
            body.nudgeId === undefined
          );
        }),
      ).toBe(true);
    });

    const dismissSnapshot = createActiveAskAgentResponse().snapshot;
    dismissSnapshot.session.foreground.projectedMessages = [
      {
        id: "ask-agent-user-1",
        role: "user",
        content: "Ship it",
        timestamp: 200,
        blocks: [{ type: "text", text: "Ship it" }],
      },
      {
        id: "ask-agent-assistant-1",
        role: "assistant",
        content:
          "I received your message, but Ask Agent model turns are not connected yet.",
        timestamp: 201,
        blocks: [
          {
            type: "text",
            text: "I received your message, but Ask Agent model turns are not connected yet.",
          },
        ],
      },
      {
        id: "ask-agent-assistant-web",
        role: "assistant",
        content: "Web-backed answer.",
        timestamp: 202,
        blocks: [
          {
            type: "tool_call",
            id: "search-export",
            name: "web_search",
            inputJson: JSON.stringify({ query: "AgentLink export" }),
            result: JSON.stringify({
              backend: "provider",
              provider: "openai-codex",
              operation: "search",
              input: { query: "AgentLink export" },
              activities: [
                {
                  id: "hosted-search-export",
                  kind: "search",
                  status: "completed",
                  backend: "provider",
                  query: "AgentLink export",
                },
              ],
              content: "Web-backed answer.",
              citations: [
                {
                  url: "https://example.com/export-source",
                  title: "Export source",
                  citedText: "Web-backed",
                  startIndex: 0,
                  endIndex: 10,
                },
              ],
            }),
            complete: true,
          },
        ],
      },
      {
        id: "ask-agent-assistant-export-error",
        role: "assistant",
        content: "",
        timestamp: 203,
        blocks: [],
        error: {
          message: "Codex API error 500: backend failed",
          retryable: true,
          code: "model_error",
        },
      },
    ];
    dismissSnapshot.ui.memoryCandidateNudge = {
      id: "ask-agent-memory-nudge-dismiss",
      sessionId: activeAskAgentSessionId,
      createdAt: 220,
      kind: "preference",
      matchedPhrase: "Remember that I prefer concise answers.",
      suggestedScope: "global",
      suggestedTier: "memory",
      title: "Remember from Ask Agent",
      rationale:
        "Ask Agent detected a possible durable user preference for low-authority memory.",
      content: "Remember that I prefer concise answers.",
    };
    MockEventSource.instances[0]?.addEventListener.mock.calls.find(
      ([eventName]) => eventName === "snapshot",
    )?.[1]?.({ data: JSON.stringify(dismissSnapshot) });
    await screen.findByText("Remember that I prefer concise answers.");
    fireEvent.click(screen.getByText("Dismiss"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/memory/nudge/dismiss") {
            return false;
          }
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as { id?: string };
          return body.id === "ask-agent-memory-nudge-dismiss";
        }),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(
        screen.queryByText("Remember that I prefer concise answers."),
      ).toBeNull();
    });

    MockEventSource.instances[0]?.addEventListener.mock.calls.find(
      ([eventName]) => eventName === "snapshot",
    )?.[1]?.({ data: JSON.stringify(dismissSnapshot) });
    await screen.findByText("Codex API error 500: backend failed");

    const createObjectUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:ask-agent-transcript");
    const revokeObjectUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => undefined);
    const anchorClicks: HTMLAnchorElement[] = [];
    const originalCreateElement = document.createElement.bind(document);
    const createElement = vi
      .spyOn(document, "createElement")
      .mockImplementation(
        (tagName: string, options?: ElementCreationOptions) => {
          const element = originalCreateElement(tagName, options);
          if (tagName.toLowerCase() === "a") {
            vi.spyOn(element as HTMLAnchorElement, "click").mockImplementation(
              function click(this: HTMLAnchorElement) {
                anchorClicks.push(this);
              },
            );
          }
          return element;
        },
      );

    fireEvent.click(screen.getByTestId("trigger-export-transcript"));
    expect(createObjectUrl).toHaveBeenCalledWith(expect.any(Blob));
    const exportedBlob = createObjectUrl.mock.calls[0]?.[0] as Blob;
    const exportedText = await exportedBlob.text();
    expect(exportedText).toContain("# Ask Agent");
    expect(exportedText).toContain("Ship it");
    expect(exportedText).toContain(
      "I received your message, but Ask Agent model turns are not connected yet.",
    );
    expect(exportedText).toContain("Web-backed answer.");
    expect(exportedText).toContain("[Tool: web_search]");
    expect(exportedText).toContain("Input:");
    expect(exportedText).toContain('"query":"AgentLink export"');
    expect(exportedText).toContain("Result:");
    expect(exportedText).toContain("https://example.com/export-source");
    expect(exportedText).toContain("Export source");
    expect(exportedText).not.toContain("PRIVATE_REPLAY_SENTINEL");
    expect(exportedText).not.toContain("providerReplay");
    expect(exportedText).toContain(
      "> Error: Codex API error 500: backend failed",
    );
    expect(
      exportedText.match(/Codex API error 500: backend failed/g) ?? [],
    ).toHaveLength(1);
    expect(anchorClicks).toHaveLength(1);
    expect(anchorClicks[0]?.download).toBe(
      `ask-agent-${new Date().toISOString().slice(0, 10)}.md`,
    );
    expect(anchorClicks[0]?.href).toBe("blob:ask-agent-transcript");
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:ask-agent-transcript");
    await screen.findByText("Exported Ask Agent transcript.");

    const errorSnapshot = createActiveAskAgentResponse().snapshot;
    errorSnapshot.session.foreground.projectedMessages.push(
      {
        id: "ask-agent-user-error",
        role: "user",
        content: "Retry me",
        timestamp: 240,
        blocks: [{ type: "text", text: "Retry me" }],
      },
      {
        id: "ask-agent-assistant-error",
        role: "assistant",
        content: "",
        timestamp: 241,
        blocks: [],
        error: {
          message: "fetch failed: ETIMEDOUT",
          retryable: true,
          code: "model_error",
        },
      },
    );
    await act(async () => {
      MockEventSource.instances[0]?.addEventListener.mock.calls.find(
        ([eventName]) => eventName === "snapshot",
      )?.[1]?.({ data: JSON.stringify(errorSnapshot) });
    });
    // The previous snapshot also has Retry. Wait for the replacement error
    // before selecting its button, rather than clicking a stale DOM node.
    await screen.findByText("fetch failed: ETIMEDOUT");
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/api/ask-agent/retry") &&
            (init as RequestInit | undefined)?.credentials === "same-origin",
        ),
      ).toBe(true);
    });
    await screen.findByText("Retried successfully.");
    expect(
      fetchMock.mock.calls.some(([input, init]) => {
        if (!String(input).includes("/api/ask-agent/send")) return false;
        const body = JSON.parse(String((init as RequestInit).body ?? "{}")) as {
          text?: string;
        };
        return body.text === "Retry the last step.";
      }),
    ).toBe(false);

    fireEvent.click(screen.getByTestId("trigger-stop"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/api/ask-agent/stop") &&
            (init as RequestInit | undefined)?.credentials === "same-origin",
        ),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/stop"),
      ),
    ).toBe(false);

    createElement.mockRestore();
    createObjectUrl.mockRestore();
    revokeObjectUrl.mockRestore();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/slash-commands"),
      ),
    ).toBe(true);
    const askAgentSlashCommandNames = screen.getAllByTestId(
      "slash-command-names",
    )[0]?.textContent;
    expect(askAgentSlashCommandNames).toContain("mcp");
    expect(askAgentSlashCommandNames).toContain("mcp-config");
    expect(askAgentSlashCommandNames).toContain("mcp-refresh");
    for (const proxyablePath of [
      "/api/slash-commands",
      "/api/sessions?instanceId=",
      "/api/debug/refresh",
    ]) {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes(proxyablePath),
        ),
      ).toBe(false);
    }
  });

  it("preserves the latest Ask Agent model and thinking level when starting a new chat", async () => {
    const fallbackFetch = globalThis.fetch;
    const newSessionBodies: Array<{ sessionId?: string }> = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/model") {
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.model = "claude-sonnet-4-6";
          response.snapshot.session.foreground.reasoningEffort = "high";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (pathname === "/api/ask-agent/session/new") {
          newSessionBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as { sessionId?: string },
          );
          return new Promise<Response>(() => {});
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("current-model").textContent).toBe(
        "gpt-5.3-codex",
      );
    });
    fireEvent.click(screen.getByTestId("trigger-select-model"));
    await waitFor(() => {
      expect(screen.getByTestId("current-model").textContent).toBe(
        "claude-sonnet-4-6",
      );
      expect(screen.getByTestId("reasoning-effort").textContent).toBe("high");
    });

    fireEvent.click(screen.getByTitle("New Chat"));
    await waitFor(() => expect(newSessionBodies).toHaveLength(1));

    expect(screen.getByTestId("current-model").textContent).toBe(
      "claude-sonnet-4-6",
    );
    expect(screen.getByTestId("reasoning-effort").textContent).toBe("high");
  });

  it("routes the first message to the freshly minted Ask Agent session without waiting for the helper", async () => {
    const fallbackFetch = globalThis.fetch;
    const newSessionBodies: Array<{ sessionId?: string }> = [];
    const sendBodies: Array<{ sessionId?: string; text?: string }> = [];
    const fetchMock = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/session/new") {
          newSessionBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as { sessionId?: string },
          );
          // The helper never answers (hung handoff/restart): the send below
          // must still target the minted session id.
          return new Promise<Response>(() => {});
        }
        if (pathname === "/api/ask-agent/send") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            sessionId?: string;
            text?: string;
          };
          sendBodies.push(body);
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.sessionId = body.sessionId ?? "";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByTitle("New Chat"));
    await waitFor(() => expect(newSessionBodies).toHaveLength(1));
    const mintedSessionId = newSessionBodies[0]?.sessionId;
    expect(mintedSessionId).toMatch(/^browser-gateway:ask-agent:/);

    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(sendBodies).toHaveLength(1);
      expect(sendBodies[0]).toMatchObject({
        sessionId: mintedSessionId,
        text: "Ship it",
      });
    });
  });

  it("targets a fresh Ask Agent session for every New Chat click even when an earlier request hangs", async () => {
    const fallbackFetch = globalThis.fetch;
    const newSessionBodies: Array<{ sessionId?: string }> = [];
    const sendBodies: Array<{ sessionId?: string; text?: string }> = [];
    const fetchMock = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/session/new") {
          newSessionBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as { sessionId?: string },
          );
          return new Promise<Response>(() => {});
        }
        if (pathname === "/api/ask-agent/send") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            sessionId?: string;
            text?: string;
          };
          sendBodies.push(body);
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.sessionId = body.sessionId ?? "";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByTitle("New Chat"));
    await waitFor(() => expect(newSessionBodies).toHaveLength(1));
    // The first request never settles; a second click must not become a
    // silent no-op — it targets another fresh session id.
    fireEvent.click(screen.getByTitle("New Chat"));
    await waitFor(() => expect(newSessionBodies).toHaveLength(2));
    const secondMintedSessionId = newSessionBodies[1]?.sessionId;
    expect(secondMintedSessionId).toMatch(/^browser-gateway:ask-agent:/);
    expect(secondMintedSessionId).not.toBe(newSessionBodies[0]?.sessionId);

    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(sendBodies).toHaveLength(1);
      expect(sendBodies[0]).toMatchObject({
        sessionId: secondMintedSessionId,
        text: "Ship it",
      });
    });
  });

  it("keeps routing to the new Ask Agent session after a stale snapshot renders", async () => {
    const fallbackFetch = globalThis.fetch;
    let resolveNewSession: ((response: Response) => void) | undefined;
    const newSessionBodies: Array<{ sessionId?: string }> = [];
    const sendBodies: Array<{ sessionId?: string; text?: string }> = [];
    const fetchMock = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/session/new") {
          newSessionBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as { sessionId?: string },
          );
          return new Promise<Response>((resolve) => {
            resolveNewSession = resolve;
          });
        }
        if (pathname === "/api/ask-agent/send") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            sessionId?: string;
            text?: string;
          };
          sendBodies.push(body);
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.sessionId = body.sessionId ?? "";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        return fallbackFetch(input, init);
      },
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByTitle("New Chat"));
    await waitFor(() => expect(resolveNewSession).toBeTypeOf("function"));
    const mintedSessionId = newSessionBodies[0]?.sessionId ?? "";
    expect(mintedSessionId).toMatch(/^browser-gateway:ask-agent:/);

    const next = createAskAgentSessionResponse();
    next.snapshot.session.foreground.sessionId = mintedSessionId;
    next.snapshot.session.foreground.projectedMessages = [
      {
        id: "new-session-message",
        role: "assistant",
        content: "New session transcript",
        timestamp: 1,
        blocks: [{ type: "text", text: "New session transcript" }],
      },
    ];
    await act(async () => {
      resolveNewSession?.(jsonResponse({ ok: true, snapshot: next.snapshot }));
    });
    await screen.findByText("New session transcript");

    const stale = createAskAgentSessionResponse().snapshot;
    stale.session.foreground.projectedMessages = [
      {
        id: "old-session-message",
        role: "assistant",
        content: "Old session transcript",
        timestamp: 1,
        blocks: [{ type: "text", text: "Old session transcript" }],
      },
    ];
    await act(async () => {
      MockEventSource.instances
        .at(-1)
        ?.addEventListener.mock.calls.find(
          ([eventName]) => eventName === "snapshot",
        )?.[1]?.({ data: JSON.stringify(stale) });
    });

    expect(screen.queryByText("Old session transcript")).toBeNull();
    expect(screen.getByText("New session transcript")).toBeTruthy();

    fireEvent.click(screen.getByTestId("trigger-send"));

    await waitFor(() => {
      expect(sendBodies).toHaveLength(1);
      expect(sendBodies[0]).toMatchObject({
        sessionId: mintedSessionId,
        text: "Ship it",
      });
    });

    fireEvent.click(screen.getByTitle("New Chat"));
    await waitFor(() => {
      expect(newSessionBodies).toHaveLength(2);
    });
  });

  it("shows the helper's model when the helper restarted without the empty new chat", async () => {
    const fallbackFetch = globalThis.fetch;
    const newSessionBodies: Array<{ sessionId?: string }> = [];
    const sendBodies: Array<{ sessionId?: string }> = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/session/new") {
          newSessionBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as { sessionId?: string },
          );
          return new Promise<Response>(() => {});
        }
        if (pathname === "/api/ask-agent/model") {
          // The restarted helper's active chat is a different session.
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.model = "claude-sonnet-4-6";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        if (pathname === "/api/ask-agent/send") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            sessionId?: string;
          };
          sendBodies.push(body);
          const response = createAskAgentSessionResponse();
          response.snapshot.session.foreground.sessionId = body.sessionId ?? "";
          return jsonResponse({ ok: true, snapshot: response.snapshot });
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByTitle("New Chat"));
    await waitFor(() => expect(newSessionBodies).toHaveLength(1));
    const mintedSessionId = newSessionBodies[0]?.sessionId ?? "";

    fireEvent.click(screen.getByTestId("trigger-select-model"));
    await waitFor(() => {
      expect(screen.getByTestId("current-model").textContent).toBe(
        "claude-sonnet-4-6",
      );
    });

    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(sendBodies[0]).toMatchObject({ sessionId: mintedSessionId });
    });
  });

  it("keeps the current Ask Agent session targeted when history loading throws", async () => {
    const fallbackFetch = globalThis.fetch;
    const sendBodies: Array<{ sessionId?: string; text?: string }> = [];
    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const pathname = String(input).split("?")[0];
        if (pathname === "/api/ask-agent/sessions") {
          return jsonResponse({
            sessions: [
              {
                id: "browser-gateway:ask-agent:unavailable",
                mode: "ask",
                model: "gpt-5.3-codex",
                title: "Unavailable Ask Agent chat",
                messageCount: 1,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                createdAt: 100,
                lastActiveAt: 200,
              },
            ],
          });
        }
        if (pathname === "/api/ask-agent/session/load") {
          throw new Error("network unavailable");
        }
        if (pathname === "/api/ask-agent/send") {
          sendBodies.push(
            JSON.parse(String(init?.body ?? "{}")) as {
              sessionId?: string;
              text?: string;
            },
          );
          return jsonResponse({
            ok: true,
            snapshot: createAskAgentSessionResponse().snapshot,
          });
        }
        return fallbackFetch(input, init);
      },
    ) as unknown as typeof fetch;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(screen.queryByText("Loading Ask Agent session…")).toBeNull();
    });
    fireEvent.click(screen.getByTitle("Session History"));
    fireEvent.click(await screen.findByText("Unavailable Ask Agent chat"));
    await screen.findByText(
      "Failed to load session: Error: network unavailable",
    );

    fireEvent.click(screen.getByTestId("trigger-send"));
    await waitFor(() => {
      expect(sendBodies).toHaveLength(1);
      expect(sendBodies[0]).toMatchObject({
        sessionId: "browser-gateway:ask-agent:default",
        text: "Ship it",
      });
    });
  });

  it("keeps an unanswered workspace question mounted across a transient empty snapshot", async () => {
    const question = {
      id: "question-1",
      context: "Need your input before continuing.",
      questions: [
        { id: "continue", type: "yes_no" as const, question: "Continue?" },
        { id: "details", type: "text" as const, question: "What details?" },
      ],
    };
    const pending = createSnapshot();
    pending.session.foreground.status = "tool_executing";
    pending.session.foreground.streaming = true;
    pending.session.foreground.questionRequest = question;
    pending.ui.question = question;
    const missing = structuredClone(pending);
    missing.session.foreground.questionRequest = null;
    missing.ui.question = null;
    const completed = structuredClone(missing);
    completed.session.foreground.status = "idle";
    completed.session.foreground.streaming = false;

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const pathname = String(input).split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
            },
          ],
        });
      }
      if (pathname === "/api/ui-state") return jsonResponse(pending);
      if (pathname === "/api/models") return jsonResponse({ models: [] });
      if (pathname === "/api/sessions") return jsonResponse({ sessions: [] });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await screen.findByText("Continue?");
    const option = screen.getByRole("button", { name: "Yes" });
    const source = MockEventSource.instances.at(-1)!;
    expect(source.url).toContain("/events?instanceId=instance-1");

    await act(async () => {
      source.emit("snapshot", missing);
    });
    expect(screen.getByText("Continue?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Yes" })).toBe(option);
    fireEvent.click(option);
    expect(option.classList.contains("selected")).toBe(true);

    await act(async () => {
      source.emit("snapshot", pending);
    });
    expect(screen.getByRole("button", { name: "Yes" })).toBe(option);
    expect(option.classList.contains("selected")).toBe(true);

    fireEvent.click(screen.getByTestId("trigger-question-primary"));
    const input = document.querySelector<HTMLTextAreaElement>(
      ".question-text-input",
    )!;
    fireEvent.input(input, { target: { value: "Keep this draft" } });
    await act(async () => {
      source.emit("snapshot", missing);
    });
    expect(document.querySelector(".question-text-input")).toBe(input);
    expect((input as HTMLTextAreaElement).value).toBe("Keep this draft");

    await act(async () => {
      source.emit("snapshot", completed);
    });
    await waitFor(() => expect(screen.queryByText("What details?")).toBeNull());

    await act(async () => {
      source.emit("snapshot", pending);
    });
    // The same unanswered request returns (as after a tab switch): its draft
    // and step are restored without help from the gateway's progress snapshot.
    await screen.findByText("What details?");
    expect(
      document.querySelector<HTMLTextAreaElement>(".question-text-input")!
        .value,
    ).toBe("Keep this draft");
    const cleared = structuredClone(missing);
    cleared.ui.recentEvents = [
      { type: "agentQuestionCleared", id: question.id },
    ];
    await act(async () => {
      source.emit("snapshot", cleared);
    });
    await waitFor(() => expect(screen.queryByText("What details?")).toBeNull());
  });

  it("drops a workspace question answered on another surface while the turn keeps streaming", async () => {
    const question = {
      id: "question-1",
      toolCallId: "tool-ask-1",
      context: "Need your input before continuing.",
      questions: [
        { id: "continue", type: "yes_no" as const, question: "Continue?" },
      ],
    };
    const pending = createSnapshot();
    pending.session.foreground.status = "tool_executing";
    pending.session.foreground.streaming = true;
    pending.session.foreground.questionRequest = question;
    pending.ui.question = question;
    // Answered in VS Code: both question sources are gone, the turn is still
    // streaming, and no agentQuestionCleared event is in recentEvents (the
    // relay data plane never carries one). The transcript records the answer.
    const answered = structuredClone(pending);
    answered.session.foreground.questionRequest = null;
    answered.ui.question = null;
    answered.session.foreground.projectedMessages = [
      {
        id: "assistant-1",
        role: "assistant",
        content: "",
        timestamp: 1_000,
        blocks: [
          {
            type: "tool_call",
            id: "tool-ask-1",
            name: "ask_user",
            inputJson: "{}",
            result: "",
            complete: false,
          },
          {
            type: "question_answer",
            toolCallId: "tool-ask-1",
            items: [{ question: "Continue?", answer: "Yes" }],
          },
        ],
      },
    ];

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const pathname = String(input).split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
            },
          ],
        });
      }
      if (pathname === "/api/ui-state") return jsonResponse(pending);
      if (pathname === "/api/models") return jsonResponse({ models: [] });
      if (pathname === "/api/sessions") return jsonResponse({ sessions: [] });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );
    await selectWorkspaceTab();
    await screen.findByRole("button", { name: "Yes" });
    const source = MockEventSource.instances.at(-1)!;

    await act(async () => {
      source.emit("snapshot", answered);
    });
    // The transcript's answer summary still shows the question text; the
    // card's answer controls must be gone.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Yes" })).toBeNull(),
    );
  });

  it("renders Ask Agent question and todo snapshots and routes question responses locally", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    askSnapshot.ui.question = {
      id: "ask-agent-question-1",
      context: "Need a bounded decision before continuing.",
      questions: [
        {
          id: "continue",
          type: "yes_no",
          question: "Should Ask Agent continue with the read-only plan?",
          recommended: "Yes",
        },
        {
          id: "scope",
          type: "yes_no",
          question: "Should Ask Agent use the focused read-only scope?",
        },
      ],
    };
    askSnapshot.session.foreground.questionRequest = askSnapshot.ui.question;
    askSnapshot.session.foreground.todos = [
      {
        id: "audit",
        content: "Audit parity",
        activeForm: "Auditing parity",
        status: "in_progress",
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse(askSnapshot));
      }
      if (pathname === "/api/ask-agent/question-progress") {
        return jsonResponse({ ok: true, snapshot: askSnapshot });
      }
      if (pathname === "/api/ask-agent/question") {
        const nextSnapshot = createAskAgentSessionResponse().snapshot;
        nextSnapshot.session.foreground.todos =
          askSnapshot.session.foreground.todos;
        return jsonResponse({ ok: true, snapshot: nextSnapshot });
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({ sessions: [] });
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({ models: [], source: "fallback", modelCount: 0 });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const composer = await screen.findByTestId("mock-input-area");
    await waitFor(() => {
      expect(composer.querySelectorAll(".question-card")).toHaveLength(1);
    });
    expect(screen.getAllByText("Auditing parity").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText("Yes"));
    await waitFor(() => {
      expect(screen.getByTestId("trigger-question-primary").textContent).toBe(
        "Next",
      );
    });
    fireEvent.click(screen.getByTestId("trigger-question-primary"));
    await waitFor(() => {
      expect(screen.getByTestId("trigger-question-primary").textContent).toBe(
        "Submit",
      );
    });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/question-progress")
            return false;
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as { step?: number; answers?: Record<string, boolean> };
          return body.step === 1 && body.answers?.continue === true;
        }),
      ).toBe(true);
    });
    fireEvent.click(screen.getAllByText("Yes").at(-1)!);
    fireEvent.click(screen.getByTestId("trigger-question-primary"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/question") return false;
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as {
            id?: string;
            answers?: Record<string, boolean | string>;
          };
          return (
            body.id === "ask-agent-question-1" &&
            body.answers?.continue === true &&
            body.answers?.scope === true
          );
        }),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/question"),
      ),
    ).toBe(false);
  });

  it("routes Ask Agent read and command grant and revoke actions locally", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    let granted = false;
    const grantBodies: Array<Record<string, unknown>> = [];
    const policyBodies: unknown[] = [];
    let grantSnapshot:
      | ReturnType<typeof createAskAgentSessionResponse>["snapshot"]
      | undefined;

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse(askSnapshot));
      }
      if (pathname === "/api/ask-agent/read-grants") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          path?: string;
          confirm?: boolean;
          access?: "read" | "commands";
        };
        grantBodies.push(body);
        granted = true;
        const next = createAskAgentSessionResponse().snapshot;
        next.ui.readGrants = [
          {
            id: "grant-1",
            createdAt: 100,
            rootPath: body.path ?? "",
            label: (body.path ?? "").split("/").pop() ?? "",
            kind: "directory",
            access: body.access,
          },
        ];
        if (body.access === "commands") {
          next.ui.commandPolicy = {
            approveForMe: false,
            rules: [
              {
                id: "rule-1",
                pattern: "npm test",
                mode: "prefix",
                decision: "allow",
                scope: "project",
                root: body.path,
                createdAt: 100,
              },
            ],
          };
        }
        grantSnapshot = next;
        return jsonResponse({ ok: true, snapshot: next });
      }
      if (pathname === "/api/ask-agent/command-policy") {
        policyBodies.push(JSON.parse(String(init?.body ?? "{}")));
        const next = structuredClone(grantSnapshot!);
        next.ui.commandPolicy!.approveForMe = true;
        return jsonResponse({ ok: true, snapshot: next });
      }
      if (pathname === "/api/ask-agent/command-policy/rules/remove") {
        policyBodies.push(JSON.parse(String(init?.body ?? "{}")));
        const next = structuredClone(grantSnapshot!);
        next.ui.commandPolicy = { approveForMe: true, rules: [] };
        return jsonResponse({ ok: true, snapshot: next });
      }
      if (pathname === "/api/ask-agent/read-grants/revoke") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: string };
        expect(body).toEqual({ id: "grant-1" });
        const next = createAskAgentSessionResponse().snapshot;
        next.ui.readGrants = [];
        return jsonResponse({ ok: true, snapshot: next });
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({ sessions: [] });
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({ models: [], source: "fallback", modelCount: 0 });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByTitle("Manage access"));
    await screen.findByText("Manage access");
    expect(screen.getByText(/^No folders yet\./)).toBeTruthy();
    // The manual form is a secondary action, folded away until asked for.
    expect(
      screen.queryByPlaceholderText("~/projects/app or ~/notes/file.md"),
    ).toBeNull();
    // Show in Finder is Desktop only.
    expect(screen.queryByText("Show scratch folder in Finder")).toBeNull();
    fireEvent.click(screen.getByText("Add a folder yourself"));

    fireEvent.input(
      screen.getByPlaceholderText("~/projects/app or ~/notes/file.md"),
      {
        target: { value: "/tmp/ask-agent-read" },
      },
    );
    fireEvent.click(screen.getByText("Add read-only"));

    await screen.findByText("ask-agent-read");
    await screen.findByText((content) =>
      content.includes("/tmp/ask-agent-read"),
    );
    // Shown in the status line and inside the panel.
    await screen.findAllByText("Read-only access granted for Ask Agent.");
    expect(granted).toBe(true);
    expect(grantBodies.at(-1)).toEqual({
      path: "/tmp/ask-agent-read",
      confirm: true,
      access: "read",
    });
    await screen.findByText((content) => content.includes("read only"));

    fireEvent.click(screen.getByText("Revoke"));
    await screen.findByText("Local access revoked.");
    await screen.findByText(/^No folders yet\./);

    fireEvent.input(
      screen.getByPlaceholderText("~/projects/app or ~/notes/file.md"),
      { target: { value: "/tmp/ask-agent-project" } },
    );
    fireEvent.click(
      screen.getByLabelText(
        "Also allow commands and edits in this folder (asks first)",
      ),
    );
    fireEvent.click(screen.getByText("Add folder with commands"));
    await screen.findAllByText(
      "Ask Agent can now read this folder and ask to run commands and edit files in it.",
    );
    expect(grantBodies.at(-1)).toEqual({
      path: "/tmp/ask-agent-project",
      confirm: true,
      access: "commands",
    });
    await screen.findByText((content) => content.includes("read + commands"));

    // Approve for Me and saved rules appear once a folder allows commands.
    await screen.findByText("npm test");
    fireEvent.click(screen.getByLabelText(/^Approve for Me/));
    await screen.findByText(
      "Approve for Me is on: sandboxed commands in granted folders run without asking.",
    );
    fireEvent.click(screen.getByText("Remove"));
    await screen.findByText("Command rule removed.");
    expect(policyBodies).toEqual([{ approveForMe: true }, { id: "rule-1" }]);
    // The composer has VS Code's Approve for Me toggle, bound to the same
    // Ask Agent setting.
    const composerToggle = document.querySelector<HTMLButtonElement>(
      ".approve-for-me-toggle",
    );
    expect(composerToggle?.getAttribute("aria-pressed")).toBe("true");
    expect(composerToggle?.title).toContain("granted folders");
    fireEvent.click(composerToggle!);
    await waitFor(() =>
      expect(policyBodies.at(-1)).toEqual({ approveForMe: false }),
    );
    expect(
      fetchMock.mock.calls.some(
        ([input]) => String(input) === "/api/read-grants",
      ),
    ).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
  });

  it("renders approved Ask Agent project handoffs without direct workspace sends", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const askSnapshot = createAskAgentSessionResponse().snapshot;
    askSnapshot.ui.projectHandoff = {
      id: "handoff-1",
      sessionId: "browser-gateway:ask-agent:default",
      createdAt: 100,
      targetInstanceId: "instance-workspace",
      targetWorkspaceName: "Workspace",
      targetWorkspacePath: "/workspace/project",
      mode: "code",
      instruction: "Continue implementing the approved plan.",
      status: "pending",
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({
          currentInstanceId: "",
          instances: [
            {
              instanceId: "instance-workspace",
              workspaceName: "Workspace",
              workspacePath: "/workspace/project",
              url: "http://127.0.0.1:12345",
              pid: 123,
              port: 12345,
              protocolVersion: 1,
              startedAt: new Date().toISOString(),
              lastSeenAt: Date.now(),
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse(askSnapshot));
      }
      if (pathname === "/api/ask-agent/project-handoff/approve") {
        const next = createAskAgentSessionResponse(askSnapshot).snapshot;
        next.ui.projectHandoff = {
          ...askSnapshot.ui.projectHandoff!,
          status: "completed",
        };
        return jsonResponse({ ok: true, snapshot: next });
      }
      if (pathname === "/api/ask-agent/project-handoff/cancel") {
        const next = createAskAgentSessionResponse(askSnapshot).snapshot;
        next.ui.projectHandoff = null;
        return jsonResponse({ ok: true, snapshot: next });
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({ sessions: [] });
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({ models: [], source: "fallback", modelCount: 0 });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await screen.findByText("Project session handoff");
    expect(screen.getAllByText("Workspace").length).toBeGreaterThan(0);
    expect(screen.getByText("/workspace/project")).toBeTruthy();
    expect(screen.getByText("code")).toBeTruthy();
    expect(
      screen.getByText("Continue implementing the approved plan."),
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Approve and launch"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input, init]) => {
          if (String(input) !== "/api/ask-agent/project-handoff/approve") {
            return false;
          }
          const body = JSON.parse(
            String((init as RequestInit).body ?? "{}"),
          ) as {
            id?: string;
          };
          return body.id === "handoff-1";
        }),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/session/new"),
      ),
    ).toBe(false);
  });

  it("does not send copied Ask Agent prompts when prompt lookup or new session fails", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    let copyFirstPromptBody: { ok: boolean; prompt?: string } = { ok: false };
    let newSessionStatus = 200;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({
          sessions: [
            {
              id: "browser-gateway:ask-agent:default",
              mode: "ask",
              model: "gpt-5.3-codex",
              title: "Saved Ask Agent chat",
              messageCount: 2,
              totalInputTokens: 0,
              totalOutputTokens: 0,
              createdAt: 100,
              lastActiveAt: 200,
            },
          ],
        });
      }
      if (pathname === "/api/ask-agent/session/copy-first-prompt") {
        return jsonResponse(copyFirstPromptBody);
      }
      if (pathname === "/api/ask-agent/session/new") {
        const response = createAskAgentSessionResponse();
        response.snapshot.session.foreground.sessionId =
          "browser-gateway:ask-agent:next";
        return jsonResponse(
          newSessionStatus === 200
            ? { ok: true, snapshot: response.snapshot }
            : { ok: false },
          newSessionStatus,
        );
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({
          models: [
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              provider: "browser-gateway",
              contextWindow: 200000,
              authenticated: true,
            },
          ],
        });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      if (pathname === "/api/ask-agent/send") {
        return jsonResponse({
          ok: true,
          snapshot: createAskAgentSessionResponse().snapshot,
        });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    fireEvent.click(await screen.findByTitle("Session History"));
    await screen.findByText("Saved Ask Agent chat");
    fireEvent.click(screen.getByTitle("Copy first prompt to new session"));

    await screen.findByText(
      "Unable to copy the first prompt for this session.",
    );
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/session/new"),
      ),
    ).toBe(false);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/send"),
      ),
    ).toBe(false);

    copyFirstPromptBody = { ok: true, prompt: "Copied first prompt" };
    newSessionStatus = 500;
    fireEvent.click(screen.getByTitle("Copy first prompt to new session"));

    await screen.findByText(
      "Unable to start a new session for the copied prompt.",
    );
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/session/new"),
      ),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/send"),
      ),
    ).toBe(false);
  });

  it("surfaces actionable Ask Agent auth and catalog status without a ready banner", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(
          createAskAgentSessionResponse(createSnapshot(), [
            {
              capabilityId: "model-auth",
              state: "unavailable",
              reason: "Open a VS Code AgentLink window to grant credentials.",
            },
          ]),
        );
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({
          models: [
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              provider: "browser-gateway",
              contextWindow: 200000,
              authenticated: true,
            },
          ],
          source: "fallback",
        });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await screen.findByText("Model credentials needed");
    expect(
      screen.getByText("Open a VS Code AgentLink window to grant credentials."),
    ).toBeTruthy();
    expect(screen.queryByText("Ask Agent session is ready")).toBeNull();
    expect(screen.queryByText("Model list may be stale")).toBeNull();
  });

  it("keeps fallback model-catalog details out of the desktop surface", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const pathname = String(input).split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({
          models: [],
          source: "fallback",
          modelCount: 0,
        });
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({ sessions: [] });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
        askAgentOnly: true,
      }),
    );

    await screen.findByRole("heading", { name: "What can I help you with?" });
    expect(screen.queryByText("Model list may be stale")).toBeNull();
    expect(screen.queryByText(/VS Code AgentLink window/)).toBeNull();
  });

  it("surfaces fallback Ask Agent model catalogs after credentials are ready", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];
      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({
          models: [
            {
              id: "gpt-5.3-codex",
              displayName: "GPT-5.3 Codex",
              provider: "browser-gateway",
              contextWindow: 200000,
              authenticated: true,
            },
          ],
          source: "fallback",
        });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({ commands: [] });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await screen.findByText("Model list may be stale");
    expect(
      screen.getByText(
        "Ask Agent is using the fallback model list until a VS Code AgentLink window publishes the current catalog.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Model credentials needed")).toBeNull();
  });

  it("keeps Ask Agent pinned when non-routed instance discovery is empty", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) return jsonResponse(createSnapshot());
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Workspace",
        routeByInstance: false,
      }),
    );

    await waitFor(() => {
      expect(getInstanceTabs()).toHaveLength(1);
    });
    expect(
      screen
        .getByRole("tab", { name: /Ask Agent/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ask-agent/session"),
        ),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ui-state?instanceId="),
      ),
    ).toBe(false);
    for (const proxyablePath of [
      "/api/slash-commands",
      "/api/sessions",
      "/api/debug/refresh",
    ]) {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes(proxyablePath),
        ),
      ).toBe(false);
    }
  });

  it("isolates same-id approval cards and ignores late snapshots from the previous tab", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const firstSnapshot = createSnapshot();
    firstSnapshot.ui.approval = {
      kind: "command",
      id: "shared-approval-id",
      command: "echo workspace",
    };
    const secondSnapshot = createSnapshot();
    secondSnapshot.ui.approval = {
      kind: "command",
      id: "shared-approval-id",
      command: "echo worker",
    };
    let resolveLateWorkspace: ((response: Response) => void) | undefined;
    let workspaceRequests = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
            {
              instanceId: "instance-2",
              workspaceName: "Worker",
              workspacePath: "/worker",
              url: "http://127.0.0.1:3334",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state?instanceId=instance-1")) {
        workspaceRequests += 1;
        if (workspaceRequests <= 2) return jsonResponse(firstSnapshot);
        return await new Promise<Response>((resolve) => {
          resolveLateWorkspace = resolve;
        });
      }
      if (url.includes("/api/ui-state?instanceId=instance-2")) {
        return jsonResponse(secondSnapshot);
      }
      return jsonResponse({});
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    const workspaceInput = await screen.findByDisplayValue("echo workspace");
    fireEvent.input(workspaceInput, { target: { value: "edited workspace" } });
    fireEvent.click(await screen.findByRole("tab", { name: /^Worker/ }));

    expect(await screen.findByDisplayValue("echo worker")).toBeTruthy();
    expect(screen.queryByDisplayValue("edited workspace")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: /^Workspace/ }));
    fireEvent.click(screen.getByRole("tab", { name: /^Worker/ }));
    resolveLateWorkspace?.(jsonResponse(firstSnapshot));

    await waitFor(() => {
      expect(screen.getByDisplayValue("echo worker")).toBeTruthy();
      expect(screen.queryByDisplayValue("echo workspace")).toBeNull();
    });
  });

  it("switches realtime stream routing between workspace tabs and Ask Agent", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(MockEventSource.instances.at(-1)?.url).toBe(
        "/api/ask-agent/events",
      );
    });

    const workspaceTab = await selectWorkspaceTab();
    await waitFor(() => {
      expect(MockEventSource.instances.at(-1)?.url).toContain(
        "/events?instanceId=instance-1",
      );
    });

    fireEvent.click(screen.getByRole("tab", { name: /Ask Agent/ }));

    await waitFor(() => {
      expect(MockEventSource.instances.at(-1)?.url).toBe(
        "/api/ask-agent/events",
      );
    });
    expect(workspaceTab.getAttribute("aria-selected")).toBe("false");
    expect(
      screen
        .getByRole("tab", { name: /Ask Agent/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("paints the tab switch immediately and restores cached content after paint", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const workspaceSnapshot = createSnapshot();
    workspaceSnapshot.session.foreground.projectedMessages = [
      {
        id: "workspace-msg-1",
        role: "assistant",
        content: "Cached workspace transcript",
        timestamp: 1,
        blocks: [{ type: "text", text: "Cached workspace transcript" }],
      },
    ];
    let workspaceRequests = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) {
        workspaceRequests += 1;
        if (workspaceRequests === 1) return jsonResponse(workspaceSnapshot);
        // Never resolve again: restored content must come from the tab cache.
        return await new Promise<Response>(() => undefined);
      }
      return jsonResponse({});
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await screen.findByText("Cached workspace transcript");

    const askAgentTab = screen.getByRole("tab", { name: /Ask Agent/ });
    fireEvent.click(askAgentTab);
    expect(askAgentTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("Cached workspace transcript")).toBeNull();

    const workspaceTab = screen.getByRole("tab", { name: /Workspace/ });
    fireEvent.click(workspaceTab);
    // The switch itself commits synchronously with a lightweight loading
    // state; the cached transcript mounts a paint later.
    expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Loading session…")).toBeTruthy();
    expect(await screen.findByText("Cached workspace transcript")).toBeTruthy();
  });

  it("uses chatWorkspace from /api/instances without polling /api/ui-state for non-selected workspaces", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const uiStateUrls: string[] = [];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Alpha",
              workspacePath: "/alpha",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
              chatWorkspace: {
                controllerEpoch: "epoch-alpha",
                focusedTabId: "tab-a1",
                tabs: [
                  {
                    tabId: "tab-a1",
                    label: "Chat 1",
                    sessionId: "sess-a1",
                    title: "Alpha tab",
                    status: "idle",
                    busy: false,
                    needsAttention: false,
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) {
        uiStateUrls.push(url);
        return jsonResponse(createSnapshot());
      }
      return jsonResponse({});
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Alpha",
        routeByInstance: true,
      }),
    );

    await screen.findByText("Alpha tab");
    expect(uiStateUrls).toEqual([]);
  });

  it("does not restore cached content for a tab advertising newer activity", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const workspaceSnapshot = createSnapshot();
    workspaceSnapshot.session.foreground.projectedMessages = [
      {
        id: "workspace-msg-1",
        role: "assistant",
        content: "Stale cached workspace transcript",
        timestamp: 1,
        blocks: [{ type: "text", text: "Stale cached workspace transcript" }],
      },
    ];
    let workspaceRequests = 0;

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/ask-agent/session")) {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (url.includes("/api/ui-state")) {
        workspaceRequests += 1;
        if (workspaceRequests === 1) return jsonResponse(workspaceSnapshot);
        return await new Promise<Response>(() => undefined);
      }
      return jsonResponse({});
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const workspaceTab = await selectWorkspaceTab();
    expect(screen.queryByText("Stale cached workspace transcript")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /Ask Agent/ }));
    expect(screen.queryByText("Stale cached workspace transcript")).toBeNull();

    fireEvent.click(workspaceTab);
    expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Loading session…")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Stale cached workspace transcript")).toBeNull();
  });

  it("coalesces rapid realtime stream updates to the latest payload", async () => {
    vi.useFakeTimers();
    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
        }),
      );

      expect(MockEventSource.instances.length).toBeGreaterThan(0);
      const source = MockEventSource.instances.at(-1)!;
      const updateListener = source.addEventListener.mock.calls.find(
        ([eventName]) => eventName === "update",
      )?.[1];
      expect(updateListener).toBeTruthy();

      const buildUpdate = (text: string, id: string): string => {
        const snapshot = createAskAgentSessionResponse().snapshot;
        snapshot.session.foreground.projectedMessages = [
          {
            id,
            role: "assistant",
            content: text,
            timestamp: 1,
            blocks: [{ type: "text", text }],
          },
        ];
        return JSON.stringify(snapshot);
      };

      updateListener?.({ data: buildUpdate("First update", "update-1") });
      await act(async () => {});
      expect(screen.getByText("First update")).toBeTruthy();

      updateListener?.({ data: buildUpdate("Second update", "update-2") });
      updateListener?.({ data: buildUpdate("Third update", "update-3") });
      await act(async () => {});
      // Both land inside the coalesce window; nothing applies immediately.
      expect(screen.getByText("First update")).toBeTruthy();
      expect(screen.queryByText("Second update")).toBeNull();
      expect(screen.queryByText("Third update")).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      // Only the newest payload is parsed and rendered.
      expect(screen.getByText("Third update")).toBeTruthy();
      expect(screen.queryByText("Second update")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps missing instance tabs as disconnected before pruning them", async () => {
    vi.useFakeTimers();
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    let includeWorker = true;
    const snapshot = createSnapshot();

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
            ...(includeWorker
              ? [
                  {
                    instanceId: "instance-2",
                    workspaceName: "Worker",
                    workspacePath: "/worker",
                    url: "http://127.0.0.1:3334",
                    status: { kind: "working", label: "Working" },
                  },
                ]
              : []),
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
        }),
      );

      await waitFor(() => {
        expect(screen.getByRole("tab", { name: /Worker/ })).toBeTruthy();
      });

      includeWorker = false;
      await vi.advanceTimersByTimeAsync(5_000);

      await waitFor(() => {
        expect(
          screen.getByRole("tab", { name: /Worker/ }).textContent,
        ).toContain("Disconnected");
      });

      await vi.advanceTimersByTimeAsync(3 * 60 * 1_000);

      await waitFor(() => {
        expect(screen.queryByRole("tab", { name: /Worker/ })).toBeNull();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("switches a selected disconnected tab to a live replacement for the same workspace", async () => {
    vi.useFakeTimers();
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    let instanceGeneration: "old" | "new" = "old";
    const snapshot = createSnapshot();

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId:
            instanceGeneration === "old" ? "workspace-old" : "workspace-new",
          instances: [
            {
              instanceId:
                instanceGeneration === "old"
                  ? "workspace-old"
                  : "workspace-new",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ error: "not_found" }, 404);
    });

    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "workspace-old",
          workspaceName: "Workspace",
          routeByInstance: true,
        }),
      );

      const oldWorkspaceTab = await screen.findByRole("tab", {
        name: /Workspace/,
      });
      fireEvent.click(oldWorkspaceTab);
      await waitFor(() => {
        expect(oldWorkspaceTab.getAttribute("aria-selected")).toBe("true");
      });

      instanceGeneration = "new";
      await vi.advanceTimersByTimeAsync(5_000);

      await waitFor(() => {
        const tabs = screen.getAllByRole("tab", { name: /Workspace/ });
        expect(tabs).toHaveLength(1);
        expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
        expect(tabs[0]?.textContent).not.toContain("Disconnected");
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("selects an exact approval diff and hides ambiguous path matches", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "write",
      id: "diff-current",
      filePath: "src/file.ts",
      writeOperation: "modify",
    };
    snapshot.diffs = [
      {
        requestId: "diff-old",
        filePath: "src/file.ts",
        operation: "modify",
        originalPreview: "before old",
        proposedPreview: "after old",
        outsideWorkspace: false,
        createdAt: 1,
      },
      {
        requestId: "diff-current",
        filePath: "src/file.ts",
        operation: "modify",
        originalPreview: "before current",
        proposedPreview: "after current",
        outsideWorkspace: false,
        createdAt: 2,
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(
        screen.getByRole("tablist", { name: "Pending file diffs" }),
      ).toBeTruthy();
    });
    expect(screen.getByRole("tab", { name: /src\/file\.ts/ })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("browser-diff-viewer").textContent).toBe(
        "diff-current",
      );
    });
    expect(screen.queryByText("No pending file diffs.")).toBeNull();

    snapshot.ui.approval = {
      kind: "write",
      id: "diff-missing",
      filePath: "src/file.ts",
      writeOperation: "modify",
    };
    await act(async () => {
      MockEventSource.instances
        .at(-1)
        ?.addEventListener.mock.calls.find(
          ([eventName]) => eventName === "snapshot",
        )?.[1]?.({ data: JSON.stringify(snapshot) });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("browser-diff-viewer")).toBeNull();
      expect(
        screen.queryByRole("tablist", { name: "Pending file diffs" }),
      ).toBeNull();
      expect(
        document.getElementById("browser-instance-panel")?.className,
      ).toContain("browser-layout-chat-only");
    });
  });

  it("hides retained diffs when the selected tab has no write approval", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.session.foreground.agentWriteApproval = "session";
    snapshot.diffs = [
      {
        requestId: "diff-other-session",
        filePath: "src/other-session.ts",
        operation: "modify",
        originalPreview: "before",
        proposedPreview: "after",
        outsideWorkspace: false,
        createdAt: 1,
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "working", label: "Working" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(document.getElementById("browser-instance-panel")).toBeTruthy();
    });
    expect(screen.queryByTestId("browser-diff-viewer")).toBeNull();
    expect(
      screen.queryByRole("tablist", { name: "Pending file diffs" }),
    ).toBeNull();
    expect(
      document.getElementById("browser-instance-panel")?.className,
    ).toContain("browser-layout-chat-only");
  });

  it("opens the mobile review pane from a pending approval", async () => {
    installMatchMediaMock(true);

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "write",
      id: "approval-1",
      filePath: "src/file.ts",
      writeOperation: "modify",
    };
    snapshot.diffs = [
      {
        requestId: "diff-1",
        filePath: "src/file.ts",
        operation: "modify",
        originalPreview: "before",
        proposedPreview: "after",
        outsideWorkspace: false,
        createdAt: 1,
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    const viewDiffButton = await screen.findByRole("button", {
      name: /View diff/,
    });
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();

    fireEvent.click(viewDiffButton);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Back to chat/ })).toBeTruthy();
    });
    expect(
      screen.getAllByRole("tablist", { name: "Pending file diffs" }),
    ).toHaveLength(1);
    expect(screen.getByTestId("browser-diff-viewer").textContent).toBe(
      "diff-1",
    );
    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Back to chat/ }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /View diff/ })).toBeTruthy();
    });
  });

  it("renders Ask Agent image approvals in the Ask Agent tab and submits to the Ask Agent approval endpoint", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "write",
      id: "ask-agent-generate-image-1",
      filePath: "Generate 1 image?",
      writeOperation: "modify",
      detail:
        "Generation prompt:\nCreate an avatar\nImages: 1\nBilling: ChatGPT/Codex OAuth quota (active account)\nOutput: Ask Agent chat display only (no files will be written)",
    };
    const askAgentResponse = createAskAgentSessionResponse(snapshot);
    const approvalRequests: Array<{ url: string; body: unknown }> = [];

    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ask-agent/session")) {
          return jsonResponse(askAgentResponse);
        }
        if (url.includes("/api/ask-agent/approval")) {
          approvalRequests.push({
            url,
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
          const next = createAskAgentSessionResponse(createSnapshot());
          return jsonResponse({ ok: true, snapshot: next.snapshot });
        }
        if (url.includes("/api/instances")) {
          return jsonResponse({
            currentInstanceId: "instance-1",
            instances: [
              {
                instanceId: "instance-1",
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "idle", label: "Idle" },
              },
            ],
          });
        }
        if (url.includes("/api/slash-commands"))
          return jsonResponse({ commands: [] });
        if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
        if (url.includes("/api/models")) return jsonResponse({ models: [] });
        if (url.includes("/api/sessions"))
          return jsonResponse({ sessions: [] });
        if (url.includes("/api/debug/refresh"))
          return jsonResponse({ ok: true });
        return jsonResponse({ ok: true });
      },
    );

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Create an avatar/)).toBeTruthy();
      expect(
        screen.getByText(
          /Ask Agent chat display only \(no files will be written\)/,
        ),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() => {
      expect(approvalRequests).toHaveLength(1);
    });
    expect(approvalRequests[0]).toEqual({
      url: "/api/ask-agent/approval",
      body: expect.objectContaining({
        id: "ask-agent-generate-image-1",
        decision: "accept",
      }),
    });
  });

  it("hides the mobile View diff action for approvals without matching diffs", async () => {
    installMatchMediaMock(true);

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "command",
      id: "approval-1",
      command: "npm test",
    };
    snapshot.diffs = [
      {
        requestId: "diff-1",
        filePath: "src/file.ts",
        operation: "modify",
        originalPreview: "before",
        proposedPreview: "after",
        outsideWorkspace: false,
        createdAt: 1,
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /View diff/ })).toBeNull();
  });

  it("renders inline command file previews in browser approvals", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "command",
      id: "approval-1",
      command: "gh pr comment 1 --body-file '/tmp/agentlink-cmd/body.md'",
      inlineFiles: [
        {
          name: "body",
          path: "/tmp/agentlink-cmd/body.md",
          ext: "md",
          bytes: 19,
          sha256:
            "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          truncated: false,
          executable: false,
          preview: "hello `code` world",
        },
      ],
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByText("Attached temp files")).toBeTruthy();
    });
    expect(screen.getByText("body")).toBeTruthy();
    expect(screen.getByText(".md")).toBeTruthy();
    expect(screen.getByText(/0123456789ab/)).toBeTruthy();
    expect(screen.getByText("/tmp/agentlink-cmd/body.md")).toBeTruthy();
    expect(screen.getByText("hello `code` world")).toBeTruthy();
  });

  it("opens the mobile review pane for diff approvals matched by request id", async () => {
    installMatchMediaMock(true);

    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "write",
      id: "diff-1",
      writeOperation: "modify",
    };
    snapshot.diffs = [
      {
        requestId: "diff-1",
        filePath: "src/file.ts",
        operation: "modify",
        originalPreview: "before",
        proposedPreview: "after",
        outsideWorkspace: false,
        createdAt: 1,
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByRole("button", { name: /View diff/ }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Back to chat/ })).toBeTruthy();
    });
    expect(screen.getByTestId("browser-diff-viewer").textContent).toBe(
      "diff-1",
    );
  });

  it("keeps unmatched review content hidden when approvals and questions are pending", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const snapshot = createSnapshot();
    snapshot.ui.approval = {
      kind: "write",
      id: "approval-1",
      filePath: "src/file.ts",
      writeOperation: "modify",
    };
    snapshot.ui.question = {
      id: "question-1",
      context: "Need a decision.",
      questions: [
        {
          id: "q1",
          type: "yes_no",
          question: "Continue?",
          recommended: "Yes",
        },
      ],
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(snapshot);
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "awaiting_approval", label: "Approval" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
    });
    expect(screen.queryByText("Pending question")).toBeNull();
    expect(
      screen.queryByRole("tablist", { name: "Pending file diffs" }),
    ).toBeNull();
    expect(screen.queryByTestId("browser-diff-viewer")).toBeNull();
    expect(
      document.getElementById("browser-instance-panel")?.className,
    ).toContain("browser-layout-chat-only");
  });

  it("switches instance tabs from touch pointer taps on mobile", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    const workerTab = await screen.findByRole("tab", { name: /Worker/ });

    fireEvent.pointerDown(workerTab, {
      pointerType: "touch",
      pointerId: 1,
      clientX: 12,
      clientY: 8,
    });
    fireEvent.pointerUp(workerTab, {
      pointerType: "touch",
      pointerId: 1,
      clientX: 14,
      clientY: 9,
    });

    await waitFor(() => {
      expect(workerTab.getAttribute("aria-selected")).toBe("true");
    });
  });

  it("does not switch instance tabs from touch scroll gestures", async () => {
    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    const workspaceTab = await selectWorkspaceTab();
    const workerTab = await screen.findByRole("tab", { name: /Worker/ });

    fireEvent.pointerDown(workerTab, {
      pointerType: "touch",
      pointerId: 1,
      clientX: 12,
      clientY: 8,
    });
    fireEvent.pointerUp(workerTab, {
      pointerType: "touch",
      pointerId: 1,
      clientX: 32,
      clientY: 28,
    });

    expect(workspaceTab.getAttribute("aria-selected")).toBe("true");
    expect(workerTab.getAttribute("aria-selected")).toBe("false");
  });

  it("recovers from a stale bootstrap instance id before fetching routed sessions", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "stale-instance",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();

    await waitFor(() => {
      const fetchUrls = fetchMock.mock.calls.map(([input]) => String(input));
      expect(
        fetchUrls.some((url) =>
          url.includes("/api/models?instanceId=instance-1"),
        ),
        fetchUrls.join("\n"),
      ).toBe(true);
    });
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/sessions?instanceId=instance-1"),
      ),
    ).toBe(false);

    expect(
      screen
        .getByRole("tab", { name: /Workspace/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("aborts an in-flight HTTP snapshot when SSE delivers newer state", async () => {
    vi.useFakeTimers();
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    let snapshotSignal: AbortSignal | undefined;

    fetchMock.mockImplementation(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/ui-state")) {
          snapshotSignal = init?.signal as AbortSignal | undefined;
          return await new Promise<Response>(() => undefined);
        }
        if (url.includes("/api/instances")) {
          return jsonResponse({
            currentInstanceId: "instance-1",
            instances: [
              {
                instanceId: "instance-1",
                workspaceName: "Workspace",
                workspacePath: "/workspace",
                url: "http://127.0.0.1:3333",
                status: { kind: "working", label: "Working" },
              },
            ],
          });
        }
        return jsonResponse({});
      },
    );

    try {
      render(
        h(BrowserGatewayApp, {
          authToken: "test-token",
          currentInstanceId: "instance-1",
          workspaceName: "Workspace",
          routeByInstance: true,
        }),
      );
      await selectWorkspaceTab();
      await vi.advanceTimersByTimeAsync(500);
      expect(snapshotSignal?.aborted).toBe(false);

      const streamedSnapshot = createSnapshot();
      streamedSnapshot.session.foreground.status = "streaming";
      streamedSnapshot.session.foreground.streaming = true;
      streamedSnapshot.session.foreground.statusOverride = "SSE is newest";
      await act(async () => {
        MockEventSource.instances
          .at(-1)
          ?.addEventListener.mock.calls.find(
            ([eventName]) => eventName === "snapshot",
          )?.[1]?.({ data: JSON.stringify(streamedSnapshot) });
      });

      expect(snapshotSignal?.aborted).toBe(true);
      expect(screen.getByText("SSE is newest")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes an open background transcript when a later snapshot reports tool progress", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const startedSnapshot = createSnapshot();
    startedSnapshot.background = [
      {
        id: "bg-web-1",
        task: "Research AgentLink",
        status: "streaming",
        lifecycle: "running",
        phase: "responding",
        lastProgressAt: 1,
      },
    ];
    let webCompleted = false;

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) return jsonResponse(startedSnapshot);
      if (url.includes("/api/background/open-transcript")) {
        return jsonResponse({
          ok: true,
          transcript: {
            sessionId: "bg-web-1",
            task: "Research AgentLink",
            messages: [
              {
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: "search-live",
                    name: "web_search",
                    input: { query: "AgentLink live transcript" },
                  },
                ],
              },
              ...(webCompleted
                ? [
                    {
                      role: "user",
                      content: [
                        {
                          type: "tool_result",
                          tool_use_id: "search-live",
                          content: JSON.stringify({
                            results: [
                              {
                                url: "https://example.com/live-source",
                                title: "Live source",
                              },
                            ],
                          }),
                        },
                      ],
                    },
                    {
                      role: "assistant",
                      content: [
                        {
                          type: "text",
                          text: "The search completed.",
                        },
                      ],
                    },
                  ]
                : []),
            ],
          },
        });
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "working", label: "Working" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands"))
        return jsonResponse({ commands: [] });
      if (url.includes("/api/modes")) return jsonResponse({ modes: [] });
      if (url.includes("/api/models")) return jsonResponse({ models: [] });
      if (url.includes("/api/sessions")) return jsonResponse({ sessions: [] });
      if (url.includes("/api/debug/refresh")) return jsonResponse({ ok: true });
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByText(/Agent Fleet/));
    fireEvent.click(
      await screen.findByTitle("Open this agent's full transcript"),
    );
    const summary = await screen.findByRole("button", { name: /^web_search/ });
    expect(summary.getAttribute("aria-expanded")).toBe("false");

    const transcriptRequestsBeforeClose = fetchMock.mock.calls.filter(
      ([input]) => String(input).includes("/api/background/open-transcript"),
    ).length;
    fireEvent.click(screen.getByTitle("Close"));
    fireEvent.click(
      await screen.findByTitle("Open this agent's full transcript"),
    );
    const reopenedSummary = await screen.findByRole("button", {
      name: /^web_search/,
    });
    expect(reopenedSummary.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).includes("/api/background/open-transcript"),
        ).length,
      ).toBeGreaterThan(transcriptRequestsBeforeClose);
    });
    expect(
      screen
        .getByRole("button", { name: /^web_search/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");

    const unrelatedSnapshot = createSnapshot();
    unrelatedSnapshot.session.foreground.statusOverride = "Unrelated update";
    unrelatedSnapshot.background = [{ ...startedSnapshot.background[0]! }];
    const emitSnapshot = async (nextSnapshot: TestSnapshot) => {
      await act(async () => {
        MockEventSource.instances
          .at(-1)
          ?.addEventListener.mock.calls.find(
            ([eventName]) => eventName === "snapshot",
          )?.[1]?.({ data: JSON.stringify(nextSnapshot) });
      });
    };

    await emitSnapshot(unrelatedSnapshot);
    const transcriptRequestsBeforeUpdate = fetchMock.mock.calls.filter(
      ([input]) => String(input).includes("/api/background/open-transcript"),
    ).length;

    await emitSnapshot({
      ...unrelatedSnapshot,
      background: [{ ...startedSnapshot.background[0]! }],
    });

    expect(
      fetchMock.mock.calls.filter(([input]) =>
        String(input).includes("/api/background/open-transcript"),
      ),
    ).toHaveLength(transcriptRequestsBeforeUpdate);

    const completedSnapshot = createSnapshot();
    completedSnapshot.background = [
      {
        ...startedSnapshot.background[0]!,
        status: "idle",
        lifecycle: "completed",
        phase: "completed",
        lastProgressAt: 2,
        completedAt: 2,
      },
    ];
    webCompleted = true;

    await emitSnapshot(completedSnapshot);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).includes("/api/background/open-transcript"),
        ).length,
      ).toBeGreaterThan(transcriptRequestsBeforeUpdate);
    });
    expect(await screen.findByText("The search completed.")).toBeTruthy();
  });

  it("falls back to snapshot polling when the realtime stream errors", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const recoveredSnapshot = createSnapshot();
    recoveredSnapshot.session.foreground.status = "streaming";
    recoveredSnapshot.session.foreground.streaming = true;
    recoveredSnapshot.session.foreground.statusOverride =
      "Recovered via fallback";
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) {
        return jsonResponse(recoveredSnapshot);
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "working", label: "Working" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/modes")) {
        return jsonResponse({
          modes: [{ slug: "code", name: "Code", icon: "symbol-misc" }],
        });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({ models: [] });
      }
      if (url.includes("/api/sessions")) {
        return jsonResponse({ sessions: [] });
      }
      if (url.includes("/api/debug/refresh")) {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(MockEventSource.instances.length).toBeGreaterThan(0);
    });

    MockEventSource.instances.at(-1)?.onerror?.();

    await waitFor(() => {
      expect(screen.getByText("Recovered via fallback")).toBeTruthy();
    });

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ui-state?instanceId=instance-1"),
      ),
    ).toBe(true);
  });

  it("opens MCP panel without posting /api/send", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/ui-state"),
        ),
      ).toBe(true);
    });

    const trigger = await screen.findByTestId("trigger-mcp");
    fireEvent.click(trigger);

    await waitFor(() => {
      expect(screen.getByText("MCP Manager")).toBeTruthy();
    });

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
  });

  it("executes Ask Agent MCP slash commands through Ask Agent helper APIs", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      const pathname = url.startsWith("http")
        ? new URL(url).pathname
        : url.split("?")[0];

      if (pathname === "/api/instances") {
        return jsonResponse({ currentInstanceId: "", instances: [] });
      }
      if (pathname === "/api/ask-agent/session") {
        return jsonResponse(createAskAgentSessionResponse());
      }
      if (pathname === "/api/ask-agent/sessions") {
        return jsonResponse({ sessions: [] });
      }
      if (pathname === "/api/ask-agent/models") {
        return jsonResponse({ models: [], source: "fallback", modelCount: 0 });
      }
      if (pathname === "/api/ask-agent/slash-commands") {
        return jsonResponse({
          commands: [
            {
              name: "mcp",
              description: "Show Ask Agent MCP server connection status",
              source: "builtin",
              builtin: true,
            },
            {
              name: "mcp-config",
              description: "Show Ask Agent MCP configuration status",
              source: "builtin",
              builtin: true,
            },
            {
              name: "mcp-refresh",
              description: "Reconnect Ask Agent MCP servers",
              source: "builtin",
              builtin: true,
            },
          ],
        });
      }
      if (pathname === "/api/ask-agent/mcp-config") {
        const configSnapshot = createAskAgentMcpConfigSnapshot();
        return jsonResponse({
          ok: true,
          infos: configSnapshot.statusInfos,
          configSnapshot,
        });
      }
      if (pathname === "/api/ask-agent/mcp-refresh") {
        const configSnapshot = createAskAgentMcpConfigSnapshot();
        return jsonResponse({
          ok: true,
          infos: configSnapshot.statusInfos,
          configSnapshot,
        });
      }
      if (pathname === "/api/ask-agent/log") {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "",
        workspaceName: "Ask Agent",
        routeByInstance: true,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("slash-command-names").textContent).toContain(
        "mcp-refresh",
      );
    });

    fireEvent.click(screen.getByTestId("trigger-mcp"));
    await waitFor(() => {
      expect(screen.getByText("Ask Agent MCP Manager")).toBeTruthy();
      expect(screen.getByText("linear")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("trigger-mcp-config"));
    await waitFor(() => {
      expect(screen.getByText("Configuration sources")).toBeTruthy();
      expect(
        fetchMock.mock.calls.filter(([input]) =>
          String(input).includes("/api/ask-agent/mcp-config"),
        ).length,
      ).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText("Open raw")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/ask-agent/mcp-config/open-raw"),
      ),
    ).toBe(false);

    fireEvent.click(screen.getByTestId("trigger-mcp-refresh"));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input) === "/api/ask-agent/mcp-refresh" &&
            (init as RequestInit | undefined)?.method === "POST",
        ),
      ).toBe(true);
    });

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
  });

  it("creates a new session from the toolbar button via /api/session/new", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByTitle("New Chat")).toBeTruthy();
    });

    fireEvent.click(screen.getByTitle("New Chat"));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).includes("/api/session/new") &&
            init?.method === "POST",
        ),
      ).toBe(true);
    });

    expect(
      fetchMock.mock.calls.some(([input]) =>
        String(input).includes("/api/send"),
      ),
    ).toBe(false);
  });

  it("forwards managed-network approval evidence and the allow-once decision", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const approvalSnapshot = createSnapshot();
    approvalSnapshot.ui.approval = {
      kind: "network",
      id: "network-approval-1",
      managedNetwork: {
        requestId: "network-1",
        sessionId: "session-1",
        auditId: "audit-1",
        terminalId: "sandbox-1",
        commandId: "command-1",
        generation: 1,
        command: "npm view example version",
        cwd: "/workspace",
        host: "registry.npmjs.org",
        protocol: "https",
        port: 443,
        address: "104.16.24.34",
        family: 4,
        dnsAnswers: [
          { address: "104.16.24.34", family: 4 },
          { address: "104.16.25.34", family: 4 },
        ],
        destinationClass: "public",
      },
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) {
        return jsonResponse(approvalSnapshot);
      }
      if (url.includes("/api/approval")) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/modes")) {
        return jsonResponse({
          modes: [{ slug: "code", name: "Code", icon: "symbol-misc" }],
        });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({ models: [] });
      }
      if (url.includes("/api/sessions")) {
        return jsonResponse({ sessions: [] });
      }
      if (url.includes("/api/debug/refresh")) {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    expect(
      await screen.findByText("https://registry.npmjs.org:443"),
    ).toBeTruthy();
    expect(screen.getByText("104.16.24.34 (IPv4)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Allow Once" }));

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/approval"),
        ),
      ).toBe(true);
    });

    const approvalCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/api/approval"),
    );
    expect(JSON.parse(String(approvalCall?.[1]?.body))).toMatchObject({
      id: "network-approval-1",
      approvalKind: "network",
      decision: "allow-once",
    });
  });

  it("keeps the approval card and explains why when VS Code cannot be reached", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const approvalSnapshot = createSnapshot();
    approvalSnapshot.ui.approval = {
      kind: "command",
      id: "command-approval-1",
      command: "npm test",
      subCommands: [],
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) {
        return jsonResponse(approvalSnapshot);
      }
      if (url.includes("/api/approval")) {
        return jsonResponse(
          {
            error: "proxy_error",
            detail: "Error: connect ECONNREFUSED 127.0.0.1:50663",
          },
          502,
        );
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",
              workspaceName: "Workspace",
              workspacePath: "/workspace",
              url: "http://127.0.0.1:3333",
              status: { kind: "idle", label: "Idle" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/modes")) {
        return jsonResponse({
          modes: [{ slug: "code", name: "Code", icon: "symbol-misc" }],
        });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({ models: [] });
      }
      if (url.includes("/api/sessions")) {
        return jsonResponse({ sessions: [] });
      }
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    fireEvent.click(await screen.findByRole("button", { name: "Run" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't reach VS Code");
    expect(screen.getByRole("button", { name: "Run" })).toBeTruthy();
  });

  it("optimistically dismisses visible approval card after submitting a decision", async () => {
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const approvalSnapshot = {
      ...createSnapshot(),
      ui: {
        approval: {
          kind: "write",
          id: "approval-1",
          filePath: "src/file.ts",
          writeOperation: "modify",
        },
        question: null,
        recentEvents: [],
        mcpStatusInfos: [],
      },
    };

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/ui-state")) {
        return jsonResponse(approvalSnapshot);
      }
      if (url.includes("/api/approval")) {
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/instances")) {
        return jsonResponse({
          currentInstanceId: "instance-1",
          instances: [
            {
              instanceId: "instance-1",

              workspaceName: "Workspace",

              workspacePath: "/workspace",

              url: "http://127.0.0.1:3333",

              status: { kind: "idle", label: "Idle" },
            },

            {
              instanceId: "instance-2",

              workspaceName: "Worker",

              workspacePath: "/worker",

              url: "http://127.0.0.1:3334",

              status: { kind: "working", label: "Working" },
            },
          ],
        });
      }
      if (url.includes("/api/slash-commands")) {
        return jsonResponse({ commands: [] });
      }
      if (url.includes("/api/modes")) {
        return jsonResponse({
          modes: [{ slug: "code", name: "Code", icon: "symbol-misc" }],
        });
      }
      if (url.includes("/api/models")) {
        return jsonResponse({
          models: [
            {
              id: "claude-sonnet-4-6",
              displayName: "Claude Sonnet 4.6",
              provider: "anthropic",
              contextWindow: 200000,
              authenticated: true,
            },
          ],
        });
      }
      if (url.includes("/api/sessions")) {
        return jsonResponse({ sessions: [] });
      }
      if (url.includes("/api/debug/refresh")) {
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: true });
    });

    render(
      h(BrowserGatewayApp, {
        authToken: "test-token",
        currentInstanceId: "instance-1",
        workspaceName: "Workspace",
        routeByInstance: true,
      }),
    );

    await selectWorkspaceTab();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    });

    const approvalCall = fetchMock.mock.calls.find(([input]) =>
      String(input).includes("/api/approval"),
    );
    expect(approvalCall).toBeDefined();
    expect(JSON.parse(String(approvalCall?.[1]?.body))).toMatchObject({
      id: "approval-1",
      approvalKind: "write",
      decision: "accept",
    });
  });
});
