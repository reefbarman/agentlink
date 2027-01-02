import type { BrowserGatewaySnapshotState } from "../../BrowserGatewayService";
import type {
  BrowserGatewayBackgroundSummary,
  BrowserGatewayOwnerCheckpoint,
  BrowserGatewayTranscriptMessage,
  BrowserGatewayTranscriptText,
} from "../../dataPlane/protocol";
import type {
  ChatMessage,
  ContentBlock,
} from "@agentlink/protocol/chat-transcript";
import type { ChatProjectInfo as ProjectInfo } from "@agentlink/protocol/chat-catalog";

import type { BgSessionInfo } from "@agentlink/protocol/background-result";
import {
  parseBrowserGatewayOwnerInteractionPayload,
  type BrowserGatewayOwnerInteractionPayload,
} from "../../dataPlane/interactionPayload";
export class RelaySnapshotProjector {
  private readonly messageCache = new Map<
    string,
    { revision: number; message: ChatMessage }
  >();
  private helperGenerationId: string | null = null;
  private ownerId: string | null = null;
  private ownerGenerationId: string | null = null;
  private modelCatalogRevision: string | null = null;
  private modelsVersion = 0;
  private pluginCatalogRevision: string | null = null;
  private pluginsVersion = 0;

  project(
    checkpoint: BrowserGatewayOwnerCheckpoint,
    interactionPayload: BrowserGatewayOwnerInteractionPayload | null = null,
  ): BrowserGatewaySnapshotState {
    this.bindIdentity(checkpoint);
    const projects = checkpoint.catalog.projects.map(projectInfo);
    const projectsById = new Map(
      projects.map((project) => [project.projectId, project]),
    );
    const sessions = checkpoint.catalog.sessions.map((session) => ({
      id: session.sessionId,
      mode: session.mode,
      model: session.model,
      title: session.title,
      messageCount: session.messageCount,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      createdAt: session.createdAt,
      lastActiveAt: session.updatedAt,
      ...(resolveProject(session.projectId, projectsById)
        ? { project: resolveProject(session.projectId, projectsById) }
        : {}),
    }));
    const foregroundProject = checkpoint.foreground
      ? resolveForegroundProject(checkpoint, projectsById)
      : null;
    const foreground =
      checkpoint.foreground && foregroundProject
        ? {
            sessionId: checkpoint.foreground.sessionId,
            project: foregroundProject,
            title: checkpoint.foreground.title,
            originalPrompt: checkpoint.foreground.originalPrompt,
            mode: checkpoint.foreground.mode,
            model: checkpoint.foreground.model,
            status: checkpoint.foreground.status,
            interactiveExecutionPhase:
              checkpoint.foreground.interactiveExecutionPhase,
            streaming: checkpoint.foreground.streaming,
            ...(checkpoint.foreground.interrupted !== undefined
              ? { interrupted: checkpoint.foreground.interrupted }
              : {}),
            projectedMessages: this.projectMessages(
              checkpoint.transcript.messages,
            ),
            statusOverride: checkpoint.foreground.statusOverride ?? null,
            thinkingEnabled: checkpoint.foreground.thinkingEnabled ?? true,
            reasoningEffort: checkpoint.foreground.reasoningEffort ?? "high",
            serviceTier: checkpoint.foreground.serviceTier ?? "standard",
            lastInputTokens: checkpoint.foreground.lastInputTokens ?? 0,
            lastOutputTokens: checkpoint.foreground.lastOutputTokens ?? 0,
            lastCacheReadTokens: checkpoint.foreground.lastCacheReadTokens ?? 0,
            estimatedTotalUsed: checkpoint.foreground.estimatedTokens ?? 0,
            messageQueue: checkpoint.ui.queue
              .filter(
                (item) => item.state === "queued" || item.state === "running",
              )
              .map((item) => {
                return {
                  id: item.itemId,
                  text: item.summary,
                  ...(item.skillSelection
                    ? { skillSelection: item.skillSelection }
                    : {}),
                  ...(item.skillSelectionError
                    ? { skillSelectionError: item.skillSelectionError }
                    : {}),
                  ...(item.interjectionReady
                    ? { interjectionReady: true }
                    : {}),
                };
              }),
            questionRequest: interactionPayload?.question ?? null,
            detectedQuestion: null,
            todos: checkpoint.ui.todos.map((todo) => ({
              id: todo.itemId,
              content: todo.text,
              activeForm: todo.text,
              status: todo.state,
            })),
            debugInfo: null,
            systemPrompt: null,
            loadedInstructions: null,
            mcpResourceWatches: checkpoint.foreground.mcpResourceWatches ?? [],
            restoringSession: checkpoint.foreground.restoringSession ?? false,
            revertRecoveryNotice:
              checkpoint.foreground.revertRecoveryNotice ?? null,
            ...(checkpoint.foreground.contextBudget
              ? { contextBudget: { ...checkpoint.foreground.contextBudget } }
              : {}),
            contextHealth: checkpoint.foreground.contextHealth
              ? structuredClone(checkpoint.foreground.contextHealth)
              : null,
            ...(checkpoint.foreground.condenseThreshold !== undefined
              ? {
                  condenseThreshold: checkpoint.foreground.condenseThreshold,
                }
              : {}),
            agentWriteApproval:
              checkpoint.foreground.agentWriteApproval ?? "prompt",
            commandApprovalPolicy:
              checkpoint.foreground.commandApprovalPolicy ?? "safe",
            approvalPolicy:
              checkpoint.foreground.approvalPolicy ?? "on-request",
            approvalReviewer: checkpoint.foreground.approvalReviewer ?? "user",
            executionPreset:
              checkpoint.foreground.executionPreset ?? "native-manual",
            configuredCommandApprovalPolicy:
              checkpoint.foreground.configuredCommandApprovalPolicy ?? "safe",
          }
        : null;

    if (checkpoint.modelCatalogRevision !== this.modelCatalogRevision) {
      this.modelCatalogRevision = checkpoint.modelCatalogRevision;
      this.modelsVersion += 1;
    }
    const pluginCatalogRevision = checkpoint.pluginCatalogRevision ?? "0";
    if (pluginCatalogRevision !== this.pluginCatalogRevision) {
      this.pluginCatalogRevision = pluginCatalogRevision;
      this.pluginsVersion += 1;
    }

    return {
      ui: {
        approval: interactionPayload?.approval ?? null,
        question: interactionPayload?.question ?? null,
        questionProgress: projectQuestionProgress(
          interactionPayload?.questionProgress ?? null,
        ),
        formElicitation: interactionPayload?.formElicitation ?? null,
        urlElicitation: interactionPayload?.urlElicitation ?? null,
        recentEvents: [],
        mcpStatusInfos: [],
      },
      session: {
        projects,
        defaultProjectId: checkpoint.catalog.defaultProjectId,
        repository: projectRepository(checkpoint, projectsById),
        sessions,
        chatWorkspace: checkpoint.catalog.chatWorkspace ?? null,
        foreground,
      },
      background: projectBackground(checkpoint),
      diffs: checkpoint.diffs.map((diff) => ({
        requestId: diff.requestId,
        filePath: diff.filePath,
        operation: diff.operation as "create" | "modify",
        originalPreview: "",
        proposedPreview: "",
        outsideWorkspace: diff.outsideWorkspace,
        createdAt: diff.createdAt,
      })),
      theme: {
        cssVariables: Object.fromEntries(
          checkpoint.theme.variables.map(({ name, value }) => [name, value]),
        ),
        colorScheme: checkpoint.theme.colorScheme,
      },
      modelsVersion: this.modelsVersion,
      pluginsVersion: this.pluginsVersion,
    };
  }

  private bindIdentity(checkpoint: BrowserGatewayOwnerCheckpoint): void {
    if (
      this.helperGenerationId === checkpoint.helperGenerationId &&
      this.ownerId === checkpoint.ownerId &&
      this.ownerGenerationId === checkpoint.ownerGenerationId
    ) {
      return;
    }
    this.helperGenerationId = checkpoint.helperGenerationId;
    this.ownerId = checkpoint.ownerId;
    this.ownerGenerationId = checkpoint.ownerGenerationId;
    this.modelCatalogRevision = null;
    this.modelsVersion = 0;
    this.pluginCatalogRevision = null;
    this.pluginsVersion = 0;
    this.messageCache.clear();
  }

  private projectMessages(
    messages: readonly BrowserGatewayTranscriptMessage[],
  ): ChatMessage[] {
    const visibleIds = new Set(messages.map((message) => message.messageId));
    for (const messageId of this.messageCache.keys()) {
      if (!visibleIds.has(messageId)) this.messageCache.delete(messageId);
    }
    return messages.map((message) => {
      const cached = this.messageCache.get(message.messageId);
      if (cached?.revision === message.revision) return cached.message;
      const projected = projectMessage(message);
      this.messageCache.set(message.messageId, {
        revision: message.revision,
        message: projected,
      });
      return projected;
    });
  }
}

export function parseRelayInteractionPayload(
  value: unknown,
  expected: NonNullable<BrowserGatewayOwnerCheckpoint["ui"]["interaction"]>,
): BrowserGatewayOwnerInteractionPayload {
  let payload: BrowserGatewayOwnerInteractionPayload;
  try {
    payload = parseBrowserGatewayOwnerInteractionPayload(value);
  } catch {
    throw new Error("invalid_relay_interaction_detail");
  }
  const question = payload.question;
  const questionProgress = payload.questionProgress;
  if (
    questionProgress !== null &&
    (!hasRequestId(question) ||
      !hasMatchingRequestId(questionProgress, requestId(question)))
  ) {
    throw new Error("invalid_relay_interaction_detail");
  }
  const primary =
    expected.kind === "approval"
      ? payload.approval
      : expected.kind === "question"
        ? question
        : expected.kind === "form"
          ? payload.formElicitation
          : payload.urlElicitation;
  if (!hasMatchingRequestId(primary, expected.requestId)) {
    throw new Error("invalid_relay_interaction_detail");
  }
  return payload;
}

function projectQuestionProgress(
  progress: BrowserGatewayOwnerInteractionPayload["questionProgress"],
): BrowserGatewaySnapshotState["ui"]["questionProgress"] {
  if (!progress) return null;
  return {
    id: progress.id,
    step: progress.step,
    answers: Object.fromEntries(
      Object.entries(progress.answers).map(([key, answer]) => [
        key,
        isStringArray(answer) ? [...answer] : answer,
      ]),
    ),
    notes: { ...progress.notes },
    origin: progress.origin,
  };
}

function isStringArray(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function hasRequestId(value: unknown): value is { id: string } {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof (value as Record<string, unknown>).id === "string",
  );
}

function requestId(value: { id: string }): string {
  return value.id;
}

function hasMatchingRequestId(value: unknown, requestId: string): boolean {
  return hasRequestId(value) && value.id === requestId;
}

function projectInfo(project: {
  projectId: string;
  displayName: string;
  availability: "available" | "unavailable";
}): ProjectInfo {
  return { ...project };
}

function resolveProject(
  projectId: string | null,
  projects: ReadonlyMap<string, ProjectInfo>,
): ProjectInfo | undefined {
  if (!projectId) return undefined;
  return (
    projects.get(projectId) ?? {
      projectId,
      displayName: projectId,
      availability: "unavailable",
    }
  );
}

function resolveForegroundProject(
  checkpoint: BrowserGatewayOwnerCheckpoint,
  projects: ReadonlyMap<string, ProjectInfo>,
): ProjectInfo | null {
  const session = checkpoint.catalog.sessions.find(
    (candidate) => candidate.sessionId === checkpoint.foreground?.sessionId,
  );
  // A projectless owner (Ask Agent) lists only chats with messages, so a new
  // chat is missing from the catalog until its first message is stored.
  // Dropping the foreground then made the page briefly lose the chat it was
  // sending to, which kept the sent text in the composer.
  const projectlessOwner =
    projects.size === 0 && checkpoint.catalog.defaultProjectId === null;
  if (!session && !projectlessOwner) return null;
  if (!session || session.projectId === null) {
    return {
      projectId: `owner:${checkpoint.ownerId}`,
      displayName: "Projectless session",
      availability: "unavailable",
    };
  }
  return resolveProject(session.projectId, projects) ?? null;
}

function projectRepository(
  checkpoint: BrowserGatewayOwnerCheckpoint,
  projects: ReadonlyMap<string, ProjectInfo>,
): BrowserGatewaySnapshotState["session"]["repository"] {
  if (!checkpoint.repository) return null;
  const foregroundSession = checkpoint.catalog.sessions.find(
    (session) => session.sessionId === checkpoint.foreground?.sessionId,
  );
  const candidateProjectId =
    foregroundSession?.projectId ??
    checkpoint.catalog.defaultProjectId ??
    (projects.size === 1 ? projects.keys().next().value : undefined);
  if (!candidateProjectId) return null;
  return {
    projectId: candidateProjectId,
    ...(checkpoint.repository.branch
      ? { branch: checkpoint.repository.branch }
      : {}),
    dirty: checkpoint.repository.dirty,
  };
}

function projectBackground(
  checkpoint: BrowserGatewayOwnerCheckpoint,
): BgSessionInfo[] {
  const sessions = new Map<string, BrowserGatewayBackgroundSummary>();
  for (const session of [...checkpoint.background, ...checkpoint.fleet]) {
    const current = sessions.get(session.sessionId);
    if (!current || current.updatedAt <= session.updatedAt) {
      sessions.set(session.sessionId, session);
    }
  }
  return [...sessions.values()].map((session) => ({
    id: session.sessionId,
    task: session.title,
    status: backgroundStatus(session.status),
    lastActiveAt: session.updatedAt,
  }));
}

function backgroundStatus(status: string): BgSessionInfo["status"] {
  switch (status) {
    case "queued":
    case "streaming":
    case "tool_executing":
    case "awaiting_approval":
    case "idle":
    case "error":
    case "cancelled":
      return status;
    case "failed":
      return "error";
    case "completed":
      return "idle";
    default:
      return "idle";
  }
}

function projectMessage(message: BrowserGatewayTranscriptMessage): ChatMessage {
  const blocks = message.blocks.flatMap((block) =>
    projectBlock(block, message),
  );
  // The relay carries the synthetic message ID but not the context marker.
  // Background results can precede the preamble; later text is a normal reply.
  if (message.messageId.startsWith("question-context-")) {
    const preamble = blocks.find((block) => block.type === "text");
    if (preamble) preamble.questionContext = true;
  }
  return {
    id: message.messageId,
    role: message.role,
    content: transcriptText(message.content),
    timestamp: message.createdAt,
    blocks,
    ...(message.badge ? { badge: message.badge } : {}),
    ...(message.isSlashCommand !== undefined
      ? { isSlashCommand: message.isSlashCommand }
      : {}),
    ...(message.slashCommandLabel
      ? { slashCommandLabel: message.slashCommandLabel }
      : {}),
    ...(message.origin ? { origin: message.origin } : {}),
    ...(message.mcpResourceUpdate
      ? { mcpResourceUpdate: { ...message.mcpResourceUpdate } }
      : {}),
    ...(message.coordination
      ? {
          coordination: {
            ...message.coordination,
            questions: message.coordination.questions.map((question) => ({
              ...question,
              ...(question.options ? { options: [...question.options] } : {}),
            })),
          },
        }
      : {}),
    ...(message.handoff ? { handoff: { ...message.handoff } } : {}),
    ...(message.checkpointId ? { checkpointId: message.checkpointId } : {}),
    ...(message.displayMedia
      ? { displayMedia: projectDisplayMedia(message) }
      : {}),
    ...projectFinalMarker(message),
    ...(message.surfaceChange ? { surfaceChange: message.surfaceChange } : {}),
    ...(message.error ? { error: message.error } : {}),
    ...(message.apiRequest ? { apiRequest: message.apiRequest } : {}),
    ...(message.condenseInfo ? { condenseInfo: message.condenseInfo } : {}),
    ...(message.warningMessage
      ? { warningMessage: message.warningMessage }
      : {}),
    ...(message.warningRetry ? { warningRetry: message.warningRetry } : {}),
  };
}

/**
 * Relay final markers carry revisions for lazily loaded work summaries and
 * structured results, never the potentially large detail payloads themselves.
 */
function projectFinalMarker(
  message: BrowserGatewayTranscriptMessage,
): Pick<
  ChatMessage,
  "finalMarker" | "remoteWorkSummary" | "remoteFinalResult"
> {
  if (!message.finalMarker) return {};
  const { workSummary, result, ...finalMarker } = message.finalMarker;
  return {
    finalMarker,
    ...(result
      ? {
          remoteFinalResult: {
            messageId: message.messageId,
            contentRevision: result.contentRevision,
          },
        }
      : {}),
    ...(workSummary
      ? {
          remoteWorkSummary: {
            messageId: message.messageId,
            contentRevision: workSummary.contentRevision,
          },
        }
      : {}),
  };
}

/**
 * Relay messages carry byte-free display-media descriptors. Images render with
 * an empty `src` and a `remoteDetail` reference that the transcript resolves
 * lazily through a `display-image` detail request.
 */
function projectDisplayMedia(
  message: BrowserGatewayTranscriptMessage,
): ChatMessage["displayMedia"] {
  const displayMedia = message.displayMedia;
  if (!displayMedia) return undefined;
  return {
    images: displayMedia.images.map((image, index) => ({
      name: image.name,
      mimeType: image.mimeType,
      src: "",
      remoteDetail: {
        messageId: message.messageId,
        contentRevision: displayMedia.contentRevision,
        index,
      },
      ...(image.attribution ? { attribution: image.attribution } : {}),
    })),
    documents: displayMedia.documents.map((document) => ({
      name: document.name,
      mimeType: document.mimeType,
    })),
  };
}

function projectBlock(
  block: BrowserGatewayTranscriptMessage["blocks"][number],
  message: BrowserGatewayTranscriptMessage,
): ContentBlock[] {
  switch (block.type) {
    case "thinking":
      return [
        {
          type: "thinking",
          id: block.blockId,
          text: transcriptText(block.text),
          complete: block.complete,
        },
      ];
    case "text":
      return [{ type: "text", text: transcriptText(block.text) }];
    case "tool_call":
      return [
        {
          type: "tool_call",
          id: block.toolCallId,
          name: block.name,
          inputJson: "",
          result: "",
          complete: block.complete,
          remoteDetail: {
            messageId: message.messageId,
            contentRevision: block.detail?.contentRevision ?? message.revision,
            available: Boolean(block.detail),
            ...block.detail,
          },
          ...(block.durationMs !== undefined
            ? { durationMs: block.durationMs }
            : {}),
          ...(block.startedAt !== undefined
            ? { startedAt: block.startedAt }
            : {}),
          ...(block.progress ? { progress: block.progress } : {}),
          ...(block.coordinationReply
            ? {
                remoteCoordinationReply: {
                  requestId: block.coordinationReply.requestId,
                  status: block.coordinationReply.status,
                  answers: { ...block.coordinationReply.answers },
                  notes: { ...block.coordinationReply.notes },
                },
              }
            : {}),
        },
      ];
    case "skill_load":
      return [
        {
          type: "skill_load",
          id: block.blockId,
          inputJson: "",
          result: "",
          complete: block.complete,
          remoteDetail: {
            messageId: message.messageId,
            contentRevision: block.detail?.contentRevision ?? message.revision,
            available: Boolean(block.detail),
            ...block.detail,
          },
          ...(block.skillName ? { skillName: block.skillName } : {}),
          ...(block.durationMs !== undefined
            ? { durationMs: block.durationMs }
            : {}),
          ...(block.origin === "user_selection"
            ? { origin: block.origin }
            : {}),
        },
      ];
    case "bg_agent":
      return [
        {
          type: "bg_agent",
          sessionId: block.sessionId,
          task: block.task,
          ...(block.resolvedModel
            ? { resolvedModel: block.resolvedModel }
            : {}),
          ...(block.resolvedProvider
            ? { resolvedProvider: block.resolvedProvider }
            : {}),
          ...(block.reasoningEffort
            ? { reasoningEffort: block.reasoningEffort }
            : {}),
          ...(block.resolvedMode ? { resolvedMode: block.resolvedMode } : {}),
          ...(block.taskClass ? { taskClass: block.taskClass } : {}),
          ...(block.requestedModelTier
            ? { requestedModelTier: block.requestedModelTier }
            : {}),
          ...(block.modelTier ? { modelTier: block.modelTier } : {}),
          ...(block.resolvedModelTier
            ? { resolvedModelTier: block.resolvedModelTier }
            : {}),
          ...(block.resolvedModelTierSource
            ? { resolvedModelTierSource: block.resolvedModelTierSource }
            : {}),
          ...(block.modelGroup ? { modelGroup: block.modelGroup } : {}),
          ...(block.message ? { message: transcriptText(block.message) } : {}),
          ...(block.routingReason
            ? { routingReason: block.routingReason }
            : {}),
        },
      ];
    case "bg_agent_result":
      return [
        {
          type: "bg_agent_result",
          sessionId: block.sessionId,
          task: block.task,
          status: block.status,
          ...(block.resultState ? { resultState: block.resultState } : {}),
          ...(block.terminalReason
            ? { terminalReason: block.terminalReason }
            : {}),
          ...(block.result ? { resultText: transcriptText(block.result) } : {}),
          ...(block.partialOutput
            ? { partialOutput: transcriptText(block.partialOutput) }
            : {}),
          ...(block.summary ? { summary: block.summary } : {}),
          ...(block.retrySafe !== undefined
            ? { retrySafe: block.retrySafe }
            : {}),
          ...(block.agentRetryable !== undefined
            ? { agentRetryable: block.agentRetryable }
            : {}),
        },
      ];
    case "question_answer":
      return [
        {
          type: "question_answer",
          ...(block.toolCallId ? { toolCallId: block.toolCallId } : {}),
          items: block.items,
        },
      ];
    case "pairing_status":
      return [];
  }
}

function transcriptText(text: BrowserGatewayTranscriptText): string {
  return text.kind === "inline" ? text.text : text.preview;
}
