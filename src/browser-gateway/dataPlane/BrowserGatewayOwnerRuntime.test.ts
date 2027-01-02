import { describe, expect, it, vi } from "vitest";

import { ProductionBrowserGatewayOwnerCommandExecutor } from "./BrowserGatewayOwnerCommandExecutor.js";

import type { BrowserGatewayCoreOwnerLeaseRegistration } from "../protocol.js";
import {
  parseTranscriptBlockDetailResponse,
  transcriptBlockContentRevision,
  type TranscriptDisplayBlock,
  type TranscriptBlockDetailRequest,
} from "./transcriptBlockDetail.js";
import {
  BROWSER_GATEWAY_COMMAND_IDEMPOTENCY,
  BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
  type BrowserGatewayDetailHandle,
  type BrowserGatewayOwnerCommand,
  type BrowserGatewayOwnerCommandAck,
  type BrowserGatewayOwnerControl,
} from "./protocol.js";
import {
  BrowserGatewayOwnerRuntime,
  type BrowserGatewayOwnerCommandExecutor,
  type BrowserGatewayOwnerRuntimeTransport,
} from "./BrowserGatewayOwnerRuntime.js";
import { HttpBrowserGatewayOwnerTransport } from "./OwnerTransport.js";
import type { BrowserGatewayOwnerProjectionPublication } from "./ownerProjectionAdapter.js";
import type {
  BrowserGatewayOwnerProjectionReadSet,
  BrowserGatewayOwnerProjectionSources,
} from "./ownerProjectionSources.js";

const helperGenerationId = "helper-generation-1";
const requestedOwnerId = "workspace-owner";
const effectiveOwnerId = "workspace-owner~instance-2";
const ownerGenerationId = "owner-generation-1";

const owner: BrowserGatewayCoreOwnerLeaseRegistration = {
  ownerId: requestedOwnerId,
  ownerKind: "vscode",
  displayName: "Workspace",
  scope: {
    kind: "workspace",
    workspaceId: "workspace-1",
    displayName: "Workspace",
  },
  ownerGenerationId,
};

function readSet(): BrowserGatewayOwnerProjectionReadSet {
  return {
    catalog: {
      projects: [],
      sessions: [],
      defaultProjectId: null,
      foregroundSessionId: null,
    },
    foreground: null,
    interaction: null,
    background: [],
    fleet: [],
    diffs: [],
    repository: null,
    theme: { cssVariables: {}, colorScheme: "dark" },
    modelCatalogRevision: "models-1",
    mcp: [],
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

class ProjectionSources implements BrowserGatewayOwnerProjectionSources {
  captureCount = 0;

  capture(): BrowserGatewayOwnerProjectionReadSet {
    this.captureCount += 1;
    return readSet();
  }

  onDidChange(): { dispose(): void } {
    return { dispose() {} };
  }
}

class FakeTransport implements BrowserGatewayOwnerRuntimeTransport {
  readonly publications: BrowserGatewayOwnerProjectionPublication[] = [];
  readonly acknowledgements: BrowserGatewayOwnerCommandAck[] = [];
  readonly detailUploads: Array<{
    handle: BrowserGatewayDetailHandle;
    content: Uint8Array;
  }> = [];
  readonly lifecycle: string[] = [];
  acknowledgementError: Error | undefined;
  readonly eventsDuringRegister: Array<
    | { kind: "command"; value: BrowserGatewayOwnerCommand }
    | { kind: "control"; value: BrowserGatewayOwnerControl }
  > = [];
  registerCount = 0;
  heartbeatCount = 0;
  closeCount = 0;
  private commandHandler:
    | ((command: BrowserGatewayOwnerCommand) => void | Promise<void>)
    | undefined;
  private controlHandler:
    | ((control: BrowserGatewayOwnerControl) => void | Promise<void>)
    | undefined;

  async register() {
    this.registerCount += 1;
    for (const event of this.eventsDuringRegister) {
      if (event.kind === "command") await this.commandHandler?.(event.value);
      else await this.controlHandler?.(event.value);
    }
    return {
      requestedOwnerId,
      effectiveOwnerId,
      ownerGenerationId,
      helperGenerationId,
      resolution: "collision_assigned" as const,
    };
  }

  async heartbeat(): Promise<void> {
    this.heartbeatCount += 1;
  }

  async publish() {
    return {
      helperGenerationId,
      ownerId: effectiveOwnerId,
      ownerGenerationId,
      batchId: "batch-1",
      cursor: 0,
      duplicate: false,
    };
  }

  async uploadDetail(
    handle: BrowserGatewayDetailHandle,
    content: Uint8Array,
  ): Promise<void> {
    this.detailUploads.push({ handle, content: Uint8Array.from(content) });
    this.lifecycle.push("detail_uploaded");
  }

  async acknowledge(acknowledgement: BrowserGatewayOwnerCommandAck) {
    this.acknowledgements.push(acknowledgement);
    this.lifecycle.push(`ack:${acknowledgement.operation.state}`);
    if (this.acknowledgementError) throw this.acknowledgementError;
  }

  dispatch(command: BrowserGatewayOwnerCommand) {
    return this.commandHandler?.(command);
  }

  onCommand(
    handler: (command: BrowserGatewayOwnerCommand) => void | Promise<void>,
  ): { dispose(): void } {
    this.commandHandler = handler;
    return {
      dispose: () => {
        if (this.commandHandler === handler) this.commandHandler = undefined;
      },
    };
  }

  cancel(operationId: string) {
    return this.controlHandler?.(control("command.cancelled", { operationId }));
  }

  onControl(
    handler: (control: BrowserGatewayOwnerControl) => void | Promise<void>,
  ): { dispose(): void } {
    this.controlHandler = handler;
    return {
      dispose: () => {
        if (this.controlHandler === handler) this.controlHandler = undefined;
      },
    };
  }

  enqueue(publication: BrowserGatewayOwnerProjectionPublication): void {
    this.publications.push(publication);
  }

  getPublicationBacklog() {
    return { pendingBatches: 0, queuedBytes: 0 };
  }

  async drain(): Promise<void> {}

  async close(): Promise<void> {
    this.closeCount += 1;
  }
}

function control(
  kind: "hello" | "checkpoint.requested" | "command.cancelled",
  payload:
    | { publicationCursor: number; subscriberCount: number }
    | { reason: "checkpoint_required"; latestSequence: number }
    | { operationId: string },
): BrowserGatewayOwnerControl {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    ownerId: effectiveOwnerId,
    ownerGenerationId,
    emittedAt: 1_000,
    kind,
    payload,
  } as BrowserGatewayOwnerControl;
}

function command(
  operationId: string,
  body: BrowserGatewayOwnerCommand["command"] = {
    kind: "session.stop",
    sessionId: "session-1",
  },
): BrowserGatewayOwnerCommand {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    ownerId: effectiveOwnerId,
    ownerGenerationId,
    operationId,
    emittedAt: 1_000,
    deadlineAt: 31_000,
    deadlineClass: "default",
    idempotency: BROWSER_GATEWAY_COMMAND_IDEMPOTENCY[body.kind],
    command: body,
  };
}

function makeRuntime(
  transport: FakeTransport,
  sources: ProjectionSources,
  execute: BrowserGatewayOwnerCommandExecutor["execute"] = vi.fn(
    async () => undefined,
  ),
  now = () => 2_000,
) {
  return {
    execute,
    runtime: new BrowserGatewayOwnerRuntime({
      helperUrl: "http://127.0.0.1:47137",
      clientSharedSecret: "secret-1",
      helperGenerationId,
      owner,
      sources,
      executor: { execute },
      commandCapabilities: ["session.stop"],
      heartbeatIntervalMs: 0,
      now,
      createTransport: () => transport,
    }),
  };
}

describe("BrowserGatewayOwnerRuntime", () => {
  it("retrieves workspace tool details through the production runtime without executing a tool", async () => {
    const transport = new FakeTransport();
    const sources = new ProjectionSources();
    const block: TranscriptDisplayBlock = {
      type: "tool_call",
      id: "workspace-tool",
      name: "read_file",
      inputJson: '{"path":"distinctive.md"}',
      result: "distinctive workspace result",
      complete: true,
    };
    const source = readSet();
    source.foreground = {
      sessionId: "session-1",
      title: "Workspace",
      mode: "code",
      model: "model-1",
      status: "idle",
      streaming: false,
      statusOverride: null,
      thinkingEnabled: true,
      reasoningEffort: "high",
      serviceTier: "standard",
      lastInputTokens: 0,
      lastOutputTokens: 0,
      lastCacheReadTokens: 0,
      contextHealth: null,
      restoringSession: false,
      revertRecoveryNotice: null,
      messages: [
        {
          id: "workspace-message",
          role: "assistant",
          content: "",
          timestamp: 1_000,
          blocks: [block],
        },
      ],
      earlierCursor: null,
      hasEarlier: false,
      cursorBeforeMessage: () => "cursor",
      queue: [],
      todos: [],
    };
    vi.spyOn(sources, "capture").mockReturnValue(source);
    const request: TranscriptBlockDetailRequest = {
      kind: "transcript.block-detail",
      sessionId: "session-1",
      messageId: "workspace-message",
      blockId: block.id,
      contentRevision: transcriptBlockContentRevision(block),
    };
    transport.eventsDuringRegister.push({
      kind: "command",
      value: command("block-detail", request),
    });
    const { runtime, execute } = makeRuntime(transport, sources);
    await runtime.start();
    await vi.waitFor(() =>
      expect(transport.acknowledgements.at(-1)?.operation.state).toBe(
        "completed",
      ),
    );
    expect(execute).not.toHaveBeenCalled();
    const upload = transport.detailUploads[0];
    expect(upload?.handle).toMatchObject({
      helperGenerationId,
      ownerId: effectiveOwnerId,
      ownerGenerationId,
      kind: "tool",
    });
    expect(
      parseTranscriptBlockDetailResponse(upload.content, request),
    ).toMatchObject({
      state: "ready",
      block: { inputJson: block.inputJson, result: block.result },
    });
    expect(transport.lifecycle).toEqual([
      "ack:accepted",
      "detail_uploaded",
      "ack:completed",
    ]);
    await runtime.close();
  });

  it("buffers registration-time controls and binds publications to the effective owner identity", async () => {
    const transport = new FakeTransport();
    const sources = new ProjectionSources();
    transport.eventsDuringRegister.push(
      {
        kind: "control",
        value: control("hello", {
          publicationCursor: 0,
          subscriberCount: 1,
        }),
      },
      {
        kind: "control",
        value: control("checkpoint.requested", {
          reason: "checkpoint_required",
          latestSequence: 0,
        }),
      },
    );
    const { runtime } = makeRuntime(transport, sources);

    const registration = await runtime.start();

    expect(registration.effectiveOwnerId).toBe(effectiveOwnerId);
    expect(sources.captureCount).toBe(2);
    expect(transport.publications).toHaveLength(2);
    expect(
      transport.publications.map((publication) =>
        publication.kind === "checkpoint"
          ? publication.checkpoint.ownerId
          : publication.event.ownerId,
      ),
    ).toEqual([effectiveOwnerId, effectiveOwnerId]);
    await runtime.close();
  });

  it("buffers a fast command and completes its acknowledgement lifecycle", async () => {
    const transport = new FakeTransport();
    transport.eventsDuringRegister.push({
      kind: "command",
      value: command("operation-1"),
    });
    const { runtime, execute } = makeRuntime(
      transport,
      new ProjectionSources(),
    );

    await runtime.start();
    await vi.waitFor(() => {
      expect(transport.acknowledgements).toHaveLength(2);
    });

    expect(execute).toHaveBeenCalledWith(
      { kind: "session.stop", sessionId: "session-1" },
      expect.any(AbortSignal),
      "operation-1",
    );
    expect(
      transport.acknowledgements.map((ack) => ack.operation.state),
    ).toEqual(["accepted", "completed"]);
    await runtime.close();
  });

  it("does not submit a send that expires while awaiting acceptance", async () => {
    const transport = new FakeTransport();
    const send = command("operation-send", {
      kind: "session.send",
      sessionId: "session-1",
      text: "hello",
      detailHandles: [],
    });
    let now = send.deadlineAt - 1;
    const submitBrowserSend = vi.fn(async () => ({ ok: true }));
    const executor = new ProductionBrowserGatewayOwnerCommandExecutor(
      {
        submitBrowserSend,
        submitBrowserLoadSession: vi.fn(),
        submitBrowserStop: vi.fn(),
      },
      "instance-1",
      () => null,
    );
    const { runtime } = makeRuntime(
      transport,
      new ProjectionSources(),
      executor.execute.bind(executor),
      () => now,
    );
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const acknowledge = transport.acknowledge.bind(transport);
    vi.spyOn(transport, "acknowledge").mockImplementationOnce(async (ack) => {
      await acknowledge(ack);
      await held;
    });

    await runtime.start();
    const pending = transport.dispatch(send);
    expect(transport.lifecycle).toContain("ack:accepted");
    now = send.deadlineAt;
    release();
    await pending;
    await runtime.close();

    expect(submitBrowserSend).not.toHaveBeenCalled();
    expect(transport.acknowledgements.at(-1)?.operation).toMatchObject({
      state: "failed",
      message: "command_deadline_expired",
    });
  });

  it("uploads command detail before acknowledging its generation-bound handle", async () => {
    const transport = new FakeTransport();
    const body = {
      kind: "session.detail" as const,
      instanceId: "instance-1",
      controllerEpoch: "controller-1",
      tabId: "tab-2",
      sessionId: "session-2",
    };
    transport.eventsDuringRegister.push({
      kind: "command",
      value: command("operation-detail", body),
    });
    const content = new TextEncoder().encode('{"sessionId":"session-2"}');
    const { runtime } = makeRuntime(
      transport,
      new ProjectionSources(),
      vi.fn(async () => ({
        detail: {
          content,
          kind: "session" as const,
          mediaType: "application/json; charset=utf-8",
        },
      })),
    );

    await runtime.start();
    await vi.waitFor(() => {
      expect(transport.acknowledgements).toHaveLength(2);
    });

    expect(transport.lifecycle).toEqual([
      "ack:accepted",
      "detail_uploaded",
      "ack:completed",
    ]);
    expect(transport.detailUploads).toHaveLength(1);
    expect(transport.detailUploads[0]?.handle).toMatchObject({
      helperGenerationId,
      ownerId: effectiveOwnerId,
      ownerGenerationId,
      kind: "session",
      byteLength: content.byteLength,
      mediaType: "application/json; charset=utf-8",
    });
    expect(transport.detailUploads[0]?.handle.handleId).toBeTruthy();
    expect(transport.detailUploads[0]?.content).toEqual(content);
    expect(transport.acknowledgements[1]?.operation).toMatchObject({
      operationId: "operation-detail",
      kind: "session.detail",
      state: "completed",
      detailHandle: transport.detailUploads[0]?.handle,
    });
    expect(transport.publications).toHaveLength(0);
    await runtime.close();
  });

  it("reports failure for a send cancelled during registration before execution", async () => {
    const transport = new FakeTransport();
    const operationId = "operation-cancelled";
    transport.eventsDuringRegister.push(
      {
        kind: "command",
        value: command(operationId, {
          kind: "session.send",
          sessionId: "session-1",
          text: "hello",
          detailHandles: [],
        }),
      },
      {
        kind: "control",
        value: control("command.cancelled", { operationId }),
      },
    );
    const { runtime, execute } = makeRuntime(
      transport,
      new ProjectionSources(),
    );

    await runtime.start();
    await vi.waitFor(() => {
      expect(transport.acknowledgements).toHaveLength(2);
    });

    expect(execute).not.toHaveBeenCalled();
    expect(transport.acknowledgements[0]?.operation.state).toBe("accepted");
    expect(transport.acknowledgements[1]?.operation).toMatchObject({
      operationId,
      state: "failed",
      message: "browser_gateway_owner_command_cancelled",
    });
    await runtime.close();
  });

  it("aborts an executing command and suppresses completion", async () => {
    const transport = new FakeTransport();
    const operationId = "operation-running";
    const { runtime, execute } = makeRuntime(
      transport,
      new ProjectionSources(),
      vi.fn(async () => {
        await transport.cancel(operationId);
      }),
    );
    await runtime.start();
    await transport.dispatch(command(operationId));

    expect(execute).toHaveBeenCalledOnce();
    expect(vi.mocked(execute).mock.calls[0]?.[1].aborted).toBe(true);
    expect(transport.acknowledgements).toHaveLength(1);
    expect(transport.acknowledgements[0]?.operation.state).toBe("accepted");
    await runtime.close();
  });

  it("replays completion without resending chat when completion POSTs fail", async () => {
    vi.useFakeTimers();
    const execute = vi.fn(async () => undefined);
    const send = {
      ...command("operation-1", {
        kind: "session.send",
        sessionId: "session-1",
        text: "hello",
        detailHandles: [],
      }),
      deadlineAt: 16_000,
    };
    const hello = control("hello", {
      publicationCursor: 0,
      subscriberCount: 0,
    });
    const frames = new TextEncoder().encode(
      `event: control\ndata: ${JSON.stringify(hello)}\n\nevent: command\ndata: ${JSON.stringify(send)}\n\n`,
    );
    const bodies: string[] = [];
    let connections = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/register")) {
        return Response.json({
          ok: true,
          helperGenerationId,
          requestedOwnerId,
          effectiveOwnerId,
          resolution: "collision_assigned",
          ownerRegistration: {
            owner: { ownerId: effectiveOwnerId },
            ownerGenerationId,
            status: "connected",
            capabilities: [],
          },
        });
      }
      if (path.endsWith("/commands")) {
        connections++;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(frames);
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (path.endsWith("/acknowledgements")) {
        bodies.push(String(init?.body));
        if (bodies.length === 2 || bodies.length === 3)
          throw new TypeError("connection lost");
        return Response.json({ ok: true });
      }
      throw new Error(`unexpected ${path}`);
    };
    const runtime = new BrowserGatewayOwnerRuntime({
      helperUrl: "http://127.0.0.1:47137",
      clientSharedSecret: "secret-1",
      helperGenerationId,
      owner,
      sources: new ProjectionSources(),
      executor: { execute },
      commandCapabilities: ["session.send"],
      heartbeatIntervalMs: 0,
      now: () => 2_000,
      createTransport: (options) =>
        new HttpBrowserGatewayOwnerTransport({
          ...options,
          fetch: fetchImpl,
          now: () => 2_000,
          retryAttempts: 2,
          retryBaseMs: 1,
        }),
    });
    try {
      await runtime.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(bodies.map((body) => JSON.parse(body).operation.state)).toEqual([
        "accepted",
        "completed",
        "completed",
        "completed",
      ]);
      expect(connections).toBe(2);
      expect(bodies[3]).toBe(bodies[1]);
    } finally {
      await runtime.close();
      vi.useRealTimers();
    }
  });

  it("cleans up a command when its accepted acknowledgement fails", async () => {
    const transport = new FakeTransport();
    transport.acknowledgementError = new Error("ack failed");
    transport.eventsDuringRegister.push({
      kind: "command",
      value: command("operation-ack-failed"),
    });
    const { runtime, execute } = makeRuntime(
      transport,
      new ProjectionSources(),
    );

    await runtime.start();
    await vi.waitFor(() => {
      expect(transport.acknowledgements).toHaveLength(2);
    });

    expect(
      transport.acknowledgements.map((ack) => ack.operation.state),
    ).toEqual(["accepted", "failed"]);
    expect(execute).not.toHaveBeenCalled();
    await runtime.close();
  });

  it("shares concurrent startup and closes once", async () => {
    const transport = new FakeTransport();
    const { runtime } = makeRuntime(transport, new ProjectionSources());

    const [first, second] = await Promise.all([
      runtime.start(),
      runtime.start(),
    ]);

    expect(first).toEqual(second);
    expect(transport.registerCount).toBe(1);
    await runtime.close();
    await runtime.close();
    expect(transport.closeCount).toBe(1);
  });
});
