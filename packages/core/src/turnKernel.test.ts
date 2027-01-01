import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CodexTurnState } from "./codex/turnRouting.js";

import { defineTool, defineZodTool, HostToolPublicError } from "./hostTools.js";
import type { AgentPrincipal } from "./modelIdentity.js";
import {
  CoreModelBackendRegistry,
  DefaultCoreModelRuntime,
  type CoreModelBackend,
  type CoreModelCapabilities,
  type CoreModelCompleteRequest,
  type CoreModelMessage,
  type CoreModelRequestContext,
  type CoreModelStreamEvent,
  type CoreModelStreamRequest,
} from "./modelRuntime.js";
import { InMemoryAgentStateRepository } from "./sessionRepository.js";
import type {
  AgentModelReference,
  AgentTurnEvent,
  AgentTurnResult,
  PreparedAgentTurnRequest,
} from "./turnContracts.js";
import {
  buildHeadlessTurnSystemPrompt,
  createHeadlessTurnKernel,
  type HeadlessTurnTool,
} from "./turnKernel.js";
import {
  createTurnInteractionTokenService,
  type DurableToolInteractionRecord,
  type DurableToolInteractionRepository,
} from "./turnInteractions.js";

const MODEL: AgentModelReference = {
  providerId: "fake",
  modelId: "fake-model",
};
const CAPS: CoreModelCapabilities = {
  supportsThinking: false,
  supportsCaching: false,
  supportsImages: false,
  supportsToolUse: true,
  contextWindow: 32_768,
  maxOutputTokens: 4_096,
};

interface ScriptedTurn {
  events: CoreModelStreamEvent[];
  providerAttempts?: number;
}

class ScriptedBackend implements CoreModelBackend {
  readonly providerId = MODEL.providerId;
  readonly displayName = "Fake";
  readonly condenseModel = MODEL.modelId;
  readonly requests: Array<{
    request: CoreModelStreamRequest;
    context: CoreModelRequestContext;
  }> = [];

  constructor(private readonly turns: ScriptedTurn[]) {}

  listModels() {
    return [
      {
        id: MODEL.modelId,
        displayName: "Fake model",
        providerId: this.providerId,
        contextWindow: CAPS.contextWindow,
        maxOutputTokens: CAPS.maxOutputTokens,
        authenticated: true,
      },
    ];
  }

  getCapabilities(): CoreModelCapabilities {
    return CAPS;
  }

  async *stream(
    request: CoreModelStreamRequest,
    context: CoreModelRequestContext,
  ): AsyncGenerator<CoreModelStreamEvent> {
    this.requests.push({ request, context });
    const turn = this.turns.shift();
    if (!turn) throw new Error("No scripted model turn remains");
    for (
      let attempt = 0;
      attempt < (turn.providerAttempts ?? 1);
      attempt += 1
    ) {
      request.onProviderRequestAttempt?.({ model: request.model });
    }
    for (const event of turn.events) yield event;
  }

  async complete(
    _request: CoreModelCompleteRequest,
    _context: CoreModelRequestContext,
  ) {
    return { text: "unused" };
  }
}

function createRuntime(backend: ScriptedBackend) {
  const registry = new CoreModelBackendRegistry();
  registry.register(backend);
  return new DefaultCoreModelRuntime(registry, { ownerId: "test-owner" });
}

function prepared(
  principal: AgentPrincipal = { tenantId: "tenant-a", subjectId: "subject-a" },
  overrides: Partial<PreparedAgentTurnRequest> = {},
): PreparedAgentTurnRequest {
  return {
    request: {
      principal,
      sessionId: "session-1",
      input: { text: "Find the answer", attachments: undefined },
      model: undefined,
    },
    turnId: "turn-1",
    history: [{ role: "user", content: "Earlier context" }],
    sessionModel: undefined,
    runtimeDefaultModel: MODEL,
    systemPrompt: "You are a domain assistant.",
    maxOutputTokens: 512,
    reasoningEffort: undefined,
    limits: undefined,
    sessionRevision: "session-revision-1",
    ...overrides,
  };
}

async function collect(
  stream: AsyncGenerator<AgentTurnEvent, AgentTurnResult>,
) {
  const events: AgentTurnEvent[] = [];
  for (;;) {
    const next = await stream.next();
    if (next.done) return { events, result: next.value };
    events.push(next.value);
  }
}

function toolTurn(calls: Array<{ id: string; name: string }>): ScriptedTurn {
  const assistantMessage: CoreModelMessage = {
    role: "assistant",
    content: calls.map((call) => ({
      type: "tool_use",
      id: call.id,
      name: call.name,
      input: { query: call.id },
    })),
  };
  return {
    events: [
      {
        type: "content_blocks",
        blocks: [{ type: "text", text: "Checking tools" }],
      },
      ...calls.map((call): CoreModelStreamEvent => ({
        type: "tool_done",
        toolCallId: call.id,
        toolName: call.name,
        input: { query: call.id },
      })),
      { type: "model_stop", reason: "tool_use", assistantMessage },
      { type: "done" },
    ],
  };
}

function finalTurn(text = "Final answer"): ScriptedTurn {
  return {
    events: [
      { type: "text_delta", text },
      { type: "usage", inputTokens: 10, outputTokens: 3 },
      {
        type: "model_stop",
        reason: "end_turn",
        assistantMessage: {
          role: "assistant",
          content: [{ type: "text", text }],
        },
      },
      { type: "done" },
    ],
  };
}

class InMemoryInteractionRepository implements DurableToolInteractionRepository {
  record: DurableToolInteractionRecord | undefined;
  interactionRevision = "interaction-revision-1";
  sessionRevision = "session-revision-1";
  consumed = false;
  readonly responses = new Set<string>();

  async createInteraction({
    record,
    expectedSessionRevision,
  }: Parameters<DurableToolInteractionRepository["createInteraction"]>[0]) {
    if (this.record)
      return { ok: false as const, reason: "already_exists" as const };
    if (expectedSessionRevision !== this.sessionRevision) {
      return {
        ok: false as const,
        reason: "session_revision_conflict" as const,
        currentSessionRevision: this.sessionRevision,
      };
    }
    this.record = structuredClone(record);
    this.sessionRevision = "session-revision-2";
    return {
      ok: true as const,
      interactionRevision: this.interactionRevision,
      sessionRevision: this.sessionRevision,
    };
  }

  async readInteraction({
    interactionId,
  }: Parameters<DurableToolInteractionRepository["readInteraction"]>[0]) {
    if (!this.record || this.record.interactionId !== interactionId) {
      return { ok: false as const, reason: "not_found" as const };
    }
    if (this.consumed) {
      return { ok: false as const, reason: "consumed" as const };
    }
    return {
      ok: true as const,
      record: structuredClone(this.record),
      interactionRevision: this.interactionRevision,
      sessionRevision: this.sessionRevision,
    };
  }

  async consumeInteraction({
    interactionId,
    expectedInteractionRevision,
    expectedSessionRevision,
    responseId,
  }: Parameters<DurableToolInteractionRepository["consumeInteraction"]>[0]) {
    if (!this.record || this.record.interactionId !== interactionId) {
      return { ok: false as const, reason: "not_found" as const };
    }
    if (this.consumed || this.responses.has(responseId)) {
      return { ok: false as const, reason: "consumed" as const };
    }
    if (expectedInteractionRevision !== this.interactionRevision) {
      return {
        ok: false as const,
        reason: "interaction_revision_conflict" as const,
        currentInteractionRevision: this.interactionRevision,
      };
    }
    if (expectedSessionRevision !== this.sessionRevision) {
      return {
        ok: false as const,
        reason: "session_revision_conflict" as const,
        currentSessionRevision: this.sessionRevision,
      };
    }
    this.consumed = true;
    this.responses.add(responseId);
    this.sessionRevision = "session-revision-3";
    return { ok: true as const, sessionRevision: this.sessionRevision };
  }
}

function tool(
  name: string,
  execute: HeadlessTurnTool["execute"],
  parallelSafe = false,
): HeadlessTurnTool {
  return {
    definition: {
      name,
      description: `${name} description`,
      input_schema: { type: "object" },
    },
    parallelSafe,
    displayInput: (input) => ({ query: input.query }),
    execute,
  };
}

describe("headless E4 turn kernel", () => {
  it("does not publish or execute tools from a failed response attempt", async () => {
    const backend = new ScriptedBackend([
      {
        events: [
          {
            type: "tool_done",
            toolCallId: "discarded",
            toolName: "read_file",
            input: {},
          },
          {
            type: "response_retry",
            attempt: 1,
            phase: "http",
            delayMs: 0,
            reason: "interrupted",
          },
          { type: "text_delta", text: "Recovered" },
          {
            type: "model_stop",
            reason: "end_turn",
            assistantMessage: { role: "assistant", content: "Recovered" },
          },
        ],
      },
    ]);
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
    });
    const { events, result } = await collect(kernel.runTurn(prepared()));
    expect(result).toMatchObject({ status: "completed", text: "Recovered" });
    expect(events.some((event) => event.type === "tool.requested")).toBe(false);
    expect(events.some((event) => event.type === "tool.started")).toBe(false);
  });

  it("forwards one runtime transport owner across tool iterations and disposes it on exit", async () => {
    const dispose = vi.spyOn(CodexTurnState.prototype, "dispose");
    try {
      const backend = new ScriptedBackend([
        toolTurn([{ id: "call-a", name: "test" }]),
        finalTurn(),
      ]);
      const kernel = createHeadlessTurnKernel({
        models: createRuntime(backend),
        tools: [tool("test", async () => ({ modelContent: "result" }))],
      });
      await collect(kernel.runTurn(prepared()));
      const first = backend.requests[0].request.providerHints?.codex;
      expect(first?.sessionId).toBe(prepared().request.sessionId);
      expect(first?.turnState).toBeInstanceOf(CodexTurnState);
      expect(backend.requests[1].request.providerHints?.codex?.turnState).toBe(
        first?.turnState,
      );
      expect(dispose).toHaveBeenCalledOnce();
      expect(dispose.mock.instances[0]).toBe(first?.turnState);
    } finally {
      dispose.mockRestore();
    }
  });
  it("disposes resolved resources on completion, failure, and invalid tool resolution", async () => {
    const disposeCompleted = vi.fn();
    const completed = createHeadlessTurnKernel({
      models: createRuntime(new ScriptedBackend([finalTurn()])),
      resolveTools: async () => ({ tools: [], dispose: disposeCompleted }),
    });
    expect((await collect(completed.runTurn(prepared()))).result.status).toBe(
      "completed",
    );
    expect(disposeCompleted).toHaveBeenCalledOnce();

    const disposeFailed = vi.fn();
    const failed = createHeadlessTurnKernel({
      models: createRuntime(new ScriptedBackend([])),
      resolveTools: async () => ({ tools: [], dispose: disposeFailed }),
    });
    expect((await collect(failed.runTurn(prepared()))).result.status).toBe(
      "failed",
    );
    expect(disposeFailed).toHaveBeenCalledOnce();

    const disposeInvalid = vi.fn();
    const invalid = createHeadlessTurnKernel({
      models: createRuntime(new ScriptedBackend([])),
      resolveTools: async () => ({
        tools: [
          defineTool({
            name: "duplicate_tool",
            description: "First",
            inputSchema: { type: "object", properties: {} },
            effect: "read",
            handler: async () => ({ modelContent: "" }),
          }),
          defineTool({
            name: "duplicate_tool",
            description: "Second",
            inputSchema: { type: "object", properties: {} },
            effect: "read",
            handler: async () => ({ modelContent: "" }),
          }),
        ],
        dispose: disposeInvalid,
      }),
    });
    expect((await collect(invalid.runTurn(prepared()))).result.status).toBe(
      "failed",
    );
    expect(disposeInvalid).toHaveBeenCalledOnce();

    const releaseFailure = createHeadlessTurnKernel({
      models: createRuntime(new ScriptedBackend([finalTurn()])),
      resolveTools: async () => ({
        tools: [],
        dispose: () => {
          throw new Error("release failed");
        },
      }),
    });
    expect(
      (await collect(releaseFailure.runTurn(prepared()))).result.status,
    ).toBe("completed");
  });

  it("suspends a required authorization durably and resumes an allowed call exactly once", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-write", name: "update_record" }]),
      finalTurn("Updated"),
    ]);
    const repository = new InMemoryInteractionRepository();
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
      createResponseId: () => "response-1",
    });
    const handler = vi.fn(async () => ({
      modelContent: "private update result",
      displayContent: { updated: true },
    }));
    const authorizeToolCall = vi.fn(async () => ({
      decision: "require_user" as const,
      summary: "Approve updating this record?",
      displayContent: { risk: "write" },
    }));
    const disposeTools = vi.fn();
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => ({
        tools: [
          defineTool({
            name: "update_record",
            description: "Update a tenant record",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
              additionalProperties: false,
            },
            effect: "write",
            authorization: "required",
            displayInput: (input) => ({ query: input.query }),
            handler,
          }),
        ],
        dispose: disposeTools,
      }),
      authorizeToolCall,
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-1",
      now: () => 100,
    });

    const suspendedRun = await collect(kernel.runTurn(prepared()));

    expect(suspendedRun.result).toMatchObject({
      status: "suspended",
      sessionRevision: "session-revision-2",
      interaction: {
        interactionId: "interaction-1",
        kind: "tool_authorization",
        summary: "Approve updating this record?",
        toolCallId: "call-write",
        toolName: "update_record",
        effect: "write",
        displayInput: { query: "call-write" },
        displayContent: { risk: "write" },
      },
      execution: { modelCalls: 1, toolCalls: 1 },
    });
    expect(handler).not.toHaveBeenCalled();
    expect(disposeTools).toHaveBeenCalledTimes(1);
    expect(repository.record?.continuation.iterationMessages).toContainEqual(
      expect.objectContaining({ role: "assistant" }),
    );
    expect(repository.record?.continuation.pendingToolCalls).toEqual([
      {
        id: "call-write",
        name: "update_record",
        input: { query: "call-write" },
      },
    ]);
    expect(suspendedRun.events.map((event) => event.type)).toContain(
      "interaction.required",
    );

    const token = await kernel.issueInteractionResponseToken({
      interactionId: "interaction-1",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
    });
    const resumedRun = await collect(
      kernel.resumeInteraction({
        interactionId: "interaction-1",
        interactionRevision: "interaction-revision-1",
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        turnId: "turn-1",
        expectedSessionRevision: "session-revision-2",
        decision: "allow",
        responseToken: token,
      }),
    );

    expect(resumedRun.result).toMatchObject({
      status: "completed",
      text: "Updated",
      sessionRevision: "session-revision-3",
      execution: { modelCalls: 2, toolCalls: 1 },
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(disposeTools).toHaveBeenCalledTimes(2);
    expect(authorizeToolCall).toHaveBeenCalledTimes(1);
    expect(resumedRun.events[0]).toMatchObject({
      type: "interaction.resumed",
      sequence: expect.any(Number),
      interactionId: "interaction-1",
      decision: "allow",
    });
    expect(backend.requests[1]?.request.messages).toContainEqual({
      role: "user",
      content: [
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call-write",
          content: "private update result",
        }),
      ],
    });

    const duplicateRun = kernel.resumeInteraction({
      interactionId: "interaction-1",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
      responseToken: token,
    });
    await expect(duplicateRun.next()).rejects.toMatchObject({
      code: "interaction_consumed",
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("authorizes pending calls again even when an older continuation lists them as authorized", async () => {
    const backend = new ScriptedBackend([
      toolTurn([
        { id: "call-a", name: "update_record" },
        { id: "call-b", name: "update_record" },
      ]),
      finalTurn("Updated"),
    ]);
    const repository = new InMemoryInteractionRepository();
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
      createResponseId: () => "response-legacy",
    });
    const handler = vi.fn(async (_input: Record<string, unknown>) => ({
      modelContent: "updated",
    }));
    const authorizeToolCall = vi
      .fn()
      .mockResolvedValueOnce({
        decision: "require_user",
        summary: "Approve updating this record?",
      })
      .mockResolvedValue({
        decision: "allow",
        preparedInput: { query: "host prepared" },
      });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "update_record",
          description: "Update a tenant record",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
            additionalProperties: false,
          },
          effect: "write",
          authorization: "required",
          handler,
        }),
      ],
      authorizeToolCall,
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-legacy",
      now: () => 100,
    });

    await collect(kernel.runTurn(prepared()));
    expect(repository.record?.continuation.pendingToolCalls).toHaveLength(2);
    // As written by a kernel that recorded authorizations by id.
    (
      repository.record!.continuation as unknown as {
        authorizedToolCallIds: string[];
      }
    ).authorizedToolCallIds = ["call-b"];

    const resume = {
      interactionId: "interaction-legacy",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow" as const,
    };
    await collect(
      kernel.resumeInteraction({
        ...resume,
        responseToken: await kernel.issueInteractionResponseToken(resume),
      }),
    );

    expect(authorizeToolCall).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls.map(([input]) => input)).toEqual([
      { query: "call-a" },
      { query: "host prepared" },
    ]);
  });

  it("persists and executes host-prepared private input without exposing it", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-prepared", name: "run_prepared" }]),
      finalTurn("Done"),
    ]);
    const repository = new InMemoryInteractionRepository();
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
      createResponseId: () => "response-prepared",
    });
    const handler = vi.fn(async () => ({ modelContent: "ran prepared input" }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "run_prepared",
          description: "Run a host-prepared operation",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
            additionalProperties: false,
          },
          effect: "write",
          authorization: "required",
          displayInput: (input) => ({ query: input.query }),
          handler,
        }),
      ],
      authorizeToolCall: async () => ({
        decision: "require_user",
        summary: "Approve prepared operation?",
        displayContent: { safe: true },
        preparedInput: {
          operationId: "opaque-1",
          secret: "private launch value",
        },
      }),
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-prepared",
      now: () => 100,
    });

    const requested = toolTurn([{ id: "call-prepared", name: "run_prepared" }]);
    const event = requested.events.find(
      (candidate) => candidate.type === "tool_done",
    );
    if (event?.type === "tool_done") event.input = { query: "model input" };
    (backend as unknown as { turns: ScriptedTurn[] }).turns = [
      requested,
      finalTurn("Done"),
    ];

    const suspended = await collect(kernel.runTurn(prepared()));
    expect(suspended.result).toMatchObject({
      status: "suspended",
      interaction: {
        displayInput: { query: "model input" },
        displayContent: { safe: true },
      },
    });
    expect(JSON.stringify(suspended.events)).not.toContain(
      "private launch value",
    );
    expect(repository.record?.continuation.pendingToolCalls).toEqual([
      {
        id: "call-prepared",
        name: "run_prepared",
        input: { operationId: "opaque-1", secret: "private launch value" },
      },
    ]);

    const token = await kernel.issueInteractionResponseToken({
      interactionId: "interaction-prepared",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
    });
    await collect(
      kernel.resumeInteraction({
        interactionId: "interaction-prepared",
        interactionRevision: "interaction-revision-1",
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        turnId: "turn-1",
        expectedSessionRevision: "session-revision-2",
        decision: "allow",
        responseToken: token,
      }),
    );
    expect(handler).toHaveBeenCalledWith(
      { operationId: "opaque-1", secret: "private launch value" },
      expect.any(Object),
    );
  });

  it("authorizes every call even when a provider reuses a tool call id", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-reused", name: "run_prepared" }]),
      toolTurn([{ id: "call-reused", name: "run_prepared" }]),
      finalTurn("Done"),
    ]);
    let authorizations = 0;
    const authorizeToolCall = vi.fn(async () => ({
      decision: "allow" as const,
      preparedInput: { operation: ++authorizations },
    }));
    const handler = vi.fn(async (_input: Record<string, unknown>) => ({
      modelContent: "ran",
    }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "run_prepared",
          description: "Run a host-prepared operation",
          inputSchema: { type: "object", additionalProperties: true },
          effect: "write",
          authorization: "required",
          handler,
        }),
      ],
      authorizeToolCall,
      now: () => 100,
    });

    await collect(kernel.runTurn(prepared()));

    expect(authorizeToolCall).toHaveBeenCalledTimes(2);
    expect(handler.mock.calls.map(([input]) => input)).toEqual([
      { operation: 1 },
      { operation: 2 },
    ]);
  });

  it("binds Zod defaults and transforms to approval, durable continuation, and resumed execution", async () => {
    const turn = toolTurn([{ id: "call-zod", name: "update_record" }]);
    const requested = turn.events.find((event) => event.type === "tool_done");
    if (requested?.type === "tool_done") {
      requested.input = { query: "  account  " };
    }
    const backend = new ScriptedBackend([turn, finalTurn("Updated")]);
    const repository = new InMemoryInteractionRepository();
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
      createResponseId: () => "response-zod",
    });
    const handler = vi.fn(async () => ({ modelContent: "updated" }));
    const authorizeToolCall = vi.fn(async () => ({
      decision: "require_user" as const,
      summary: "Approve normalized update?",
    }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineZodTool({
          name: "update_record",
          description: "Update a tenant record",
          inputSchema: z.object({
            query: z.string().transform((value) => `${value.trim()}!`),
            limit: z.number().int().default(5),
          }),
          effect: "write",
          authorization: "required",
          displayInput: (input) => input,
          handler,
        }),
      ],
      authorizeToolCall,
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-zod",
      now: () => 100,
    });

    const suspended = await collect(kernel.runTurn(prepared()));
    expect(suspended.result).toMatchObject({
      status: "suspended",
      interaction: {
        displayInput: { query: "account!", limit: 5 },
      },
    });
    expect(authorizeToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ input: { query: "account!", limit: 5 } }),
    );
    expect(repository.record?.continuation.pendingToolCalls).toEqual([
      {
        id: "call-zod",
        name: "update_record",
        input: { query: "account!", limit: 5 },
      },
    ]);

    const token = await kernel.issueInteractionResponseToken({
      interactionId: "interaction-zod",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
    });
    await collect(
      kernel.resumeInteraction({
        interactionId: "interaction-zod",
        interactionRevision: "interaction-revision-1",
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        turnId: "turn-1",
        expectedSessionRevision: "session-revision-2",
        decision: "allow",
        responseToken: token,
      }),
    );
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      { query: "account!", limit: 5 },
      expect.any(Object),
    );
  });

  it("resumes a denied authorization as a bounded model-visible error", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-write", name: "update_record" }]),
      finalTurn("Not updated"),
    ]);
    const repository = new InMemoryInteractionRepository();
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
      createResponseId: () => "response-deny",
    });
    const handler = vi.fn(async () => ({ modelContent: "unexpected" }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "update_record",
          description: "Update a tenant record",
          inputSchema: { type: "object" },
          effect: "write",
          authorization: "required",
          handler,
        }),
      ],
      authorizeToolCall: async () => ({
        decision: "require_user",
        summary: "Approve update?",
      }),
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-deny",
      now: () => 100,
    });
    await collect(kernel.runTurn(prepared()));
    const token = await kernel.issueInteractionResponseToken({
      interactionId: "interaction-deny",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "deny",
    });

    const { events, result } = await collect(
      kernel.resumeInteraction({
        interactionId: "interaction-deny",
        interactionRevision: "interaction-revision-1",
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        turnId: "turn-1",
        expectedSessionRevision: "session-revision-2",
        decision: "deny",
        responseToken: token,
      }),
    );

    expect(result).toMatchObject({ status: "completed", text: "Not updated" });
    expect(handler).not.toHaveBeenCalled();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.failed",
        toolCallId: "call-write",
        error: expect.objectContaining({ code: "tool_authorization_denied" }),
      }),
    );
    expect(backend.requests[1]?.request.messages).toContainEqual({
      role: "user",
      content: [
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call-write",
          is_error: true,
          content: expect.stringContaining("authorization was denied"),
        }),
      ],
    });
  });

  it("rejects cross-principal and stale interaction resumes before consumption", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-write", name: "update_record" }]),
    ]);
    const repository = new InMemoryInteractionRepository();
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
      createResponseId: () => "response-1",
    });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "update_record",
          description: "Update a tenant record",
          inputSchema: { type: "object" },
          effect: "write",
          authorization: "required",
          handler: async () => ({ modelContent: "unexpected" }),
        }),
      ],
      authorizeToolCall: async () => ({
        decision: "require_user",
        summary: "Approve update?",
      }),
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-1",
      now: () => 100,
    });
    await collect(kernel.runTurn(prepared()));
    await expect(
      kernel.issueInteractionResponseToken({
        interactionId: "interaction-1",
        interactionRevision: "interaction-revision-1",
        principal: { tenantId: "tenant-a", subjectId: "subject-b" },
        sessionId: "session-1",
        turnId: "turn-1",
        expectedSessionRevision: "session-revision-2",
        decision: "allow",
      }),
    ).rejects.toMatchObject({ code: "interaction_scope_mismatch" });
    const token = await kernel.issueInteractionResponseToken({
      interactionId: "interaction-1",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
    });

    const crossPrincipal = kernel.resumeInteraction({
      interactionId: "interaction-1",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-b" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
      responseToken: token,
    });
    await expect(crossPrincipal.next()).rejects.toMatchObject({
      code: "interaction_scope_mismatch",
    });

    const stale = kernel.resumeInteraction({
      interactionId: "interaction-1",
      interactionRevision: "interaction-revision-stale",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow",
      responseToken: token,
    });
    await expect(stale.next()).rejects.toMatchObject({
      code: "interaction_revision_conflict",
    });
    expect(repository.consumed).toBe(false);
  });

  it("rejects stale fencing tokens before durable suspension", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-write", name: "update_record" }]),
    ]);
    const repository = new InMemoryAgentStateRepository();
    await repository.createSession({
      record: {
        schemaVersion: 1,
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        createdAt: 100,
        updatedAt: 100,
        messages: [],
        runState: { phase: "idle" },
      },
    });
    await repository.saveSession({
      record: {
        schemaVersion: 1,
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        createdAt: 100,
        updatedAt: 200,
        messages: [],
        runState: { phase: "running", turnId: "turn-1", startedAt: 200 },
      },
      expectedRevision: "1",
      fencingToken: "2",
    });
    const tokens = createTurnInteractionTokenService({
      secret: "s".repeat(32),
      now: () => 100,
    });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "update_record",
          description: "Update a record",
          inputSchema: { type: "object" },
          effect: "write",
          authorization: "required",
          handler: async () => ({ modelContent: "unexpected" }),
        }),
      ],
      authorizeToolCall: async () => ({
        decision: "require_user",
        summary: "Approve update?",
      }),
      interactions: repository,
      interactionTokens: tokens,
      createInteractionId: () => "interaction-stale-fence",
      now: () => 100,
    });

    const result = await collect(
      kernel.runTurn(
        prepared(undefined, {
          sessionRevision: "2",
          turnFencingToken: "1",
        }),
      ),
    );

    expect(result.result).toMatchObject({
      status: "failed",
      error: { code: "turn_lease_lost" },
    });
    await expect(
      repository.readInteraction({
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        interactionId: "interaction-stale-fence",
      }),
    ).resolves.toEqual({ ok: false, reason: "not_found" });
  });

  it("resolves and validates principal-scoped tools once per turn", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-dynamic", name: "tenant_lookup" }]),
      finalTurn(),
    ]);
    const handler = vi.fn(async (_input, context) => ({
      modelContent: `tenant:${context.principal.tenantId}`,
    }));
    const toolA = defineTool({
      name: "tenant_lookup",
      description: "Lookup tenant data",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
        additionalProperties: false,
      },
      effect: "read",
      handler,
    });
    const resolveTools = vi.fn(async (request) => {
      expect(request).toEqual({
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        turnId: "turn-1",
        input: { text: "Find the answer", attachments: undefined },
      });
      return [toolA];
    });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools,
    });

    const { result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({ status: "completed", text: "Final answer" });
    expect(resolveTools).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(
      { query: "call-dynamic" },
      expect.objectContaining({
        principal: { tenantId: "tenant-a", subjectId: "subject-a" },
        sessionId: "session-1",
        turnId: "turn-1",
      }),
    );
    expect(backend.requests[0]?.request.tools).toEqual([toolA.definition]);
  });

  it("merges static compatibility tools with dynamically resolved tools", async () => {
    const backend = new ScriptedBackend([finalTurn()]);
    const staticTool = tool("static_lookup", async () => ({
      modelContent: "static",
    }));
    const dynamicTool = defineTool({
      name: "dynamic_lookup",
      description: "Dynamic lookup",
      inputSchema: { type: "object" },
      effect: "read",
      handler: async () => ({ modelContent: "dynamic" }),
    });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [staticTool],
      resolveTools: async () => [dynamicTool],
    });

    const { result } = await collect(kernel.runTurn(prepared()));

    expect(result.status).toBe("completed");
    expect(backend.requests[0]?.request.tools).toEqual([
      staticTool.definition,
      dynamicTool.definition,
    ]);
  });

  it("reports duplicate static and dynamic tool names as invalid resolution", async () => {
    const backend = new ScriptedBackend([finalTurn()]);
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [tool("duplicate", async () => ({ modelContent: "static" }))],
      resolveTools: async () => [
        defineTool({
          name: "duplicate",
          description: "Duplicate dynamic tool",
          inputSchema: { type: "object" },
          effect: "read",
          handler: async () => ({ modelContent: "dynamic" }),
        }),
      ],
    });

    const { result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "failed",
      error: {
        code: "invalid_tool_resolution",
        message: 'Duplicate resolved host tool "duplicate"',
        retryable: false,
      },
    });
    expect(backend.requests).toHaveLength(0);
  });

  it("rejects non-normalized static tool names", () => {
    const backend = new ScriptedBackend([finalTurn()]);

    expect(() =>
      createHeadlessTurnKernel({
        models: createRuntime(backend),
        tools: [tool(" padded", async () => ({ modelContent: "unexpected" }))],
      }),
    ).toThrow("Headless turn tool names must start with a letter");
  });

  it("keeps dynamic tools isolated between concurrent principals", async () => {
    const backend = new ScriptedBackend([finalTurn("A"), finalTurn("B")]);
    const resolvedSubjects: string[] = [];
    const resolveTools = vi.fn(async ({ principal }) => {
      resolvedSubjects.push(principal.subjectId);
      return [
        defineTool({
          name: `lookup_${principal.subjectId}`,
          description: "Principal-specific tool",
          inputSchema: { type: "object" },
          effect: "read",
          handler: async () => ({ modelContent: principal.subjectId }),
        }),
      ];
    });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools,
    });
    const principalA = { tenantId: "tenant", subjectId: "a" };
    const principalB = { tenantId: "tenant", subjectId: "b" };

    await Promise.all([
      collect(
        kernel.runTurn(
          prepared(principalA, {
            turnId: "turn-a",
            request: {
              ...prepared(principalA).request,
              sessionId: "session-a",
            },
          }),
        ),
      ),
      collect(
        kernel.runTurn(
          prepared(principalB, {
            turnId: "turn-b",
            request: {
              ...prepared(principalB).request,
              sessionId: "session-b",
            },
          }),
        ),
      ),
    ]);

    expect(resolvedSubjects.sort()).toEqual(["a", "b"]);
    expect(
      backend.requests.map(({ request }) => request.tools?.[0]?.name),
    ).toEqual(expect.arrayContaining(["lookup_a", "lookup_b"]));
  });

  it("turns invalid dynamic tool input into a bounded model-visible error", async () => {
    const invalidToolTurn = toolTurn([
      { id: "call-invalid", name: "tenant_lookup" },
    ]);
    const invalidCall = invalidToolTurn.events.find(
      (event) => event.type === "tool_done",
    );
    if (invalidCall?.type === "tool_done") invalidCall.input = { extra: true };
    const invalidStop = invalidToolTurn.events.find(
      (event) => event.type === "model_stop",
    );
    if (
      invalidStop?.type === "model_stop" &&
      Array.isArray(invalidStop.assistantMessage.content)
    ) {
      const use = invalidStop.assistantMessage.content.find(
        (block) => block.type === "tool_use",
      );
      if (use?.type === "tool_use") use.input = { extra: true };
    }
    const backend = new ScriptedBackend([invalidToolTurn, finalTurn()]);
    const handler = vi.fn(async () => ({ modelContent: "unexpected" }));
    const displayInput = vi.fn(() => {
      throw new Error("projector must not run for invalid input");
    });
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "tenant_lookup",
          description: "Lookup tenant data",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
            additionalProperties: false,
          },
          effect: "read",
          displayInput,
          handler,
        }),
      ],
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({ status: "completed" });
    expect(handler).not.toHaveBeenCalled();
    expect(displayInput).not.toHaveBeenCalled();
    const requested = events.find(
      (event) =>
        event.type === "tool.requested" && event.toolCallId === "call-invalid",
    );
    expect(requested).toBeDefined();
    expect(requested).not.toHaveProperty("displayInput");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.failed",
        toolCallId: "call-invalid",
        error: expect.objectContaining({
          code: "tool_input_invalid",
          retryable: false,
          message: expect.stringContaining("input is invalid"),
        }),
      }),
    );
    expect(backend.requests[1]?.request.messages).toContainEqual({
      role: "user",
      content: [
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call-invalid",
          is_error: true,
          content: expect.stringContaining("input is invalid"),
        }),
      ],
    });
  });

  it("surfaces only explicitly public host-tool failures", async () => {
    const backend = new ScriptedBackend([
      toolTurn([
        { id: "call-public", name: "public_failure" },
        { id: "call-private", name: "private_failure" },
      ]),
      finalTurn(),
    ]);
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineZodTool({
          name: "public_failure",
          description: "Fail with a safe host-authored message",
          inputSchema: z.strictObject({ query: z.string() }),
          effect: "external",
          handler: async () => {
            throw new HostToolPublicError(
              "The website blocked both RecipeChic readers. Paste the recipe text instead.",
              { code: "recipe_page_unavailable", retryable: true },
            );
          },
        }),
        defineZodTool({
          name: "private_failure",
          description: "Fail with a private implementation detail",
          inputSchema: z.strictObject({ query: z.string() }),
          effect: "external",
          handler: async () => {
            throw new Error("secret filesystem path");
          },
        }),
      ],
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({ status: "completed" });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.failed",
        toolCallId: "call-public",
        error: {
          code: "recipe_page_unavailable",
          category: "internal",
          message:
            "The website blocked both RecipeChic readers. Paste the recipe text instead.",
          retryable: true,
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.failed",
        toolCallId: "call-private",
        error: expect.objectContaining({
          code: "tool_execution_failed",
          message: "Tool execution failed",
        }),
      }),
    );
    expect(JSON.stringify(events)).not.toContain("secret filesystem path");
    expect(JSON.stringify(backend.requests[1]?.request.messages)).toContain(
      "The website blocked both RecipeChic readers",
    );
    expect(JSON.stringify(backend.requests[1]?.request.messages)).not.toContain(
      "secret filesystem path",
    );
  });

  it("fails closed when a dynamic tool requires authorization", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-authorized", name: "protected_lookup" }]),
      finalTurn(),
    ]);
    const handler = vi.fn(async () => ({ modelContent: "unexpected" }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => [
        defineTool({
          name: "protected_lookup",
          description: "Lookup protected tenant data",
          inputSchema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
            additionalProperties: false,
          },
          effect: "read",
          authorization: "required",
          handler,
        }),
      ],
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({ status: "completed" });
    expect(handler).not.toHaveBeenCalled();
    expect(backend.requests[0]?.request.tools).toBeUndefined();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.failed",
        toolCallId: "call-authorized",
        error: expect.objectContaining({
          code: "tool_authorization_required",
          retryable: false,
          message: expect.stringContaining("requires authorization"),
        }),
      }),
    );
    expect(backend.requests[1]?.request.messages).toContainEqual({
      role: "user",
      content: [
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call-authorized",
          is_error: true,
          content: expect.stringContaining("requires authorization"),
        }),
      ],
    });
  });

  it("fails closed for unknown static authorization metadata", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-unknown-auth", name: "legacy_lookup" }]),
      finalTurn(),
    ]);
    const execute = vi.fn(async () => ({ modelContent: "unexpected" }));
    const legacyTool: HeadlessTurnTool = {
      ...tool("legacy_lookup", execute),
      authorization: "unknown" as "none",
    };
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [legacyTool],
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result.status).toBe("completed");
    expect(execute).not.toHaveBeenCalled();
    expect(backend.requests[0]?.request.tools).toBeUndefined();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.failed",
        toolCallId: "call-unknown-auth",
        error: expect.objectContaining({
          code: "tool_authorization_required",
        }),
      }),
    );
  });

  it("rejects unchecked presentation metadata on legacy static tools", () => {
    const staticTool: HeadlessTurnTool = {
      ...tool("unsafe_presentation", async () => ({ modelContent: "unused" })),
      presentation: { title: "x".repeat(301) },
    };

    expect(() =>
      createHeadlessTurnKernel({
        models: createRuntime(new ScriptedBackend([finalTurn()])),
        tools: [staticTool],
      }),
    ).toThrow("presentation metadata is invalid");
  });

  it("omits display input when a projector throws", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-projector", name: "lookup" }]),
      finalTurn(),
    ]);
    const baseTool = tool("lookup", async () => ({ modelContent: "ok" }));
    const staticTool: HeadlessTurnTool = {
      ...baseTool,
      displayInput: () => {
        throw new Error("unsafe projector failure");
      },
    };
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [staticTool],
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result.status).toBe("completed");
    const requested = events.find(
      (event) =>
        event.type === "tool.requested" &&
        event.toolCallId === "call-projector",
    );
    expect(requested).toBeDefined();
    expect(requested).not.toHaveProperty("displayInput");
  });

  it("forwards model thinking events in order", async () => {
    const backend = new ScriptedBackend([
      {
        events: [
          { type: "thinking_start", thinkingId: "thinking-1" },
          {
            type: "thinking_delta",
            thinkingId: "thinking-1",
            text: "Inspecting",
          },
          { type: "thinking_end", thinkingId: "thinking-1" },
          { type: "text_delta", text: "Done" },
          {
            type: "model_stop",
            reason: "end_turn",
            assistantMessage: { role: "assistant", content: "Done" },
          },
          { type: "done" },
        ],
      },
    ]);
    const kernel = createHeadlessTurnKernel({ models: createRuntime(backend) });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({ status: "completed", text: "Done" });
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "thinking.started",
          thinkingId: "thinking-1",
        }),
        expect.objectContaining({
          type: "thinking.delta",
          thinkingId: "thinking-1",
          text: "Inspecting",
        }),
        expect.objectContaining({
          type: "thinking.completed",
          thinkingId: "thinking-1",
        }),
      ]),
    );
    expect(events.map((event) => event.sequence)).toEqual(
      events.map((_event, index) => index),
    );
  });

  it("streams a bounded multi-tool conversation with exact replay and safe events", async () => {
    const backend = new ScriptedBackend([
      toolTurn([
        { id: "call-a", name: "lookup" },
        { id: "call-b", name: "lookup" },
      ]),
      finalTurn(),
    ]);
    let active = 0;
    let maxActive = 0;
    const execute = vi.fn(async (input: Record<string, unknown>) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      return {
        modelContent: `private:${String(input.query)}`,
        displayContent: { found: true },
      };
    });
    const resolveAuthContext = vi.fn(() => undefined);
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [tool("lookup", execute, true)],
      resolveAuthContext,
      now: () => 100,
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "completed",
      text: "Final answer",
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 3 },
      execution: { modelCalls: 2, toolCalls: 2 },
      provenance: {
        requestedModel: undefined,
        resolvedModel: { model: MODEL, source: "runtime" },
      },
    });
    expect(maxActive).toBe(2);
    expect(resolveAuthContext).toHaveBeenCalledWith({
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
    });
    expect(backend.requests[0]?.request.systemPrompt).toBe(
      buildHeadlessTurnSystemPrompt("You are a domain assistant."),
    );
    expect(backend.requests[1]?.request.messages).toEqual([
      { role: "user", content: "Earlier context" },
      { role: "user", content: "Find the answer" },
      expect.objectContaining({
        role: "assistant",
        content: expect.arrayContaining([
          expect.objectContaining({ type: "tool_use", id: "call-a" }),
          expect.objectContaining({ type: "tool_use", id: "call-b" }),
        ]),
      }),
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call-a",
            content: "private:call-a",
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "call-b",
            content: "private:call-b",
          },
        ],
      },
    ]);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        "turn.started",
        "model.resolved",
        "tool.requested",
        "tool.started",
        "tool.completed",
        "text.delta",
        "usage.updated",
        "turn.completed",
      ]),
    );
    expect(events.map((event) => event.sequence)).toEqual(
      events.map((_event, index) => index),
    );
    expect(JSON.stringify(events)).not.toContain("private:call-a");
    expect(
      events.find((event) => event.type === "tool.completed"),
    ).toMatchObject({ displayContent: { found: true } });
  });

  it("refreshes request-scoped auth context before every model call", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-auth", name: "lookup" }]),
      finalTurn(),
    ]);
    let authRevision = 0;
    const resolveAuthContext = vi.fn(() => ({
      credentialResolver: {
        resolveCredential: vi.fn(async () => null),
        revision: ++authRevision,
      } as never,
    }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [tool("lookup", async () => ({ modelContent: "ok" }))],
      resolveAuthContext,
    });

    await collect(kernel.runTurn(prepared()));

    expect(resolveAuthContext).toHaveBeenCalledTimes(3);
    expect(backend.requests[0]?.context.authContext).not.toBe(
      backend.requests[1]?.context.authContext,
    );
  });

  it("continues a provider pause without exposing a terminal result early", async () => {
    const backend = new ScriptedBackend([
      {
        events: [
          {
            type: "model_stop",
            reason: "pause_turn",
            assistantMessage: { role: "assistant", content: [] },
          },
          { type: "done" },
        ],
      },
      finalTurn("After pause"),
    ]);
    const kernel = createHeadlessTurnKernel({ models: createRuntime(backend) });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "completed",
      text: "After pause",
      execution: { modelCalls: 2 },
    });
    expect(
      events.filter((event) => event.type.startsWith("turn.")),
    ).toMatchObject([{ type: "turn.started" }, { type: "turn.completed" }]);
  });

  it("counts tool result bytes across a durable approval resume", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "read", name: "lookup" }]),
      toolTurn([{ id: "edit", name: "update_record" }]),
      finalTurn(),
    ]);
    const repository = new InMemoryInteractionRepository();
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [
        tool("lookup", async () => ({ modelContent: "before" })),
        {
          ...tool("update_record", async () => ({ modelContent: "after!" })),
          authorization: "required",
        },
      ],
      authorizeToolCall: async () => ({
        decision: "require_user",
        summary: "Approve update?",
      }),
      interactions: repository,
      interactionTokens: createTurnInteractionTokenService({
        secret: "s".repeat(32),
        now: () => 100,
        createResponseId: () => "response-1",
      }),
      createInteractionId: () => "interaction-1",
      now: () => 100,
    });
    const messages = [
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "read", content: "before" },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "edit", content: "after!" },
        ],
      },
    ];
    const sizes = messages.map((message) =>
      Buffer.byteLength(JSON.stringify(message)),
    );
    const maxToolResultBytes = Math.max(...sizes);
    const suspended = await collect(
      kernel.runTurn(prepared(undefined, { limits: { maxToolResultBytes } })),
    );
    expect(suspended.result.status).toBe("suspended");

    const resume = {
      interactionId: "interaction-1",
      interactionRevision: "interaction-revision-1",
      principal: { tenantId: "tenant-a", subjectId: "subject-a" },
      sessionId: "session-1",
      turnId: "turn-1",
      expectedSessionRevision: "session-revision-2",
      decision: "allow" as const,
    };
    const onDurableState = vi.fn();
    const { result, events } = await collect(
      kernel.resumeInteraction(
        {
          ...resume,
          responseToken: await kernel.issueInteractionResponseToken(resume),
        },
        { signal: undefined, onDurableState },
      ),
    );
    expect(result).toMatchObject({
      status: "failed",
      error: { code: "turn_execution_limit_reached" },
      execution: { toolResultBytes: sizes[0] + sizes[1] },
    });
    expect(onDurableState).toHaveBeenCalledWith(
      expect.objectContaining({ messages: expect.arrayContaining(messages) }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "execution.updated",
        event: expect.objectContaining({
          type: "limit_reached",
          limit: "maxToolResultBytes",
        }),
      }),
    );
    expect(backend.requests).toHaveLength(2);
  });

  it("fails after preserving an oversized completed tool result", async () => {
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-large", name: "lookup" }]),
    ]);
    const execute = vi.fn(async () => ({ modelContent: "oversized" }));
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [tool("lookup", execute)],
    });

    const { events, result } = await collect(
      kernel.runTurn(
        prepared(undefined, { limits: { maxToolResultBytes: 1 } }),
      ),
    );

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      status: "failed",
      error: { code: "turn_execution_limit_reached" },
      execution: { toolCalls: 1 },
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.completed",
        toolCallId: "call-large",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "execution.updated",
        event: expect.objectContaining({
          type: "limit_reached",
          limit: "maxToolResultBytes",
        }),
      }),
    );
  });

  it("still bounds logical calls when a backend ignores the physical-attempt hook", async () => {
    class HookIgnoringBackend extends ScriptedBackend {
      override async *stream(
        request: CoreModelStreamRequest,
        context: CoreModelRequestContext,
      ): AsyncGenerator<CoreModelStreamEvent> {
        this.requests.push({ request, context });
        if (this.requests.length === 1) {
          yield* toolTurn([{ id: "call-hook", name: "lookup" }]).events;
        } else {
          yield* finalTurn().events;
        }
      }
    }
    const backend = new HookIgnoringBackend([]);
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [tool("lookup", async () => ({ modelContent: "ok" }))],
    });

    const { result } = await collect(
      kernel.runTurn(prepared(undefined, { limits: { maxModelCalls: 1 } })),
    );

    expect(result).toMatchObject({
      status: "failed",
      error: { code: "turn_execution_limit_reached" },
      execution: { modelCalls: 1 },
    });
    expect(backend.requests).toHaveLength(1);
  });

  it("fails deterministically when physical provider attempts exceed the model budget", async () => {
    const backend = new ScriptedBackend([
      { ...finalTurn(), providerAttempts: 2 },
    ]);
    const kernel = createHeadlessTurnKernel({ models: createRuntime(backend) });

    const { events, result } = await collect(
      kernel.runTurn(prepared(undefined, { limits: { maxModelCalls: 1 } })),
    );

    expect(result).toMatchObject({
      status: "failed",
      error: {
        code: "turn_execution_limit_reached",
        retryable: false,
      },
      execution: { modelCalls: 1 },
    });
    expect(events.at(-1)).toMatchObject({ type: "turn.failed", result });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "execution.updated",
        event: expect.objectContaining({
          type: "limit_reached",
          limit: "maxModelCalls",
        }),
      }),
    );
  });

  it("aborts in-flight work when the event consumer closes the stream", async () => {
    let observedSignal: AbortSignal | undefined;
    let signalAborted!: () => void;
    const aborted = new Promise<void>((resolve) => {
      signalAborted = resolve;
    });
    class BlockingBackend extends ScriptedBackend {
      // oxlint-disable-next-line require-yield
      override async *stream(
        request: CoreModelStreamRequest,
        context: CoreModelRequestContext,
      ): AsyncGenerator<CoreModelStreamEvent> {
        this.requests.push({ request, context });
        observedSignal = request.signal;
        await new Promise<void>((resolve) =>
          request.signal?.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        signalAborted();
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }
    }
    const backend = new BlockingBackend([]);
    const disposeTools = vi.fn();
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      resolveTools: async () => ({ tools: [], dispose: disposeTools }),
    });
    const stream = kernel.runTurn(prepared());

    await stream.next();
    while (!observedSignal) await Promise.resolve();
    await stream.return(undefined as never);
    await aborted;

    expect(observedSignal?.aborted).toBe(true);
    expect(disposeTools).toHaveBeenCalledOnce();
  });

  it("does not start work until the returned stream is consumed", async () => {
    const backend = new ScriptedBackend([finalTurn()]);
    const kernel = createHeadlessTurnKernel({ models: createRuntime(backend) });

    const stream = kernel.runTurn(prepared());
    await Promise.resolve();

    expect(backend.requests).toHaveLength(0);
    await collect(stream);
    expect(backend.requests).toHaveLength(1);
  });

  it("returns cancellation without calling the model when already aborted", async () => {
    const backend = new ScriptedBackend([finalTurn()]);
    const controller = new AbortController();
    controller.abort("client disconnected");
    const kernel = createHeadlessTurnKernel({ models: createRuntime(backend) });

    const { events, result } = await collect(
      kernel.runTurn(prepared(), { signal: controller.signal }),
    );

    expect(result).toMatchObject({
      status: "cancelled",
      reason: "client disconnected",
      execution: { modelCalls: 0, toolCalls: 0 },
    });
    expect(backend.requests).toHaveLength(0);
    expect(events.at(-1)).toMatchObject({ type: "turn.cancelled", result });
  });

  it("keeps principal and turn model selection isolated across concurrent turns", async () => {
    const backend = new ScriptedBackend([finalTurn("A"), finalTurn("B")]);
    const runtime = createRuntime(backend);
    const kernel = createHeadlessTurnKernel({ models: runtime });
    const principalA = { tenantId: "tenant", subjectId: "a" };
    const principalB = { tenantId: "tenant", subjectId: "b" };

    const [turnA, turnB] = await Promise.all([
      collect(
        kernel.runTurn(
          prepared(principalA, {
            turnId: "turn-a",
            request: {
              ...prepared(principalA).request,
              sessionId: "session-a",
              model: MODEL,
            },
          }),
        ),
      ),
      collect(
        kernel.runTurn(
          prepared(principalB, {
            turnId: "turn-b",
            request: {
              ...prepared(principalB).request,
              sessionId: "session-b",
              model: MODEL,
            },
          }),
        ),
      ),
    ]);

    expect(turnA.result).toMatchObject({
      status: "completed",
      turnId: "turn-a",
      provenance: { resolvedModel: { source: "turn" } },
    });
    expect(turnB.result).toMatchObject({
      status: "completed",
      turnId: "turn-b",
      provenance: { resolvedModel: { source: "turn" } },
    });
    expect(backend.requests.map(({ context }) => context.principal)).toEqual(
      expect.arrayContaining([principalA, principalB]),
    );
  });

  it("preserves sanitized provider categories and retryability without provider messages", async () => {
    class ProviderFailingBackend extends ScriptedBackend {
      // oxlint-disable-next-line require-yield
      override async *stream(): AsyncGenerator<CoreModelStreamEvent> {
        throw Object.assign(new Error("secret provider detail"), {
          providerCode: "rate_limit_exceeded",
          status: 429,
          retryable: true,
          authentication: false,
        });
      }
    }
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(new ProviderFailingBackend([])),
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "failed",
      error: {
        code: "provider_rate_limited",
        category: "rate_limit",
        message: "The model provider rate limit was reached",
        retryable: true,
      },
    });
    expect(JSON.stringify({ events, result })).not.toContain(
      "secret provider detail",
    );
  });

  it("redacts unclassified provider errors from public results", async () => {
    class FailingBackend extends ScriptedBackend {
      // oxlint-disable-next-line require-yield
      override async *stream(): AsyncGenerator<CoreModelStreamEvent> {
        throw new Error("secret=https://private.example/token");
      }
    }
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(new FailingBackend([])),
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "failed",
      error: {
        code: "turn_execution_failed",
        message: "Turn execution failed",
      },
    });
    expect(JSON.stringify({ events, result })).not.toContain("private.example");
  });

  it("keeps an admitted steering message when the model call for it fails", async () => {
    // One tool turn, then no scripted turn remains: the next call throws.
    const backend = new ScriptedBackend([
      toolTurn([{ id: "call-1", name: "lookup" }]),
    ]);
    const queue: Array<{ id: string; text: string }> = [];
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [
        tool("lookup", async () => {
          // Sent by the owner while the tool ran.
          queue.push({ id: "i1", text: "Use the blue logo." });
          return { modelContent: "ok" };
        }),
      ],
    });
    const states: Array<{ messages: readonly CoreModelMessage[] }> = [];

    const { events, result } = await collect(
      kernel.runTurn(prepared(), {
        signal: new AbortController().signal,
        takeInterjections: () => queue.splice(0),
        onDurableState: (state) => states.push(state),
      }),
    );

    expect(result).toMatchObject({ status: "failed" });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "user.interjected",
        text: "Use the blue logo.",
      }),
    );
    expect(backend.requests).toHaveLength(2);
    // Saved with the turn, not dropped with the failed call.
    expect(states.at(-1)!.messages.at(-1)).toEqual({
      role: "user",
      content: "Use the blue logo.",
    });
  });

  it("reports the private cause of a failed turn to the host only", async () => {
    const cause = new Error("upstream said no: private.example");
    class FailingBackend extends ScriptedBackend {
      // oxlint-disable-next-line require-yield
      override async *stream(): AsyncGenerator<CoreModelStreamEvent> {
        throw cause;
      }
    }
    const reports: Array<{ error: unknown; code: string; turnId: string }> = [];
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(new FailingBackend([])),
      onTurnError: (report) => {
        reports.push({
          error: report.error,
          code: report.publicError.code,
          turnId: report.turnId,
        });
        // A failing observer cannot change the outcome.
        throw new Error("observer broke");
      },
    });

    const { events, result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "failed",
      error: { code: "turn_execution_failed" },
    });
    expect(reports).toEqual([
      {
        error: cause,
        code: "turn_execution_failed",
        turnId: (result as { turnId: string }).turnId,
      },
    ]);
    expect(JSON.stringify({ events, result })).not.toContain("private.example");
  });

  it("rejects unsupported model capabilities before provider dispatch", async () => {
    class NoToolBackend extends ScriptedBackend {
      override getCapabilities(): CoreModelCapabilities {
        return { ...CAPS, supportsToolUse: false };
      }
    }
    const backend = new NoToolBackend([finalTurn()]);
    const kernel = createHeadlessTurnKernel({
      models: createRuntime(backend),
      tools: [tool("lookup", async () => ({ modelContent: "unused" }))],
    });

    const { result } = await collect(kernel.runTurn(prepared()));

    expect(result).toMatchObject({
      status: "failed",
      error: { code: "model_capability_unsupported" },
      execution: { modelCalls: 0 },
    });
    expect(backend.requests).toHaveLength(0);
  });
});
