import type {
  AgentInteractionRequest,
  AgentModelReference,
  AgentTurnEvent,
  AgentTurnResult,
  CoreModelMessage,
  CoreReasoningEffort,
} from "@agentlink/core";
import {
  buildTaskStatusMarker,
  isTaskStatus,
} from "@agentlink/core/interaction-tools";

import type { FinalMessageMarker } from "@agentlink/protocol/final-status";
import type { TodoItem } from "@agentlink/protocol/chat-transcript";
import { stripModeInstructionBlock } from "@agentlink/workspace-host";

export type StandaloneSessionPhase =
  | "initializing"
  | "idle"
  | "running"
  | "cancelling"
  | "awaiting_approval"
  | "failed"
  | "closed";

export interface StandaloneTranscriptAttachment {
  readonly name: string;
  readonly kind: "image" | "document" | "file";
  readonly mimeType?: string;
  readonly base64?: string;
}

export interface StandaloneTranscriptMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly turnId?: string;
  readonly streaming: boolean;
  readonly attachments?: readonly StandaloneTranscriptAttachment[];
  /** Set on the final-status card a `set_task_status` call produced. */
  readonly finalStatus?: FinalMessageMarker;
}

export interface StandaloneThinkingActivity {
  readonly thinkingId: string;
  readonly turnId: string;
  readonly sequence: number;
  readonly text: string;
  readonly status: "running" | "completed";
}

export interface StandaloneToolActivity {
  readonly toolCallId: string;
  readonly turnId?: string;
  readonly sequence: number;
  readonly toolName: string;
  readonly effect: "read" | "write" | "external" | "unknown";
  readonly status: "requested" | "running" | "completed" | "failed";
  readonly displayInput?: unknown;
  readonly displayContent?: unknown;
  readonly error?: string;
}

export interface StandaloneSessionSummary {
  readonly sessionId: string;
  readonly updatedAt: number;
  readonly state: string;
  readonly model?: AgentModelReference;
  readonly reasoningEffort?: string;
}

export interface StandaloneCommandProjection {
  readonly commandId: string;
  readonly command: string;
  readonly mode: "foreground" | "background";
  readonly state: string;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly exitCode?: number;
  readonly signal?: string;
  readonly outputDroppedBytes: number;
}

export interface StandaloneCommandOutputChunk {
  readonly stream: "stdout" | "stderr";
  readonly offset: number;
  readonly text: string;
}

export interface StandaloneCommandObservation {
  readonly record: StandaloneCommandProjection;
  readonly requestedOffset: number;
  readonly nextOffset: number;
  readonly truncatedBeforeOffset: boolean;
  readonly output: readonly StandaloneCommandOutputChunk[];
}

export interface StandaloneBackgroundApprovalProjection {
  readonly interactionId: string;
  readonly toolName: string;
  readonly summary: string;
  readonly displayContent?: unknown;
}

export interface StandaloneBackgroundAgentProjection {
  readonly childSessionId: string;
  readonly task: string;
  readonly lifecycle: string;
  readonly phase: string;
  readonly resultState: string;
  readonly currentTool?: string;
  readonly resultText?: string;
  readonly partialOutput?: string;
  readonly terminalReason?: string;
  readonly approval?: StandaloneBackgroundApprovalProjection;
  readonly steeringQueued: number;
}

export interface StandaloneCondenseProjection {
  readonly status: "condensing" | "condensed" | "failed" | "cancelled";
  readonly trigger: "threshold" | "context_too_long" | "manual";
  readonly message?: string;
}

export interface StandaloneMcpServerProjection {
  readonly id: string;
  readonly source: "global" | "project";
  readonly transport: "stdio" | "streamable-http";
}

export interface StandaloneSessionProjection {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly projectRoot: string;
  readonly sessionId?: string;
  readonly phase: StandaloneSessionPhase;
  /** The session's agent mode slug. */
  readonly mode: string;
  /** `none` when the mode's tools cannot change project files. */
  readonly writePolicy: "prompt" | "none";
  readonly transcript: readonly StandaloneTranscriptMessage[];
  readonly responseTextStart?: number;
  readonly thinking: readonly StandaloneThinkingActivity[];
  readonly tools: readonly StandaloneToolActivity[];
  readonly pendingInteraction?: AgentInteractionRequest;
  readonly model?: AgentModelReference;
  readonly reasoningEffort?: CoreReasoningEffort;
  readonly todos: readonly TodoItem[];
  readonly queuedMessages: readonly string[];
  readonly activeQuestion?: string;
  readonly usage?: Extract<AgentTurnEvent, { type: "usage.updated" }>["usage"];
  /** The latest context condense in this view, shown with the context usage. */
  readonly condense?: StandaloneCondenseProjection;
  readonly execution?: Extract<
    AgentTurnEvent,
    { type: "execution.updated" }
  >["event"]["snapshot"];
  readonly commands: readonly StandaloneCommandProjection[];
  readonly backgroundAgents: readonly StandaloneBackgroundAgentProjection[];
  readonly backgroundApprovals: readonly StandaloneBackgroundAgentProjection[];
  readonly mcpServers: readonly StandaloneMcpServerProjection[];
  readonly lastResult?: AgentTurnResult;
  readonly error?: string;
}

export type StandaloneSessionProjectionAction =
  | {
      readonly type: "session.selected";
      readonly sessionId: string;
      readonly messages?: readonly CoreModelMessage[];
      readonly activeTurnId?: string;
      readonly model?: AgentModelReference;
      readonly reasoningEffort?: CoreReasoningEffort;
      readonly mode?: string;
      readonly writePolicy?: StandaloneSessionProjection["writePolicy"];
      readonly todos?: readonly TodoItem[];
      readonly usage?: StandaloneSessionProjection["usage"];
    }
  | {
      readonly type: "session.new";
      readonly sessionId: string;
      readonly mode: string;
      readonly writePolicy: StandaloneSessionProjection["writePolicy"];
    }
  | { readonly type: "session.recovered" }
  | {
      readonly type: "user.submitted";
      readonly text: string;
      readonly attachments?: readonly StandaloneTranscriptAttachment[];
    }
  | { readonly type: "turn.event"; readonly event: AgentTurnEvent }
  | { readonly type: "turn.result"; readonly result: AgentTurnResult }
  | { readonly type: "turn.cancelling" }
  | { readonly type: "session.cancelled" }
  | {
      readonly type: "interaction.restored";
      readonly interaction: AgentInteractionRequest;
    }
  | {
      readonly type: "activity.refreshed";
      readonly commands: readonly StandaloneCommandProjection[];
      readonly backgroundAgents: readonly StandaloneBackgroundAgentProjection[];
      readonly backgroundApprovals: readonly StandaloneBackgroundAgentProjection[];
    }
  | {
      readonly type: "mcp.refreshed";
      readonly servers: readonly StandaloneMcpServerProjection[];
    }
  | {
      readonly type: "session.settings";
      readonly model?: AgentModelReference;
      readonly reasoningEffort?: CoreReasoningEffort;
    }
  | {
      readonly type: "session.mode";
      readonly mode: string;
      readonly writePolicy: StandaloneSessionProjection["writePolicy"];
    }
  | { readonly type: "todos.refreshed"; readonly todos: readonly TodoItem[] }
  /** A /condense outside a turn (turns report theirs as turn events). */
  | {
      readonly type: "condense.updated";
      /** Undefined restores "no condense yet" when none was needed. */
      readonly condense: StandaloneCondenseProjection | undefined;
    }
  | { readonly type: "controller.failed"; readonly error: string }
  | { readonly type: "controller.closed" };

export function initialStandaloneSessionProjection(
  projectRoot: string,
): StandaloneSessionProjection {
  return {
    schemaVersion: 1,
    revision: 0,
    projectRoot,
    phase: "initializing",
    mode: "code",
    writePolicy: "prompt",
    transcript: [],
    thinking: [],
    tools: [],
    todos: [],
    queuedMessages: [],
    commands: [],
    backgroundAgents: [],
    backgroundApprovals: [],
    mcpServers: [],
  };
}

export function reduceStandaloneSessionProjection(
  state: StandaloneSessionProjection,
  action: StandaloneSessionProjectionAction,
): StandaloneSessionProjection {
  const nextRevision = state.revision + 1;
  switch (action.type) {
    case "session.selected":
      return {
        ...initialStandaloneSessionProjection(state.projectRoot),
        revision: nextRevision,
        sessionId: action.sessionId,
        phase: "idle",
        transcript: action.messages
          ? projectHydratedTranscript(
              action.sessionId,
              action.messages,
              action.activeTurnId,
            )
          : [],
        model: action.model,
        reasoningEffort: action.reasoningEffort,
        mode: action.mode ?? "code",
        writePolicy: action.writePolicy ?? "prompt",
        todos: action.todos ? [...action.todos] : [],
        usage: action.usage,
        pendingInteraction: undefined,
        error: undefined,
      };
    case "session.new":
      return {
        ...initialStandaloneSessionProjection(state.projectRoot),
        revision: nextRevision,
        sessionId: action.sessionId,
        phase: "idle",
        mode: action.mode,
        writePolicy: action.writePolicy,
      };
    case "session.recovered":
      return {
        ...state,
        revision: nextRevision,
        phase: "idle",
        pendingInteraction: undefined,
      };
    case "user.submitted":
      return {
        ...state,
        revision: nextRevision,
        phase: "running",
        error: undefined,
        lastResult: undefined,
        transcript: [
          ...state.transcript.map((message) =>
            message.streaming ? { ...message, streaming: false } : message,
          ),
          {
            id: `${state.sessionId ?? "session"}:user:${nextRevision}`,
            role: "user",
            text: action.text,
            streaming: false,
            attachments: action.attachments,
          },
        ],
      };
    case "turn.event":
      return reduceTurnEvent(state, action.event, nextRevision);
    case "turn.result":
      return {
        ...state,
        revision: nextRevision,
        phase: phaseForResult(action.result),
        pendingInteraction:
          action.result.status === "suspended"
            ? action.result.interaction
            : undefined,
        lastResult: action.result,
        error:
          action.result.status === "failed"
            ? action.result.error.message
            : undefined,
        transcript: state.transcript.map((message) =>
          message.streaming ? { ...message, streaming: false } : message,
        ),
        thinking: state.thinking.map((item) =>
          item.status === "running" ? { ...item, status: "completed" } : item,
        ),
      };
    case "turn.cancelling":
      return { ...state, revision: nextRevision, phase: "cancelling" };
    case "session.cancelled":
      return {
        ...state,
        revision: nextRevision,
        phase: "idle",
        pendingInteraction: undefined,
        transcript: state.transcript.map((message) =>
          message.streaming ? { ...message, streaming: false } : message,
        ),
        thinking: state.thinking.map((item) =>
          item.status === "running" ? { ...item, status: "completed" } : item,
        ),
      };
    case "interaction.restored":
      return {
        ...state,
        revision: nextRevision,
        phase: "awaiting_approval",
        pendingInteraction: action.interaction,
      };
    case "activity.refreshed":
      return {
        ...state,
        revision: nextRevision,
        commands: [...action.commands],
        backgroundAgents: [...action.backgroundAgents],
        backgroundApprovals: [...action.backgroundApprovals],
      };
    case "mcp.refreshed":
      return {
        ...state,
        revision: nextRevision,
        mcpServers: [...action.servers],
      };
    case "session.settings":
      return {
        ...state,
        revision: nextRevision,
        model: action.model,
        reasoningEffort: action.reasoningEffort,
      };
    case "session.mode":
      return {
        ...state,
        revision: nextRevision,
        mode: action.mode,
        writePolicy: action.writePolicy,
      };
    case "todos.refreshed":
      return { ...state, revision: nextRevision, todos: [...action.todos] };
    case "condense.updated":
      // Running while it summarises, so the working indicator shows and
      // Ctrl+C cancels it instead of exiting.
      return {
        ...state,
        revision: nextRevision,
        condense: action.condense,
        phase:
          action.condense?.status === "condensing"
            ? "running"
            : state.phase === "running" || state.phase === "cancelling"
              ? "idle"
              : state.phase,
      };
    case "controller.failed":
      return {
        ...state,
        revision: nextRevision,
        phase: "failed",
        error: action.error,
      };
    case "controller.closed":
      return { ...state, revision: nextRevision, phase: "closed" };
  }
}

function reduceTurnEvent(
  state: StandaloneSessionProjection,
  event: AgentTurnEvent,
  revision: number,
): StandaloneSessionProjection {
  switch (event.type) {
    case "turn.started":
      return {
        ...state,
        revision,
        phase: "running",
        responseTextStart: 0,
        // A failed condense is reported once, not carried into later turns.
        condense:
          state.condense?.status === "failed" ? undefined : state.condense,
        transcript: associateLatestUserWithTurn(state.transcript, event.turnId),
      };
    case "model.resolved":
      return {
        ...state,
        revision,
        model: event.provenance.resolvedModel.model,
      };
    case "thinking.started":
      return {
        ...state,
        revision,
        thinking: upsertThinking(state.thinking, {
          thinkingId: event.thinkingId,
          turnId: event.turnId,
          sequence: event.sequence,
          text: "",
          status: "running",
        }),
      };
    case "thinking.delta": {
      const existing = state.thinking.find(
        (item) => item.thinkingId === event.thinkingId,
      );
      return {
        ...state,
        revision,
        thinking: upsertThinking(state.thinking, {
          thinkingId: event.thinkingId,
          turnId: event.turnId,
          sequence: existing?.sequence ?? event.sequence,
          text: `${existing?.text ?? ""}${event.text}`,
          status: "running",
        }),
      };
    }
    case "thinking.completed": {
      const existing = state.thinking.find(
        (item) => item.thinkingId === event.thinkingId,
      );
      return {
        ...state,
        revision,
        thinking: upsertThinking(state.thinking, {
          thinkingId: event.thinkingId,
          turnId: event.turnId,
          sequence: existing?.sequence ?? event.sequence,
          text: existing?.text ?? "",
          status: "completed",
        }),
      };
    }
    case "response.retry":
      return {
        ...state,
        revision,
        transcript: state.transcript.map((message) =>
          message.role === "assistant" && message.turnId === event.turnId
            ? {
                ...message,
                text: message.text.slice(0, state.responseTextStart ?? 0),
              }
            : message,
        ),
      };
    case "text.delta":
      return {
        ...state,
        revision,
        transcript: appendAssistantDelta(state.transcript, event),
      };
    case "user.interjected":
      return {
        ...state,
        revision,
        transcript: [
          ...state.transcript.map((message) =>
            message.streaming ? { ...message, streaming: false } : message,
          ),
          {
            id: `${event.sessionId}:user:${event.turnId}:${event.sequence}`,
            role: "user",
            text: event.text,
            turnId: event.turnId,
            streaming: false,
          },
        ],
      };
    case "tool.requested":
      return {
        ...state,
        revision,
        responseTextStart:
          state.transcript.find(
            (message) =>
              message.role === "assistant" && message.turnId === event.turnId,
          )?.text.length ?? 0,
        tools: upsertTool(state.tools, {
          toolCallId: event.toolCallId,
          turnId: event.turnId,
          sequence: event.sequence,
          toolName: event.toolName,
          effect: event.effect,
          status: "requested",
          displayInput: event.displayInput,
        }),
      };
    case "tool.started": {
      const existing = state.tools.find(
        (tool) => tool.toolCallId === event.toolCallId,
      );
      return {
        ...state,
        revision,
        tools: upsertTool(state.tools, {
          toolCallId: event.toolCallId,
          turnId: event.turnId,
          sequence: existing?.sequence ?? event.sequence,
          toolName: event.toolName,
          effect: event.effect,
          status: "running",
        }),
      };
    }
    case "tool.completed": {
      const existing = state.tools.find(
        (tool) => tool.toolCallId === event.toolCallId,
      );
      const finalStatus =
        event.toolName === "set_task_status"
          ? finalStatusFromDisplay(event.displayContent)
          : undefined;
      return {
        ...state,
        revision,
        ...(finalStatus
          ? {
              transcript: [
                ...state.transcript.map((message) =>
                  message.streaming
                    ? { ...message, streaming: false }
                    : message,
                ),
                {
                  id: `${event.sessionId}:final:${event.turnId}:${event.toolCallId}`,
                  role: "assistant" as const,
                  text: finalStatus.summary ?? "",
                  turnId: event.turnId,
                  streaming: false,
                  finalStatus,
                },
              ],
            }
          : {}),
        tools: upsertTool(state.tools, {
          toolCallId: event.toolCallId,
          turnId: event.turnId,
          sequence: existing?.sequence ?? event.sequence,
          toolName: event.toolName,
          effect: event.effect,
          status: "completed",
          displayContent: event.displayContent,
        }),
      };
    }
    case "tool.failed": {
      const existing = state.tools.find(
        (tool) => tool.toolCallId === event.toolCallId,
      );
      return {
        ...state,
        revision,
        tools: upsertTool(state.tools, {
          toolCallId: event.toolCallId,
          turnId: event.turnId,
          sequence: existing?.sequence ?? event.sequence,
          toolName: event.toolName,
          effect: event.effect,
          status: "failed",
          error: event.error.message,
        }),
      };
    }
    case "interaction.required":
      return {
        ...state,
        revision,
        phase: "awaiting_approval",
        pendingInteraction: event.interaction,
      };
    case "interaction.resumed":
      return {
        ...state,
        revision,
        phase: "running",
        pendingInteraction: undefined,
        transcript: associateLatestUserWithTurn(state.transcript, event.turnId),
      };
    case "usage.updated":
      return { ...state, revision, usage: event.usage };
    case "context.condensing":
      return {
        ...state,
        revision,
        condense: { status: "condensing", trigger: event.trigger },
      };
    case "context.condensed":
      return {
        ...state,
        revision,
        condense: {
          status: event.status,
          trigger: event.trigger,
          ...(event.message ? { message: event.message } : {}),
        },
      };
    case "execution.updated":
      return { ...state, revision, execution: event.event.snapshot };
    case "turn.completed":
    case "turn.cancelled":
    case "turn.failed":
    case "turn.suspended":
      // The controller applies the host's returned terminal result exactly once.
      // Keep the terminal event observable to subscribers without duplicating state.
      return { ...state, revision };
  }
}

function associateLatestUserWithTurn(
  transcript: readonly StandaloneTranscriptMessage[],
  turnId: string,
): readonly StandaloneTranscriptMessage[] {
  let index = -1;
  for (let candidate = transcript.length - 1; candidate >= 0; candidate -= 1) {
    const message = transcript[candidate];
    if (message?.role === "user" && message.turnId === undefined) {
      index = candidate;
      break;
    }
  }
  if (index < 0) return transcript;
  return [
    ...transcript.slice(0, index),
    { ...transcript[index]!, turnId },
    ...transcript.slice(index + 1),
  ];
}

function appendAssistantDelta(
  transcript: readonly StandaloneTranscriptMessage[],
  event: Extract<AgentTurnEvent, { type: "text.delta" }>,
): readonly StandaloneTranscriptMessage[] {
  // The turn's latest message: after a user interjection, the reply that
  // follows it is a new assistant message.
  let index = -1;
  for (let at = transcript.length - 1; at >= 0; at -= 1) {
    if (transcript[at]!.turnId === event.turnId) {
      // Text after a final-status card is a new message, not part of it.
      if (
        transcript[at]!.role === "assistant" &&
        !transcript[at]!.finalStatus
      ) {
        index = at;
      }
      break;
    }
  }
  if (index >= 0) {
    const existing = transcript[index]!;
    return [
      ...transcript.slice(0, index),
      { ...existing, text: `${existing.text}${event.text}`, streaming: true },
      ...transcript.slice(index + 1),
    ];
  }
  return [
    ...transcript,
    {
      id: `${event.sessionId}:assistant:${event.turnId}:${event.sequence}`,
      role: "assistant",
      text: event.text,
      turnId: event.turnId,
      streaming: true,
    },
  ];
}

function upsertThinking(
  thinking: readonly StandaloneThinkingActivity[],
  item: StandaloneThinkingActivity,
): readonly StandaloneThinkingActivity[] {
  const index = thinking.findIndex(
    (candidate) => candidate.thinkingId === item.thinkingId,
  );
  if (index < 0) return [...thinking, item];
  return [...thinking.slice(0, index), item, ...thinking.slice(index + 1)];
}

function upsertTool(
  tools: readonly StandaloneToolActivity[],
  tool: StandaloneToolActivity,
): readonly StandaloneToolActivity[] {
  const index = tools.findIndex(
    (candidate) => candidate.toolCallId === tool.toolCallId,
  );
  if (index < 0) return [...tools, tool];
  const existing = tools[index]!;
  return [
    ...tools.slice(0, index),
    { ...existing, ...tool },
    ...tools.slice(index + 1),
  ];
}

function projectHydratedTranscript(
  sessionId: string,
  messages: readonly CoreModelMessage[],
  activeTurnId?: string,
): readonly StandaloneTranscriptMessage[] {
  const failedToolCallIds = new Set<string>();
  for (const message of messages) {
    if (typeof message.content === "string") continue;
    for (const block of message.content) {
      if (
        block.type === "tool_result" &&
        "is_error" in block &&
        block.is_error === true
      ) {
        failedToolCallIds.add(block.tool_use_id);
      }
    }
  }
  const projected: StandaloneTranscriptMessage[] = [];
  for (const [index, message] of messages.entries()) {
    // A condense summary is model context, not something the user wrote.
    if (message.isSummary) continue;
    const text =
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter(
              (
                block,
              ): block is Extract<
                (typeof message.content)[number],
                { type: "text" }
              > => block.type === "text",
            )
            .map((block) => block.text)
            .join("\n");
    // The host's <current_mode> block is model context, not the user's words.
    const shown =
      message.role === "user" ? stripModeInstructionBlock(text) : text;
    if (shown) {
      projected.push({
        id: `${sessionId}:history:${index}`,
        role: message.role,
        text: shown,
        streaming: false,
      });
    }
    if (message.role !== "assistant" || typeof message.content === "string") {
      continue;
    }
    // Rebuild each final-status card from its call, as VS Code restores it.
    for (const block of message.content) {
      if (
        block.type !== "tool_use" ||
        block.name !== "set_task_status" ||
        failedToolCallIds.has(block.id)
      ) {
        continue;
      }
      const input = (block.input ?? {}) as Record<string, unknown>;
      if (!isTaskStatus(input.status)) continue;
      const finalStatus = buildTaskStatusMarker({
        status: input.status,
        params: input,
      });
      projected.push({
        id: `${sessionId}:history:${index}:final:${block.id}`,
        role: "assistant",
        text: finalStatus.summary ?? "",
        streaming: false,
        finalStatus,
      });
    }
  }
  return activeTurnId
    ? associateLatestUserWithTurn(projected, activeTurnId)
    : projected;
}

function finalStatusFromDisplay(
  displayContent: unknown,
): FinalMessageMarker | undefined {
  if (typeof displayContent !== "object" || displayContent === null) {
    return undefined;
  }
  const marker = (displayContent as { finalStatus?: unknown }).finalStatus;
  if (typeof marker !== "object" || marker === null) return undefined;
  return isTaskStatus((marker as { status?: unknown }).status)
    ? (marker as FinalMessageMarker)
    : undefined;
}

/**
 * The continue action offered after the latest turn, as VS Code's final
 * card offers it: only while that card is the newest transcript entry.
 */
export function latestContinueAction(
  projection: StandaloneSessionProjection,
): FinalMessageMarker["continueAction"] | undefined {
  return projection.transcript.at(-1)?.finalStatus?.continueAction;
}

function phaseForResult(result: AgentTurnResult): StandaloneSessionPhase {
  if (result.status === "suspended") return "awaiting_approval";
  if (result.status === "failed") return "failed";
  return "idle";
}
