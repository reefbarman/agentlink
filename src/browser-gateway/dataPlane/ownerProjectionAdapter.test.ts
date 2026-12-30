import { describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "@agentlink/protocol/chat-transcript";
import {
  projectBrowserGatewayOwnerInteractionPayload,
  type BrowserGatewayOwnerInteractionPayload,
} from "./interactionPayload.js";
import { BROWSER_GATEWAY_DATA_PLANE_LIMITS } from "./limits.js";
import { BrowserGatewayProtocolError } from "./protocol.js";
import {
  displayMediaContentRevision,
  parseTranscriptBlockDetailResponse,
} from "./transcriptBlockDetail.js";
import {
  BROWSER_GATEWAY_DISPLAY_MEDIA_BLOCK_ID,
  BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
  BROWSER_GATEWAY_WORK_SUMMARY_BLOCK_ID,
} from "@agentlink/protocol/browser-gateway-transcript-message";
import type { WorkSummary } from "@agentlink/protocol/final-status";
import type { BrowserGatewayDataPlaneFeature } from "@agentlink/protocol/browser-gateway-helper-lifecycle";
import {
  BrowserGatewayOwnerProjectionAdapter,
  type BrowserGatewayOwnerProjectionPublication,
} from "./ownerProjectionAdapter.js";
import type {
  BrowserGatewayOwnerProjectionReadSet,
  BrowserGatewayOwnerProjectionSourceKind,
  BrowserGatewayOwnerProjectionSources,
} from "./ownerProjectionSources.js";

const identity = {
  helperGenerationId: "helper-generation-1",
  ownerId: "owner-1",
  ownerGenerationId: "owner-generation-1",
};

class ProjectionSources implements BrowserGatewayOwnerProjectionSources {
  captureCount = 0;
  private listener:
    | ((source: BrowserGatewayOwnerProjectionSourceKind) => void)
    | undefined;

  constructor(readonly readSet: BrowserGatewayOwnerProjectionReadSet) {}

  capture(): BrowserGatewayOwnerProjectionReadSet {
    this.captureCount += 1;
    return this.readSet;
  }

  onDidChange(
    listener: (source: BrowserGatewayOwnerProjectionSourceKind) => void,
  ): { dispose(): void } {
    this.listener = listener;
    return {
      dispose: () => {
        if (this.listener === listener) this.listener = undefined;
      },
    };
  }

  fire(source: BrowserGatewayOwnerProjectionSourceKind): void {
    this.listener?.(source);
  }
}

function message(
  id: string,
  role: ChatMessage["role"],
  content: string,
  timestamp: number,
  blocks: ChatMessage["blocks"] = [],
): ChatMessage {
  return { id, role, content, timestamp, blocks };
}

function readSet(): BrowserGatewayOwnerProjectionReadSet {
  return {
    catalog: {
      projects: [
        {
          projectId: "project-1",
          displayName: "AgentLink",
          availability: "available",
        },
      ],
      sessions: [
        {
          sessionId: "session-1",
          projectId: "project-1",
          title: "Relay work",
          mode: "code",
          model: "gpt-5.6-sol",
          messageCount: 2,
          createdAt: 500,
          updatedAt: 1_000,
        },
      ],
      defaultProjectId: "project-1",
      foregroundSessionId: "session-1",
      chatWorkspace: {
        controllerEpoch: "controller-1",
        focusedTabId: "tab-1",
        tabs: [
          {
            tabId: "tab-1",
            displayNumber: 1,
            label: "T1",
            sessionId: "session-1",
            placement: "popped",
            title: "Relay work",
            status: "queued_for_provider",
            busy: true,
            needsAttention: true,
            mode: "code",
            model: "gpt-5.6-sol",
            interactiveExecutionPhase: "queued_for_provider",
            estimatedTokens: 1_000,
            maximumTokens: 200_000,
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
      },
    },
    foreground: {
      sessionId: "session-1",
      title: "Relay work",
      originalPrompt: "Review the relay implementation",
      mode: "code",
      model: "gpt-5.6-sol",
      status: "streaming",
      interactiveExecutionPhase: "queued_for_provider",
      streaming: true,
      interrupted: true,
      estimatedTokens: 1_000,
      maximumTokens: 200_000,
      statusOverride: "Refreshing credentials…",
      thinkingEnabled: false,
      reasoningEffort: "medium",
      serviceTier: "fast",
      lastInputTokens: 101,
      lastOutputTokens: 202,
      lastCacheReadTokens: 303,
      contextBudget: {
        contextWindow: 200_000,
        maxInputTokens: 180_000,
        usedInputTokens: 101,
        outputReservation: 8_192,
        safetyBufferTokens: 4_096,
        softThresholdBudget: 144_000,
        hardBudget: 175_904,
      },
      contextHealth: {
        memory: {
          status: "ready",
          retrieval: "hybrid",
          activeRecordCount: 7,
        },
        retrieval: {
          status: "degraded",
          lexical: "ready",
          vector: "unavailable",
          structural: "ready",
          sourceCount: 12,
          chunkCount: 48,
          staleSourceCount: 2,
          reason: "Vector retrieval is unavailable.",
        },
        index: {
          status: "working",
          state: "indexing",
          current: 3,
          total: 10,
        },
      },
      condenseThreshold: 0.8,
      restoringSession: true,
      revertRecoveryNotice: {
        projectId: "project-1",
        checkpointId: "checkpoint-1",
        sessionRevision: "session-revision-1",
        workspaceRevision: "workspace-revision-1",
        startedAt: 750,
        title: "Recovery required",
        message: "Restore the reverted workspace state.",
      },
      messages: [
        message("message-user", "user", "Implement the relay", 800),
        message("message-assistant", "assistant", "", 900, [
          {
            type: "thinking",
            id: "thinking-1",
            text: "PRIVATE_THOUGHT",
            complete: true,
          },
          {
            type: "tool_call",
            id: "tool-1",
            name: "read_file",
            inputJson: '{"secret":"PRIVATE_INPUT"}',
            result: "PRIVATE_TOOL_RESULT",
            resultImages: [{ mimeType: "image/png", data: "PRIVATE_IMAGE" }],
            complete: true,
          },
          { type: "text", text: "Visible response" },
        ]),
      ],
      earlierCursor: "cursor-1",
      hasEarlier: true,
      cursorBeforeMessage: (messageId) => `before:${messageId}`,
      queue: [{ id: "queued-1", text: "Queued follow-up" }],
      todos: [
        {
          id: "todo-1",
          content: "Implement adapter",
          activeForm: "Implementing adapter",
          status: "in_progress",
          children: [
            {
              id: "todo-child",
              content: "Add tests",
              activeForm: "Adding tests",
              status: "pending",
            },
          ],
        },
      ],
    },
    interaction: {
      requestId: "approval-1",
      kind: "approval",
      backgroundTask: "Review relay",
      payload: {
        approval: {
          id: "approval-1",
          kind: "command",
          command: "npm test",
        },
        question: null,
        questionProgress: null,
        formElicitation: null,
        urlElicitation: null,
      },
    },
    background: [
      {
        sessionId: "background-1",
        title: "Review",
        status: "streaming",
        updatedAt: 950,
      },
    ],
    fleet: [],
    diffs: [
      {
        requestId: "diff-1",
        filePath: "src/browser-gateway/dataPlane/ownerProjectionAdapter.ts",
        operation: "modify",
        outsideWorkspace: false,
        createdAt: 925,
      },
    ],
    repository: {
      projectId: "project-1",
      branch: "feature/data-plane",
      dirty: true,
    },
    theme: {
      cssVariables: {
        "--vscode-editor-background": "#1e1e1e",
        "--vscode-foreground": "#cccccc",
        "--private-variable": "PRIVATE_THEME_VALUE",
      },
      colorScheme: "dark",
    },
    modelCatalogRevision: "models-1",
    pluginCatalogRevision: "plugins-1",
    mcp: [
      { name: "connected-server", status: "connected" },
      { name: "disabled-server", status: "disabled" },
    ],
    policies: {
      agentWriteApproval: "prompt",
      commandApprovalPolicy: "safe",
      approvalPolicy: "on-request",
      approvalReviewer: "user",
      executionPreset: "native-manual",
      configuredCommandApprovalPolicy: "safe",
    },
  };
}

function makeAdapter(
  sources: ProjectionSources,
  options: {
    now?: () => number;
    dataPlaneFeatures?: readonly BrowserGatewayDataPlaneFeature[];
  } = {},
) {
  return new BrowserGatewayOwnerProjectionAdapter(sources, identity, {
    now: options.now ?? (() => 1_000),
    createId: (kind, sequence) => `${kind}-${sequence}`,
    dataPlaneFeatures: options.dataPlaneFeatures,
  });
}

describe("BrowserGatewayOwnerProjectionAdapter", () => {
  it("only advertises saved audio to capable clients without revealing the path", () => {
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        message("audio", "assistant", "", 800, [
          {
            type: "tool_call",
            id: "clip",
            name: "generate_audio",
            complete: true,
            inputJson: "{}",
            result: '{"status":"accepted","path":"private.wav"}',
          },
        ]),
      ],
    };
    const project = (enabled: boolean) =>
      makeAdapter(new ProjectionSources(source), {
        dataPlaneFeatures: enabled
          ? ["transcript-block-detail-v1", "transcript-audio-badge-v1"]
          : ["transcript-block-detail-v1"],
      }).getCheckpoint().transcript.messages[0]?.blocks[0];
    expect(project(false)).not.toHaveProperty("detail.audioCount");
    expect(project(true)).toHaveProperty("detail.audioCount", 1);
    expect(JSON.stringify(project(true))).not.toContain("private.wav");
  });

  it("preserves resource-watch state and untrusted provenance through checkpoints and updates", () => {
    const source = readSet();
    const watches = [
      {
        server: "mail",
        uri: "mail://inbox/tab-1",
        mode: "wake" as const,
        paused: true,
        reason: "Stopped by user",
        pending: true,
        updatedAt: 945,
      },
    ];
    const provenance = {
      id: "resource-update-7",
      server: "mail",
      uri: "mail://inbox/tab-1",
      receivedAt: 940,
    };
    source.foreground = {
      ...source.foreground!,
      mcpResourceWatches: watches,
      messages: [
        {
          ...message(
            "resource-message",
            "warning",
            "Untrusted resource text",
            945,
          ),
          mcpResourceUpdate: provenance,
        },
      ],
    };
    const sources = new ProjectionSources(source);
    const legacy = makeAdapter(sources);
    expect(legacy.getCheckpoint().foreground).not.toHaveProperty(
      "mcpResourceWatches",
    );
    expect(legacy.getCheckpoint().transcript.messages[0]).not.toHaveProperty(
      "mcpResourceUpdate",
    );
    legacy.dispose();
    const adapter = makeAdapter(sources, {
      dataPlaneFeatures: ["mcp-resource-updates-v1"],
    });
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);
    const checkpoint = adapter.getCheckpoint();
    expect(checkpoint.foreground?.mcpResourceWatches).toEqual(watches);
    expect(checkpoint.transcript.messages[0]).toMatchObject({
      role: "warning",
      mcpResourceUpdate: provenance,
    });
    expect(checkpoint.transcript.messages[0]).not.toHaveProperty("origin");

    source.foreground.mcpResourceWatches = [
      { ...watches[0], paused: false, pending: false },
    ];
    source.foreground.messages = [
      {
        ...source.foreground.messages[0],
        mcpResourceUpdate: { ...provenance, id: "resource-update-8" },
      },
    ];
    sources.fire("foreground");
    expect(
      publications.some(
        (publication) =>
          publication.kind === "event" &&
          JSON.stringify(publication.event).includes("resource-update-8"),
      ),
    ).toBe(true);
    const updated = adapter.getCheckpoint();
    expect(updated.foreground?.mcpResourceWatches).toEqual(
      source.foreground.mcpResourceWatches,
    );
    expect(updated.transcript.messages[0].revision).not.toBe(
      checkpoint.transcript.messages[0].revision,
    );
    expect(updated.transcript.messages[0].mcpResourceUpdate?.id).toBe(
      "resource-update-8",
    );
    source.foreground.mcpResourceWatches = [];
    sources.fire("foreground");
    expect(adapter.getCheckpoint().foreground?.mcpResourceWatches).toEqual([]);
    adapter.dispose();
  });

  it("relays agent communication, handoff, and background-agent context when negotiated", () => {
    const source = readSet();
    const coordination = {
      requestId: "request-1",
      backgroundSessionId: "background-1",
      task: "Review auth",
      kind: "question" as const,
      context: "Needs a decision",
      questions: [
        {
          id: "path",
          question: "Which file?",
          options: ["a.ts", "b.ts"],
        },
      ],
    };
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("handoff", "user", "Continue", 900),
          handoff: {
            sourceSessionId: "session-0",
            sourceTitle: "Earlier work",
            handoffId: "handoff-1",
          },
        },
        {
          ...message("coordination", "user", "Agent needs an answer", 910),
          coordination,
        },
        message("reply", "assistant", "", 920, [
          {
            type: "tool_call",
            id: "call-reply",
            name: "respond_to_background_question",
            inputJson: JSON.stringify({
              request_id: "request-1",
              answers: { path: ["a.ts", "b.ts"] },
              notes: { path: "Prefer a.ts" },
            }),
            result: JSON.stringify({ accepted: true }),
            complete: true,
          },
          {
            type: "bg_agent",
            sessionId: "background-1",
            task: "Review auth",
            message: "Review the auth module",
            routingReason: "taskClass review_code",
          },
        ]),
      ],
    };
    const sources = new ProjectionSources(source);

    const legacy = makeAdapter(sources).getCheckpoint().transcript.messages;
    expect(legacy[0]).not.toHaveProperty("handoff");
    expect(legacy[1]).not.toHaveProperty("coordination");
    expect(legacy[2].blocks[0]).not.toHaveProperty("coordinationReply");
    expect(legacy[2].blocks[1]).not.toHaveProperty("message");
    expect(legacy[2].blocks[1]).not.toHaveProperty("routingReason");

    const messages = makeAdapter(sources, {
      dataPlaneFeatures: ["transcript-agent-context-v1"],
    }).getCheckpoint().transcript.messages;
    expect(messages[0].handoff).toEqual({
      sourceSessionId: "session-0",
      sourceTitle: "Earlier work",
      handoffId: "handoff-1",
    });
    expect(messages[1].coordination).toEqual(coordination);
    expect(messages[2].blocks[0]).toMatchObject({
      type: "tool_call",
      coordinationReply: {
        requestId: "request-1",
        status: "answered",
        answers: { path: "a.ts, b.ts" },
        notes: { path: "Prefer a.ts" },
      },
    });
    expect(messages[2].blocks[1]).toMatchObject({
      type: "bg_agent",
      message: { kind: "inline", text: "Review the auth module" },
      routingReason: "taskClass review_code",
    });
  });

  it("omits resource fields for existing sources without resource watches", () => {
    const adapter = makeAdapter(new ProjectionSources(readSet()));
    const checkpoint = adapter.getCheckpoint();
    expect(checkpoint.foreground).not.toHaveProperty("mcpResourceWatches");
    expect(checkpoint.transcript.messages[0]).not.toHaveProperty(
      "mcpResourceUpdate",
    );
    adapter.dispose();
  });

  it("relays a final-marker work summary as a lazily loaded reference only to helpers that advertise it", () => {
    const workSummary: WorkSummary = {
      version: 1,
      id: "summary-1",
      capturedAt: 900,
      sessionSameAsSince: true,
      sinceSummary: {
        files: [
          {
            path: "src/a.ts",
            absolutePath: "/repo/src/a.ts",
            operation: "modified",
            editCount: 2,
            diskCheck: "matches",
            segments: [
              {
                added: 1,
                removed: 1,
                hunks: [
                  {
                    oldStart: 1,
                    oldLines: 1,
                    newStart: 1,
                    newLines: 1,
                    lines: ["-old", "+new"],
                  },
                ],
              },
            ],
          },
        ],
        coverageNotes: ["shell_commands"],
      },
    };
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("message-assistant", "assistant", "done", 800),
          finalMarker: {
            status: "completed",
            summary: "Done",
            source: "tool",
            workSummary,
          },
        },
      ],
    };

    const legacy = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-block-detail-v1"],
    });
    expect(
      legacy.getCheckpoint().transcript.messages[0]?.finalMarker,
    ).not.toHaveProperty("workSummary");

    const adapter = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: [
        "transcript-block-detail-v1",
        "transcript-work-summary-v1",
      ],
    });
    const projected = adapter.getCheckpoint().transcript.messages[0];
    const reference = projected?.finalMarker?.workSummary;
    expect(reference).toEqual({ contentRevision: expect.any(Number) });
    // The inline reference carries no paths or diff text.
    expect(JSON.stringify(projected?.finalMarker)).not.toContain("src/a.ts");

    const request = {
      kind: "transcript.block-detail" as const,
      sessionId: source.foreground.sessionId,
      messageId: "message-assistant",
      blockId: BROWSER_GATEWAY_WORK_SUMMARY_BLOCK_ID,
      contentRevision: reference!.contentRevision,
      resource: { kind: "work-summary" as const, index: 0 },
    };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(request),
        request,
      ),
    ).toEqual({ request, state: "work_summary", summary: workSummary });

    const stale = {
      ...request,
      contentRevision: reference!.contentRevision + 1,
    };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(stale),
        stale,
      ).state,
    ).toBe("stale_revision");
    expect(
      parseTranscriptBlockDetailResponse(
        legacy.getBlockDetailContent(request),
        request,
      ).state,
    ).toBe("not_found");
  });

  it("negotiates lazy final results and serves full details without inline payloads", () => {
    const source = readSet();
    const result = {
      type: "patch" as const,
      summary: "Distinct result",
      files: ["src/private-detail.ts"],
      verification: "focused tests passed",
    };
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("message-assistant", "assistant", "done", 800),
          finalMarker: {
            status: "completed",
            source: "tool",
            summary: "Done",
            result,
          },
        },
      ],
    };
    const legacy = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-block-detail-v1"],
    });
    const noDetails = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-final-result-v1"],
    });
    for (const adapter of [legacy, noDetails]) {
      expect(
        adapter.getCheckpoint().transcript.messages[0]?.finalMarker,
      ).not.toHaveProperty("result");
    }
    const sources = new ProjectionSources(source);
    const adapter = makeAdapter(sources, {
      dataPlaneFeatures: [
        "transcript-block-detail-v1",
        "transcript-final-result-v1",
      ],
    });
    const reference =
      adapter.getCheckpoint().transcript.messages[0]?.finalMarker?.result;
    expect(reference).toEqual({ contentRevision: expect.any(Number) });
    expect(JSON.stringify(adapter.getCheckpoint())).not.toContain(
      "private-detail",
    );
    const request = {
      kind: "transcript.block-detail" as const,
      sessionId: source.foreground.sessionId,
      messageId: "message-assistant",
      blockId: BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
      contentRevision: reference!.contentRevision,
      resource: { kind: "final-result" as const, index: 0 },
    };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(request),
        request,
      ),
    ).toEqual({ request, state: "final_result", result });
    for (const disabled of [legacy, noDetails]) {
      expect(
        parseTranscriptBlockDetailResponse(
          disabled.getBlockDetailContent(request),
          request,
        ).state,
      ).toBe("not_found");
    }
    const stale = { ...request, contentRevision: request.contentRevision + 1 };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(stale),
        stale,
      ).state,
    ).toBe("stale_revision");
    const missing = { ...request, messageId: "missing" };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(missing),
        missing,
      ).state,
    ).toBe("not_found");
    sources.readSet.foreground!.messages = [
      {
        ...source.foreground.messages[0]!,
        finalMarker: {
          status: "completed",
          source: "tool",
          result: { ...result, verification: "new verification" },
        },
      },
    ];
    const updated =
      adapter.getCheckpoint().transcript.messages[0]?.finalMarker?.result;
    expect(updated?.contentRevision).not.toBe(reference?.contentRevision);
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(request),
        request,
      ).state,
    ).toBe("stale_revision");
  });

  it("relays the final-marker ask duration only to helpers that advertise it", () => {
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("message-assistant", "assistant", "done", 800),
          finalMarker: {
            status: "completed",
            summary: "Done",
            source: "tool",
            elapsedMs: 252_000,
          },
        },
      ],
    };

    const legacy = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-block-detail-v1"],
    });
    expect(
      legacy.getCheckpoint().transcript.messages[0]?.finalMarker,
    ).not.toHaveProperty("elapsedMs");

    const adapter = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-final-elapsed-v1"],
    });
    expect(
      adapter.getCheckpoint().transcript.messages[0]?.finalMarker?.elapsedMs,
    ).toBe(252_000);
  });

  it("forwards queue interjection state only to helpers that advertise it", () => {
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      queue: [{ id: "queued-1", text: "Next", interjectionReady: true }],
    };

    const legacy = makeAdapter(new ProjectionSources(source)).getCheckpoint();
    expect(legacy.ui.queue[0]).not.toHaveProperty("interjectionReady");

    const adapter = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["queue-interjection-v1"],
    });
    expect(adapter.getCheckpoint().ui.queue[0]).toEqual({
      itemId: "queued-1",
      summary: "Next",
      state: "queued",
      interjectionReady: true,
    });
  });

  it("forwards running tool progress only to helpers that advertise it", () => {
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("message-assistant", "assistant", "", 800),
          blocks: [
            {
              type: "tool_call",
              id: "call-1",
              name: "linear__sync",
              inputJson: "{}",
              result: "",
              complete: false,
              progress: {
                progress: 2,
                total: 5,
                message: "x".repeat(1_200),
              },
            },
          ],
        },
      ],
    };

    const legacy = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-block-detail-v1"],
    });
    expect(
      legacy.getCheckpoint().transcript.messages[0]?.blocks[0],
    ).not.toHaveProperty("progress");

    const adapter = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-tool-progress-v1"],
    });
    expect(
      adapter.getCheckpoint().transcript.messages[0]?.blocks[0],
    ).toMatchObject({
      type: "tool_call",
      progress: { progress: 2, total: 5, message: "x".repeat(1_000) },
    });
  });

  it("forwards bounded web image attribution only to helpers that advertise it", () => {
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("message-assistant", "assistant", "here it is", 800),
          displayMedia: {
            images: [
              {
                name: "cover.jpg",
                mimeType: "image/jpeg",
                src: "data:image/jpeg;base64,AAAA",
                attribution: {
                  origin: "web_page",
                  sourceUrl: "https://example.com/album",
                  imageUrl: "https://user:pass@cdn.example.com/cover.jpg",
                  title: "Album\u0000cover",
                },
              },
            ],
            documents: [],
          },
        },
      ],
    };

    const withoutAttribution = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: [
        "transcript-block-detail-v1",
        "transcript-display-media-v1",
      ],
    }).getCheckpoint().transcript.messages[0];
    expect(withoutAttribution?.displayMedia?.images[0]).toEqual({
      name: "cover.jpg",
      mimeType: "image/jpeg",
    });

    const withAttribution = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: [
        "transcript-block-detail-v1",
        "transcript-display-media-v1",
        "transcript-image-attribution-v1",
      ],
    }).getCheckpoint().transcript.messages[0];
    expect(withAttribution?.displayMedia?.images[0]).toEqual({
      name: "cover.jpg",
      mimeType: "image/jpeg",
      attribution: {
        origin: "web_page",
        sourceUrl: "https://example.com/album",
        title: "Album cover",
      },
    });
  });

  it("projects byte-free display media and serves images through display-image detail", () => {
    const imageSrc = "data:image/png;base64,U0NSRUVOU0hPVA==";
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        {
          ...message("message-user", "user", "what is this?", 800),
          displayMedia: {
            images: [
              { name: "image.png", mimeType: "image/png", src: imageSrc },
            ],
            documents: [{ name: "notes.pdf", mimeType: "application/pdf" }],
          },
        },
      ],
    };

    const legacy = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["transcript-block-detail-v1"],
    }).getCheckpoint();
    expect(legacy.transcript.messages[0]).not.toHaveProperty("displayMedia");

    const adapter = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: [
        "transcript-block-detail-v1",
        "transcript-display-media-v1",
      ],
    });
    const projected = adapter.getCheckpoint().transcript.messages[0];
    expect(projected?.displayMedia).toEqual({
      contentRevision: expect.any(Number),
      images: [{ name: "image.png", mimeType: "image/png" }],
      documents: [{ name: "notes.pdf", mimeType: "application/pdf" }],
    });
    expect(JSON.stringify(projected)).not.toContain("U0NSRUVOU0hPVA");

    const request = {
      kind: "transcript.block-detail" as const,
      sessionId: "session-1",
      messageId: "message-user",
      blockId: BROWSER_GATEWAY_DISPLAY_MEDIA_BLOCK_ID,
      contentRevision: projected!.displayMedia!.contentRevision,
      resource: { kind: "display-image" as const, index: 0 },
    };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(request),
        request,
      ),
    ).toMatchObject({
      state: "media",
      mimeType: "image/png",
      data: "U0NSRUVOU0hPVA==",
      name: "image.png",
    });
    const stale = { ...request, contentRevision: request.contentRevision + 1 };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(stale),
        stale,
      ).state,
    ).toBe("stale_revision");
    const missing = { ...request, resource: { ...request.resource, index: 1 } };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(missing),
        missing,
      ).state,
    ).toBe("not_found");
  });

  it("resolves details for messages outside the foreground session", () => {
    const sources = new ProjectionSources(readSet());
    const findTranscriptMessage = vi.fn(() => ({
      id: "t3",
      role: "user" as const,
      content: "",
      timestamp: 0,
      blocks: [],
      displayMedia,
    }));
    const displayMedia = {
      images: [
        {
          name: "a.png",
          mimeType: "image/png",
          src: "data:image/png;base64,QUJD",
        },
      ],
      documents: [],
    };
    const adapter = makeAdapter(
      Object.assign(sources, { findTranscriptMessage }),
    );
    const request = {
      kind: "transcript.block-detail" as const,
      sessionId: "detached-session",
      messageId: "t3",
      blockId: BROWSER_GATEWAY_DISPLAY_MEDIA_BLOCK_ID,
      contentRevision: displayMediaContentRevision(displayMedia),
      resource: { kind: "display-image" as const, index: 0 },
    };
    expect(
      parseTranscriptBlockDetailResponse(
        adapter.getBlockDetailContent(request),
        request,
      ),
    ).toMatchObject({ state: "media", data: "QUJD" });
    expect(findTranscriptMessage).toHaveBeenCalledWith(
      "detached-session",
      "t3",
    );
  });

  it("capability-gates typed background result fields", () => {
    const source = readSet();
    source.foreground = {
      ...source.foreground!,
      messages: [
        ...source.foreground!.messages,
        message("background-result", "assistant", "", 950, [
          {
            type: "bg_agent_result",
            sessionId: "background-1",
            task: "Review",
            status: "error",
            resultState: "incomplete_expected_result",
            terminalReason: "incomplete_expected_result",
            partialOutput: "Recovered partial findings",
            retrySafe: true,
            agentRetryable: false,
          },
        ]),
      ],
    };

    const legacy = makeAdapter(new ProjectionSources(source)).getCheckpoint();
    const capable = makeAdapter(new ProjectionSources(source), {
      dataPlaneFeatures: ["typed-background-results-v1"],
    }).getCheckpoint();
    const legacyBlock = legacy.transcript.messages
      .flatMap((message) => message.blocks)
      .find((block) => block.type === "bg_agent_result");
    const capableBlock = capable.transcript.messages
      .flatMap((message) => message.blocks)
      .find((block) => block.type === "bg_agent_result");

    expect(legacyBlock).toEqual(
      expect.objectContaining({
        type: "bg_agent_result",
        status: "error",
      }),
    );
    expect(legacyBlock).not.toHaveProperty("resultState");
    expect(legacyBlock).not.toHaveProperty("partialOutput");
    expect(legacyBlock).toMatchObject({
      result: {
        kind: "inline",
        text: "Recovered partial findings",
      },
    });
    expect(capableBlock).toMatchObject({
      type: "bg_agent_result",
      status: "error",
      resultState: "incomplete_expected_result",
      terminalReason: "incomplete_expected_result",
      partialOutput: {
        kind: "inline",
        text: "Recovered partial findings",
      },
      retrySafe: true,
      agentRetryable: false,
    });
  });

  it("does no projection work without demand and starts each demand period with a checkpoint", () => {
    const sources = new ProjectionSources(readSet());
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));

    sources.fire("foreground");
    expect(sources.captureCount).toBe(0);
    expect(publications).toEqual([]);

    adapter.setDemanded(true);
    expect(sources.captureCount).toBe(1);
    expect(publications).toHaveLength(1);
    expect(publications[0]).toMatchObject({
      kind: "checkpoint",
      checkpoint: { checkpointSequence: 1, checkpointId: "checkpoint-1" },
    });

    adapter.setDemanded(false);
    sources.fire("theme");
    expect(sources.captureCount).toBe(1);

    adapter.setDemanded(true);
    expect(sources.captureCount).toBe(2);
    expect(publications.at(-1)).toMatchObject({ kind: "checkpoint" });
  });

  it("publishes concurrent browser interaction state through one detail handle", () => {
    const payload: BrowserGatewayOwnerInteractionPayload = {
      approval: {
        id: "approval-1",
        kind: "command",
        command: "npm test",
        toolOrigin: "acp",
        subCommands: [
          {
            command: "npm test",
            existingRule: {
              pattern: "npm test",
              mode: "exact",
              decision: "allow",
              scope: "project",
            },
          },
        ],
        commandReview: {
          status: "reviewed",
          outcome: "deny",
          risk: "medium",
          userAuthorization: "low",
          rationale: "The command needs human confirmation.",
          model: "review-model",
        },
        humanOnlyReason: "Native execution requires human approval.",
        recoveryAttempt: {
          denialOperation: "ipc-connect",
          denialReason: "Sandbox denied host IPC",
          firstAttemptRoute: "sandbox",
          commandSent: true,
          processLaunched: true,
          mayHaveSideEffects: true,
        },
        security: {
          auditId: "audit-sandbox-1",
          route: "sandbox",
          executionSurface: "verified-sandbox",
          confinement: "verified-baseline",
          routeReason: "verified-local-macos",
          approvalPolicySnapshot: "on-request",
          approvalReviewerSnapshot: "auto-review",
          executionPresetSnapshot: "workspace-write",
          requiredAuthority: "sandbox",
          permissionIntent: "default",
          approvalRequirement: "policy",
          authorityReason: "approval-policy",
          commandApprovalPolicySnapshot: "approve-for-me",
          executionPolicy: "sandbox-baseline-v2",
          preparedAt: 900,
          sandbox: {
            attestationId: "attestation-1",
            attestationVersion: "sandbox-behavior-v3",
            policyVersion: "2026-07.sandbox.v4",
            profileId: "workspace-write",
            backend: "seatbelt",
            architecture: "arm64",
            capabilities: {
              backend: "seatbelt",
              processTree: true,
              filesystemRead: "host-visible",
              filesystemWrite: "strict",
              network: "loopback",
              privateHome: false,
              privateTmp: false,
              hostIpcBlocked: false,
              resourceLimits: "partial",
              warnings: ["Listener binding is blocked."],
            },
            grant: {
              grantId: "grant-1",
              auditId: "grant-audit-1",
            },
            environmentPolicy: {
              inherit: "core",
              ignoreDefaultExcludes: false,
              exclude: ["SECRET"],
              setKeys: ["PATH"],
              includeOnly: [],
              useProfile: false,
            },
            capabilityRequest: {
              readPaths: ["/workspace/readable"],
              writePaths: ["/workspace/writable"],
              networkDomains: ["example.com"],
              unrestrictedPublicNetwork: true,
              privateNetworkTargets: ["127.0.0.1"],
              allowLocalBinding: true,
            },
          },
        },
      },
      question: {
        id: "question-1",
        toolCallId: "tool-question-1",
        context: "Choose whether to continue.",
        questions: [{ id: "continue", type: "yes_no", question: "Continue?" }],
      },
      questionProgress: {
        id: "question-1",
        step: 0,
        answers: { continue: true },
        notes: { continue: "Confirmed" },
        origin: "browser",
      },
      formElicitation: {
        id: "form-1",
        serverName: "example-mcp",
        message: "Choose a branch.",
        fields: [
          {
            name: "branch",
            title: "Branch",
            kind: "string",
            required: true,
          },
        ],
      },
      urlElicitation: {
        id: "url-1",
        serverName: "example-mcp",
        message: "Open the authorization page.",
        url: "https://example.com/authorize",
        elicitationId: "elicitation-1",
        origin: "https://example.com",
        host: "example.com",
        isLocalAddress: false,
      },
    };
    const value = readSet();
    value.interaction = {
      requestId: payload.approval!.id,
      kind: "approval",
      payload,
    };
    const adapter = makeAdapter(new ProjectionSources(value));
    const publication = adapter.getCheckpointPublication();
    const handle = publication.checkpoint.ui.interaction?.detailHandle;

    expect(handle).toMatchObject({
      kind: "interaction",
      helperGenerationId: identity.helperGenerationId,
      ownerId: identity.ownerId,
      ownerGenerationId: identity.ownerGenerationId,
      mediaType: "application/json; charset=utf-8",
    });
    const detail = publication.details?.find(
      (candidate) => candidate.handle.handleId === handle?.handleId,
    );
    expect(JSON.parse(new TextDecoder().decode(detail?.content))).toEqual(
      payload,
    );
    adapter.dispose();
  });

  it("preserves valid optional sandbox evidence and omits absent or malformed evidence", () => {
    const payload = (sandbox: Record<string, unknown>) => ({
      approval: {
        id: "approval-optional-evidence",
        kind: "command" as const,
        security: {
          auditId: "audit-optional-evidence",
          route: "sandbox" as const,
          executionSurface: "verified-sandbox" as const,
          confinement: "verified-baseline" as const,
          routeReason: "verified-local-macos" as const,
          approvalPolicySnapshot: "on-request" as const,
          approvalReviewerSnapshot: "auto-review" as const,
          executionPresetSnapshot: "workspace-write" as const,
          requiredAuthority: "sandbox" as const,
          permissionIntent: "default" as const,
          approvalRequirement: "policy" as const,
          authorityReason: "approval-policy" as const,
          commandApprovalPolicySnapshot: "approve-for-me" as const,
          executionPolicy: "sandbox-baseline-v2" as const,
          preparedAt: 900,
          sandbox: {
            attestationId: "attestation-optional-evidence",
            attestationVersion: "sandbox-behavior-v3",
            policyVersion: "2026-07.sandbox.v4",
            profileId: "workspace-write",
            backend: "seatbelt" as const,
            architecture: "arm64" as const,
            capabilities: {
              backend: "seatbelt",
              processTree: true,
              filesystemRead: "host-visible" as const,
              filesystemWrite: "strict" as const,
              network: "loopback" as const,
              privateHome: false,
              privateTmp: false,
              hostIpcBlocked: false,
              resourceLimits: "partial" as const,
              warnings: [],
            },
            ...sandbox,
          },
        },
      },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    });
    const valid = projectBrowserGatewayOwnerInteractionPayload(
      payload({
        grant: { grantId: "grant-1", auditId: "grant-audit-1" },
        environmentPolicy: {
          inherit: "core",
          ignoreDefaultExcludes: false,
          exclude: ["SECRET"],
          setKeys: ["PATH"],
          includeOnly: [],
          useProfile: false,
        },
        capabilityRequest: {
          unrestrictedPublicNetwork: true,
          allowLocalBinding: true,
        },
      }),
    );
    expect(valid?.approval?.security?.sandbox).toMatchObject({
      grant: { grantId: "grant-1", auditId: "grant-audit-1" },
      environmentPolicy: { inherit: "core", exclude: ["SECRET"] },
      capabilityRequest: {
        unrestrictedPublicNetwork: true,
        allowLocalBinding: true,
      },
    });

    const absent = projectBrowserGatewayOwnerInteractionPayload(payload({}));
    expect(absent?.approval?.security?.sandbox).not.toHaveProperty("grant");
    expect(absent?.approval?.security?.sandbox).not.toHaveProperty(
      "environmentPolicy",
    );
    expect(absent?.approval?.security?.sandbox).not.toHaveProperty(
      "capabilityRequest",
    );

    const malformed = projectBrowserGatewayOwnerInteractionPayload(
      payload({
        grant: { grantId: 1, auditId: false },
        environmentPolicy: { inherit: "future" },
        capabilityRequest: { allowLocalBinding: "yes" },
      }),
    );
    expect(malformed?.approval?.id).toBe("approval-optional-evidence");
    expect(malformed?.approval?.security?.sandbox).not.toHaveProperty("grant");
    expect(malformed?.approval?.security?.sandbox).not.toHaveProperty(
      "environmentPolicy",
    );
    expect(malformed?.approval?.security?.sandbox).not.toHaveProperty(
      "capabilityRequest",
    );
  });

  it("forwards managed-network destination evidence and Guardian review", () => {
    const managedNetwork = {
      requestId: "network-1",
      sessionId: "session-1",
      auditId: "audit-network-1",
      terminalId: "sandbox-1",
      commandId: "command-1",
      generation: 2,
      command: "bash check.sh",
      cwd: "/workspace",
      reason: "Check site",
      host: "www.example.com",
      protocol: "tcp" as const,
      port: 443,
      address: "34.160.232.4",
      family: 4 as const,
      dnsAnswers: [{ address: "34.160.232.4", family: 4 as const }],
      destinationClass: "public" as const,
    };
    const networkReview = {
      status: "reviewed" as const,
      outcome: "deny" as const,
      risk: "medium" as const,
      userAuthorization: "unknown" as const,
      rationale: "Unfamiliar destination.",
      model: "guardian",
    };
    const payload = (approval: Record<string, unknown>) => ({
      approval: { id: "network-approval-1", kind: "network", ...approval },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    });

    const projected = projectBrowserGatewayOwnerInteractionPayload(
      payload({ managedNetwork, networkReview }) as never,
    );
    expect(projected?.approval?.managedNetwork).toEqual(managedNetwork);
    expect(projected?.approval?.networkReview).toEqual(networkReview);

    const malformed = projectBrowserGatewayOwnerInteractionPayload(
      payload({
        managedNetwork: { ...managedNetwork, family: 5 },
        networkReview: { ...networkReview, status: "future" },
      }) as never,
    );
    expect(malformed?.approval?.id).toBe("network-approval-1");
    expect(malformed?.approval).not.toHaveProperty("managedNetwork");
    expect(malformed?.approval).not.toHaveProperty("networkReview");
  });

  it("projects lifecycle hook approvals with their exact decisions", () => {
    const payload: BrowserGatewayOwnerInteractionPayload = {
      approval: {
        id: "hook-approval",
        kind: "hook",
        command: "node .agentlink/hooks/check.js",
        detail: "Definition hash: abc123",
        hookChoices: [
          { label: "Run Once", value: "allow-once", isPrimary: true },
          { label: "Trust Definition", value: "trust-definition" },
          { label: "Disable Hook", value: "disable", isDanger: true },
        ],
      },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    };
    const value = readSet();
    value.interaction = {
      requestId: "hook-approval",
      kind: "approval",
      payload,
    };
    const adapter = makeAdapter(new ProjectionSources(value));
    const publication = adapter.getCheckpointPublication();
    const handle = publication.checkpoint.ui.interaction?.detailHandle;
    const detail = publication.details?.find(
      (candidate) => candidate.handle.handleId === handle?.handleId,
    );

    expect(JSON.parse(new TextDecoder().decode(detail?.content))).toEqual(
      payload,
    );
    adapter.dispose();
  });

  it("suppresses mismatched interaction payloads that cannot be hydrated", () => {
    const value = readSet();
    value.interaction = {
      requestId: "approval-1",
      kind: "approval",
      payload: {
        approval: {
          id: "different-approval",
          kind: "command",
          command: "npm test",
        },
        question: null,
        questionProgress: null,
        formElicitation: null,
        urlElicitation: null,
      },
    };
    const adapter = makeAdapter(new ProjectionSources(value));
    const publication = adapter.getCheckpointPublication();

    expect(publication.checkpoint.ui.interaction).toBeNull();
    expect(publication.details).toBeUndefined();
    adapter.dispose();
  });

  it("publishes secondary interaction changes while approval remains primary", () => {
    const value = readSet();
    value.interaction = {
      requestId: "approval-1",
      kind: "approval",
      payload: {
        approval: { id: "approval-1", kind: "command", command: "npm test" },
        question: {
          id: "question-1",
          context: "Continue?",
          questions: [
            { id: "continue", type: "yes_no", question: "Continue?" },
          ],
        },
        questionProgress: null,
        formElicitation: null,
        urlElicitation: null,
      },
    };
    const sources = new ProjectionSources(value);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);
    const initialPublication = publications.at(-1);
    expect(initialPublication?.kind).toBe("checkpoint");
    const initialHandle =
      initialPublication?.kind === "checkpoint"
        ? initialPublication.checkpoint.ui.interaction?.detailHandle?.handleId
        : undefined;

    value.interaction.payload!.questionProgress = {
      id: "question-1",
      step: 0,
      answers: { continue: true },
      notes: {},
      origin: "browser",
    };
    sources.fire("ui");

    const updated = publications.at(-1);
    expect(updated).toMatchObject({
      kind: "event",
      event: {
        kind: "interaction.updated",
        payload: { interaction: { requestId: "approval-1", kind: "approval" } },
      },
    });
    expect(updated?.kind === "event" ? updated.event.payload : null).toEqual(
      expect.objectContaining({
        interaction: expect.objectContaining({
          detailHandle: expect.objectContaining({
            handleId: expect.not.stringMatching(`^${initialHandle}$`),
          }),
        }),
      }),
    );
    adapter.dispose();
  });

  it("constructs a browser-safe checkpoint and reads sources exactly once", () => {
    const sources = new ProjectionSources(readSet());
    const adapter = makeAdapter(sources);
    const checkpoint = adapter.getCheckpoint();
    const serialized = JSON.stringify(checkpoint);

    expect(sources.captureCount).toBe(1);
    expect(checkpoint.catalog).toMatchObject({
      defaultProjectId: "project-1",
      foregroundSessionId: "session-1",
      chatWorkspace: {
        controllerEpoch: "controller-1",
        focusedTabId: "tab-1",
        tabs: [
          {
            tabId: "tab-1",
            displayNumber: 1,
            label: "T1",
            sessionId: "session-1",
            placement: "popped",
            status: "queued_for_provider",
            busy: true,
            needsAttention: true,
            mode: "code",
            model: "gpt-5.6-sol",
            interactiveExecutionPhase: "queued_for_provider",
            estimatedTokens: 1_000,
            maximumTokens: 200_000,
          },
          {
            tabId: "tab-2",
            sessionId: null,
            placement: "docked",
            status: "idle",
            busy: false,
          },
        ],
      },
    });
    expect(checkpoint.transcript.messages).toEqual([
      expect.objectContaining({
        messageId: "message-user",
        role: "user",
        content: { kind: "inline", text: "Implement the relay" },
        blocks: [],
      }),
      expect.objectContaining({
        messageId: "message-assistant",
        role: "assistant",
        content: { kind: "inline", text: "" },
        blocks: [
          {
            type: "thinking",
            blockId: "thinking-1",
            text: { kind: "inline", text: "" },
            complete: true,
          },
          {
            type: "tool_call",
            blockId: "tool-1",
            toolCallId: "tool-1",
            name: "read_file",
            complete: true,
          },
          {
            type: "text",
            blockId: "text-2",
            text: { kind: "inline", text: "Visible response" },
          },
        ],
      }),
    ]);
    expect(checkpoint.foreground).toMatchObject({
      originalPrompt: "Review the relay implementation",
      interrupted: true,
      interactiveExecutionPhase: "queued_for_provider",
      statusOverride: "Refreshing credentials…",
      thinkingEnabled: false,
      reasoningEffort: "medium",
      serviceTier: "fast",
      lastInputTokens: 101,
      lastOutputTokens: 202,
      lastCacheReadTokens: 303,
      contextBudget: {
        contextWindow: 200_000,
        maxInputTokens: 180_000,
        usedInputTokens: 101,
        outputReservation: 8_192,
        safetyBufferTokens: 4_096,
        softThresholdBudget: 144_000,
        hardBudget: 175_904,
      },
      contextHealth: {
        memory: {
          status: "ready",
          retrieval: "hybrid",
          activeRecordCount: 7,
        },
        retrieval: {
          status: "degraded",
          lexical: "ready",
          vector: "unavailable",
          structural: "ready",
          sourceCount: 12,
          chunkCount: 48,
          staleSourceCount: 2,
          reason: "Vector retrieval is unavailable.",
        },
        index: {
          status: "working",
          state: "indexing",
          current: 3,
          total: 10,
        },
      },
      condenseThreshold: 0.8,
      agentWriteApproval: "prompt",
      commandApprovalPolicy: "safe",
      approvalPolicy: "on-request",
      approvalReviewer: "user",
      executionPreset: "native-manual",
      configuredCommandApprovalPolicy: "safe",
      restoringSession: true,
      revertRecoveryNotice: {
        projectId: "project-1",
        checkpointId: "checkpoint-1",
        sessionRevision: "session-revision-1",
        workspaceRevision: "workspace-revision-1",
        startedAt: 750,
        title: "Recovery required",
        message: "Restore the reverted workspace state.",
      },
    });
    expect(checkpoint.ui).toMatchObject({
      interaction: {
        requestId: "approval-1",
        summary: "Approval required · Review relay",
      },
      queue: [{ itemId: "queued-1", summary: "Queued follow-up" }],
      todos: [
        { itemId: "todo-1", text: "Implementing adapter" },
        { itemId: "todo-child", text: "Add tests" },
      ],
    });
    expect(checkpoint.capabilities).toEqual(
      expect.arrayContaining([
        { capabilityId: "session.send", state: "enabled" },
        { capabilityId: "mcp.connected-server", state: "enabled" },
        { capabilityId: "mcp.disabled-server", state: "disabled" },
      ]),
    );
    expect(serialized).not.toContain("PRIVATE_THOUGHT");
    expect(serialized).not.toContain("PRIVATE_INPUT");
    expect(serialized).not.toContain("PRIVATE_TOOL_RESULT");
    expect(serialized).not.toContain("PRIVATE_IMAGE");
    expect(serialized).not.toContain("PRIVATE_THEME_VALUE");

    sources.readSet.foreground!.messages = [
      message("message-condense", "condense", "", 950),
    ];
    sources.readSet.foreground!.messages[0].condenseInfo = {
      prevInputTokens: 10_000,
      newInputTokens: 2_000,
    };
    expect(adapter.getCheckpoint().transcript.messages[0]).toMatchObject({
      role: "condense",
      content: { kind: "inline", text: "" },
      condenseInfo: { prevInputTokens: 10_000, newInputTokens: 2_000 },
    });
  });

  it("projects explicit surface changes for browser transcript dividers", () => {
    const sources = new ProjectionSources(readSet());
    const adapter = makeAdapter(sources);
    sources.readSet.foreground!.messages = [
      message("message-change", "assistant", "", 950),
    ];
    sources.readSet.foreground!.messages[0].surfaceChange = {
      model: { previousModel: "gpt-5.4", model: "gpt-5.6-sol" },
      reasoning: {
        previousReasoningEffort: "high",
        reasoningEffort: "low",
      },
      mode: { previousMode: "ask", mode: "code" },
    };

    expect(adapter.getCheckpoint().transcript.messages[0]).toMatchObject({
      role: "assistant",
      surfaceChange: {
        model: { previousModel: "gpt-5.4", model: "gpt-5.6-sol" },
        reasoning: {
          previousReasoningEffort: "high",
          reasoningEffort: "low",
        },
        mode: { previousMode: "ask", mode: "code" },
      },
    });
  });

  it("projects apiRequest mode and command approval policy for browser change dividers", () => {
    const sources = new ProjectionSources(readSet());
    const adapter = makeAdapter(sources);
    sources.readSet.foreground!.messages = [
      message("message-assistant", "assistant", "Done", 950),
    ];
    sources.readSet.foreground!.messages[0].apiRequest = {
      requestId: "request-1",
      model: "gpt-5.6-sol",
      reasoningEffort: "high",
      mode: "architect",
      commandApprovalPolicy: "approve-for-me",
      inputTokens: 100,
      outputTokens: 20,
      durationMs: 500,
      timeToFirstToken: 100,
      transport: "websocket",
      speedTier: { requested: "fast", sent: "priority", actual: "priority" },
    };
    expect(adapter.getCheckpoint().transcript.messages[0]).toMatchObject({
      role: "assistant",
      apiRequest: {
        model: "gpt-5.6-sol",
        mode: "architect",
        commandApprovalPolicy: "approve-for-me",
        transport: "websocket",
        speedTier: { requested: "fast", sent: "priority", actual: "priority" },
      },
    });
  });

  it("keeps empty safe theme values and excludes unsafe theme functions before protocol parsing", () => {
    const state = readSet();
    state.theme.cssVariables = {
      "--vscode-empty": "",
      "--vscode-safe": "#123456",
      "--vscode-unsafe": "url(https://example.com/theme.png)",
      "--private-variable": "PRIVATE_THEME_VALUE",
    };
    const adapter = makeAdapter(new ProjectionSources(state));

    expect(adapter.getCheckpoint().theme.variables).toEqual([
      { name: "--vscode-empty", value: "" },
      { name: "--vscode-safe", value: "#123456" },
    ]);
  });

  it("bounds checkpoints to the latest 20 user turns and 200 messages", () => {
    const state = readSet();
    state.foreground!.messages = Array.from({ length: 230 }, (_, index) =>
      message(
        `message-${index}`,
        index % 2 === 0 ? "user" : "assistant",
        `message ${index}`,
        index,
        index % 2 === 0 ? [] : [{ type: "text", text: `message ${index}` }],
      ),
    );
    const adapter = makeAdapter(new ProjectionSources(state));
    const transcript = adapter.getCheckpoint().transcript;

    expect(transcript.messages.length).toBeLessThanOrEqual(
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.selectedOwnerCheckpointMessages,
    );
    expect(
      transcript.messages.filter((item) => item.role === "user"),
    ).toHaveLength(
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.selectedOwnerCheckpointUserTurns,
    );
    expect(transcript.hasEarlier).toBe(true);
    expect(transcript.earlierCursor).toBe(
      `before:${transcript.messages[0].messageId}`,
    );
    expect(transcript.messages.at(-1)?.messageId).toBe("message-229");
  });

  it("emits source-specific replacement events with monotonic sequences", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    state.repository = {
      projectId: "project-1",
      branch: "feature/updated",
      dirty: false,
    };
    sources.fire("repository");
    state.modelCatalogRevision = "models-2";
    sources.fire("model_catalog");
    state.pluginCatalogRevision = "plugins-2";
    sources.fire("plugins");
    state.catalog.sessions = [
      {
        ...state.catalog.sessions[0],
        title: "Updated title",
        updatedAt: 1_100,
      },
    ];
    sources.fire("sessions");

    expect(sources.captureCount).toBe(5);
    expect(publications.slice(1)).toEqual([
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 2,
          kind: "repository.updated",
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 3,
          kind: "model_catalog.revision.updated",
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 4,
          kind: "plugin_catalog.revision.updated",
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 5,
          kind: "session.catalog.updated",
        }),
      }),
    ]);
  });

  it("projects every non-transcript source kind into its allowlisted event", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const kinds: string[] = [];
    adapter.onDidPublish((publication) => {
      if (publication.kind === "event") kinds.push(publication.event.kind);
    });
    adapter.setDemanded(true);

    state.interaction = {
      requestId: "question-1",
      kind: "question",
      step: 1,
      totalSteps: 2,
      payload: {
        approval: null,
        question: {
          id: "question-1",
          context: "Continue?",
          questions: [
            { id: "continue", type: "yes_no", question: "Continue?" },
          ],
        },
        questionProgress: {
          id: "question-1",
          step: 1,
          answers: {},
          notes: {},
          origin: "browser",
        },
        formElicitation: null,
        urlElicitation: null,
      },
    };
    sources.fire("ui");
    state.background = [
      ...state.background,
      { sessionId: "background-2", title: "Test", status: "idle" },
    ];
    sources.fire("background");
    state.fleet = [{ sessionId: "fleet-1", title: "Fleet", status: "queued" }];
    sources.fire("fleet");
    state.diffs = [
      ...state.diffs,
      {
        requestId: "diff-2",
        filePath: "src/second.ts",
        operation: "create",
        outsideWorkspace: false,
        createdAt: 1_050,
      },
    ];
    sources.fire("diffs");
    state.theme.cssVariables["--vscode-foreground"] = "#ffffff";
    sources.fire("theme");
    state.mcp = [{ name: "connected-server", status: "error" }];
    sources.fire("mcp");
    state.pluginCatalogRevision = "plugins-2";
    sources.fire("plugins");
    state.policies.agentWriteApproval = "session";
    sources.fire("policies");

    expect(kinds).toEqual([
      "interaction.updated",
      "background.updated",
      "fleet.updated",
      "diff.preview.updated",
      "theme.updated",
      "owner.capabilities.updated",
      "plugin_catalog.revision.updated",
      "foreground.control.updated",
      "owner.capabilities.updated",
    ]);
  });

  it("publishes transcript appends incrementally before later events", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    state.foreground!.status = "idle";
    state.foreground!.streaming = false;
    sources.fire("foreground");
    state.foreground!.messages = [
      ...state.foreground!.messages,
      message("message-final", "assistant", "", 1_100, [
        { type: "text", text: "Done" },
      ]),
    ];
    sources.fire("foreground");
    state.theme.cssVariables["--vscode-editor-background"] = "#222222";
    sources.fire("theme");

    expect(publications).toEqual([
      expect.objectContaining({
        kind: "checkpoint",
        checkpoint: expect.objectContaining({ checkpointSequence: 1 }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 2,
          kind: "foreground.control.updated",
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 3,
          kind: "transcript.message.appended",
          payload: {
            message: expect.objectContaining({ messageId: "message-final" }),
          },
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 4,
          kind: "theme.updated",
        }),
      }),
    ]);
  });

  it("keeps transcript append sequences contiguous", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    state.foreground!.status = "idle";
    sources.fire("foreground");
    state.foreground!.messages = [
      ...state.foreground!.messages,
      message("message-3", "assistant", "", 1_100, [
        { type: "text", text: "First checkpoint change" },
      ]),
    ];
    sources.fire("foreground");
    state.foreground!.messages = [
      ...state.foreground!.messages,
      message("message-4", "assistant", "", 1_200, [
        { type: "text", text: "Second checkpoint change" },
      ]),
    ];
    sources.fire("foreground");
    state.theme.cssVariables["--vscode-editor-background"] = "#222222";
    sources.fire("theme");

    expect(publications).toEqual([
      expect.objectContaining({
        kind: "checkpoint",
        checkpoint: expect.objectContaining({ checkpointSequence: 1 }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({ ownerSequence: 2 }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 3,
          kind: "transcript.message.appended",
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({
          ownerSequence: 4,
          kind: "transcript.message.appended",
        }),
      }),
      expect.objectContaining({
        kind: "event",
        event: expect.objectContaining({ ownerSequence: 5 }),
      }),
    ]);
  });

  it("keeps ordinary checkpoint reads pure while recovery checkpoints rebase", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    state.foreground!.messages = [
      ...state.foreground!.messages,
      message("message-read", "assistant", "", 1_100, [
        { type: "text", text: "Captured by a pure read" },
      ]),
    ];
    expect(adapter.getCheckpoint().transcript.messages.at(-1)?.messageId).toBe(
      "message-read",
    );
    sources.fire("foreground");
    expect(publications.at(-1)).toMatchObject({
      kind: "event",
      event: {
        kind: "transcript.message.appended",
        payload: {
          message: expect.objectContaining({ messageId: "message-read" }),
        },
      },
    });

    state.foreground!.messages = [
      ...state.foreground!.messages,
      message("message-recovery", "assistant", "", 1_200, [
        { type: "text", text: "Captured by recovery" },
      ]),
    ];
    adapter.getRecoveryCheckpointPublication();
    const publicationCount = publications.length;
    sources.fire("foreground");
    expect(publications).toHaveLength(publicationCount);
  });

  it("emits a suffix-only inline text delta with the replacement revision", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    const assistant = state.foreground!.messages[1];
    assistant.blocks = assistant.blocks.map((block) =>
      block.type === "text"
        ? { ...block, text: `${block.text} plus a suffix` }
        : block,
    );
    sources.fire("foreground");

    const event = publications[1];
    expect(event).toMatchObject({
      kind: "event",
      event: {
        ownerSequence: 2,
        kind: "transcript.block.delta",
        payload: {
          messageId: "message-assistant",
          blockId: "text-2",
          field: "text",
          delta: " plus a suffix",
        },
      },
    });
    if (event?.kind !== "event") throw new Error("expected transcript delta");
    expect(event.event.payload).toMatchObject({
      revision: adapter.getCheckpoint().transcript.messages[1].revision,
    });
  });

  it("upserts one structurally changed message and checkpoints ambiguous removals", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    const assistant = state.foreground!.messages[1];
    assistant.blocks = assistant.blocks.map((block) =>
      block.type === "tool_call" ? { ...block, durationMs: 25 } : block,
    );
    sources.fire("foreground");
    expect(publications[1]).toMatchObject({
      kind: "event",
      event: {
        ownerSequence: 2,
        kind: "transcript.message.upserted",
        payload: {
          message: expect.objectContaining({ messageId: "message-assistant" }),
        },
      },
    });

    state.foreground!.messages = [assistant];
    sources.fire("foreground");
    expect(publications[2]).toMatchObject({
      kind: "checkpoint",
      checkpoint: { checkpointSequence: 3 },
    });
  });

  it("uses generation-bound detail attachments for oversized transcript text", () => {
    const state = readSet();
    state.interaction = null;
    const largeText = "é".repeat(
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.ownerInlineTranscriptTextBytes / 2 + 1,
    );
    state.foreground!.messages = [
      message("message-large", "user", largeText, 1_000),
    ];
    const adapter = makeAdapter(new ProjectionSources(state));

    const first = adapter.getCheckpointPublication();
    const second = adapter.getCheckpointPublication();
    const projected = first.checkpoint.transcript.messages[0];
    expect(projected.content).toMatchObject({
      kind: "detail",
      preview: largeText.slice(0, 8_000),
      detailHandle: {
        ...identity,
        kind: "message",
        byteLength: Buffer.byteLength(largeText),
        expiresAt:
          1_000 + BROWSER_GATEWAY_DATA_PLANE_LIMITS.ownerTranscriptDetailTtlMs,
      },
    });
    expect(first.details).toHaveLength(1);
    expect(Buffer.from(first.details![0].content).toString()).toBe(largeText);
    expect(second.details?.[0].handle).toEqual(first.details?.[0].handle);
    expect(JSON.stringify(first.checkpoint)).not.toContain(largeText);
  });

  it("refreshes cached detail handles before their expiry safety margin", () => {
    let now = 1_000;
    const state = readSet();
    state.interaction = null;
    const largeText = "x".repeat(
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.ownerInlineTranscriptTextBytes + 1,
    );
    state.foreground!.messages = [
      message("message-large", "user", largeText, 1_000),
    ];
    const adapter = makeAdapter(new ProjectionSources(state), {
      now: () => now,
    });

    const first = adapter.getCheckpointPublication();
    now =
      first.details![0].handle.expiresAt -
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.ownerTranscriptDetailTtlMs / 10;
    const refreshed = adapter.getCheckpointPublication();

    expect(refreshed.details?.[0].handle.handleId).not.toBe(
      first.details?.[0].handle.handleId,
    );
    expect(refreshed.details?.[0].handle.expiresAt).toBe(
      now + BROWSER_GATEWAY_DATA_PLANE_LIMITS.ownerTranscriptDetailTtlMs,
    );
  });

  it("does not consume demand or sequence when strict projection validation fails", () => {
    const state = readSet();
    state.foreground!.mode = "";
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));

    expect(() => adapter.setDemanded(true)).toThrow(
      BrowserGatewayProtocolError,
    );
    expect(adapter.isDemanded()).toBe(false);
    expect(publications).toEqual([]);

    state.foreground!.mode = "code";
    adapter.setDemanded(true);
    state.foreground!.mode = "";
    // A failed incremental update must not leave the projection silently
    // stale: it is contained, consumes no sequence, and the next change
    // rebuilds a full baseline.
    expect(() => sources.fire("foreground")).not.toThrow();
    state.foreground!.mode = "debug";
    sources.fire("foreground");

    expect(publications).toEqual([
      expect.objectContaining({
        kind: "checkpoint",
        checkpoint: expect.objectContaining({ checkpointSequence: 1 }),
      }),
      expect.objectContaining({
        kind: "checkpoint",
        checkpoint: expect.objectContaining({
          checkpointSequence: 2,
          foreground: expect.objectContaining({ mode: "debug" }),
        }),
      }),
    ]);
  });

  it("publishes a recovery checkpoint when an incremental update throws", () => {
    const state = readSet();
    const sources = new ProjectionSources(state);
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    // Fail only the incremental path; the follow-up full capture succeeds.
    const capture = sources.capture.bind(sources);
    let failNext = true;
    sources.capture = () => {
      if (failNext) {
        failNext = false;
        throw new Error("incremental capture failed");
      }
      return capture();
    };
    state.foreground!.mode = "debug";
    sources.fire("foreground");

    expect(publications.at(-1)).toEqual(
      expect.objectContaining({
        kind: "checkpoint",
        checkpoint: expect.objectContaining({
          checkpointSequence: 2,
          foreground: expect.objectContaining({ mode: "debug" }),
        }),
      }),
    );
  });

  it("suppresses semantically unchanged source notifications and unsubscribes on dispose", () => {
    const sources = new ProjectionSources(readSet());
    const adapter = makeAdapter(sources);
    const publications: BrowserGatewayOwnerProjectionPublication[] = [];
    adapter.onDidPublish((publication) => publications.push(publication));
    adapter.setDemanded(true);

    sources.fire("repository");
    sources.fire("background");
    expect(publications).toHaveLength(1);

    adapter.dispose();
    sources.fire("theme");
    expect(publications).toHaveLength(1);
  });
});
