import type {
  ChatMessage,
  ContentBlock,
} from "@agentlink/protocol/chat-transcript";
import {
  ImagePreview,
  imageDownloadName,
  type OpenImageInEditor,
} from "./ImagePreview";
import { ImageSourceCaption } from "./ImageSourceCaption";
import { UserMessageEditMenu } from "./UserMessageEditMenu";
import {
  ToolCallGroup,
  getToolGroupLabel,
  groupActivitySegments,
  segmentBlocks,
  type ActivitySegment,
} from "./ToolCallGroup";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";

import { ApiRequestBlock } from "./ApiRequestBlock";
import { BgAgentBlock } from "./BgAgentBlock";
import { BgAgentResultBlock } from "./BgAgentResultBlock";
import type { BgSessionInfoProps } from "./BackgroundSessionStrip";
import type { DetectedQuestion } from "../questionDetection";
import { ErrorBlock } from "./ErrorBlock";
import { FinalMarkerResult } from "./FinalMarkerResult";
import type { FinalMarkerToolCall } from "@agentlink/protocol/final-status";
import { Fragment } from "preact";
import { LiveLinkIndicator } from "./LiveLinkIndicator";
import { PairingCodeBlock } from "./PairingCodeBlock";
import { QuestionAnswerBlock } from "./QuestionAnswerBlock";
import { useRemoteDisplayImage } from "./RemoteToolDetail";
import { RemoteFinalMarkerResult } from "./RemoteFinalMarkerResult";
import { SkillLoadBlock } from "./SkillLoadBlock";
import { McpPromptBlock } from "./McpPromptBlock";
import { BtwThreadBlock } from "./BtwThreadBlock";
import { parseBtwThreadMessage } from "../../../shared/btwThread";
import { McpResourceUpdateCard } from "../../../shared/ui/McpResourceUpdates";
import { parseMcpPromptPresentation } from "../../../shared/mcpPromptPresentation.js";
import { StreamingText } from "./StreamingText";
import { ThinkingBlock } from "./ThinkingBlock";
import { getLatestThinkingSummary, ThinkingContent } from "./ThinkingContent";
import { ToolCallBlock } from "./ToolCallBlock";
import { RemoteWorkSummaryBlock, WorkSummaryBlock } from "./WorkSummaryBlock";
import { getFinalMessageContinueAction } from "@agentlink/protocol/final-status";
import { getStreamingActivity } from "./activityPresentation";
import { normalizeProjectedToolName } from "../../../shared/chatProjection";
import type { CoreWebCitation } from "@agentlink/protocol/web-activity";
import { getProviderCitations } from "./providerCitations";
import { recordFileLinkClick } from "./fileLinkFeedback";

const TOOL_GROUP_SETTLE_MS = 350;

function getToolSettleKey(messageId: string, toolCallId: string): string {
  return `${messageId}:${toolCallId}`;
}

type DisplayMedia = NonNullable<ChatMessage["displayMedia"]>;

interface AssistantMediaPlacement {
  promotedByToolCallId: Map<string, DisplayMedia>;
  unplaced?: DisplayMedia;
}

function imageExtensionForMimeType(mimeType: string): string {
  if (mimeType === "image/jpeg") return "jpg";
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/gif") return "gif";
  return "png";
}

function placeAssistantDisplayMedia(
  displayMedia: ChatMessage["displayMedia"],
  blocks: ContentBlock[],
): AssistantMediaPlacement {
  const availableImages = (displayMedia?.images ?? []).map((image) => ({
    image,
    used: false,
  }));
  const promotedByToolCallId = new Map<string, DisplayMedia>();
  let fallbackImageIndex = 0;

  for (const block of blocks) {
    if (block.type !== "tool_call" || !block.resultImages?.length) continue;
    const toolName = normalizeProjectedToolName(block.name);
    if (toolName !== "generate_image" && toolName !== "present_images") {
      continue;
    }

    const images = block.resultImages.map((image) => {
      const src = `data:${image.mimeType};base64,${image.data}`;
      const matchingImage = availableImages.find(
        (candidate) =>
          !candidate.used &&
          candidate.image.mimeType === image.mimeType &&
          candidate.image.src === src,
      );
      if (matchingImage) {
        matchingImage.used = true;
        return matchingImage.image.attribution || !image.attribution
          ? matchingImage.image
          : { ...matchingImage.image, attribution: image.attribution };
      }

      fallbackImageIndex += 1;
      return {
        name: `${toolName === "present_images" ? "presented-image" : "generated-image"}-${fallbackImageIndex}.${imageExtensionForMimeType(image.mimeType)}`,
        mimeType: image.mimeType,
        src,
        ...(image.attribution ? { attribution: image.attribution } : {}),
      };
    });
    promotedByToolCallId.set(block.id, { images, documents: [] });
  }

  const unplacedImages = availableImages
    .filter((candidate) => !candidate.used)
    .map((candidate) => candidate.image);
  const unplacedDocuments = displayMedia?.documents ?? [];
  const unplaced =
    unplacedImages.length > 0 || unplacedDocuments.length > 0
      ? { images: unplacedImages, documents: unplacedDocuments }
      : undefined;

  return { promotedByToolCallId, unplaced };
}

function combineDisplayMedia(
  media: Array<DisplayMedia | undefined>,
): DisplayMedia | undefined {
  const images = media.flatMap((item) => item?.images ?? []);
  const documents = media.flatMap((item) => item?.documents ?? []);
  return images.length > 0 || documents.length > 0
    ? { images, documents }
    : undefined;
}

interface MessageBubbleProps {
  message: ChatMessage;
  streaming: boolean;
  detectedQuestion?: (DetectedQuestion & { messageId: string }) | null;
  onDetectedQuestionAnswer?: (payload: string) => void;
  onDismissDetectedQuestion?: (messageId: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenImageInEditor?: OpenImageInEditor;
  onRevealToolCallTerminal?: (id: string) => void;
  onContinueToolCallInBackground?: (id: string) => void;
  onCompleteToolCall?: (id: string) => void;
  onCancelToolCall?: (id: string) => void;
  onPromoteMcpToolApproval?: (promotion: {
    serverName: string;
    bareToolName: string;
    mutationTarget?: import("@agentlink/protocol/tool-result").McpApprovalPromotionMeta["mutationTarget"];
    scope: "session" | "project" | "global";
  }) => void;
  onOpenSpecialBlockPanel?: (block: {
    kind: "mermaid" | "vega" | "vega-lite";
    source: string;
  }) => void;
  onRetry?: () => void;
  onSignIn?: () => void;
  onSignInAnotherAccount?: () => void;
  onCondense?: () => void;
  bgSessions?: BgSessionInfoProps[];
  onStopBackground?: (sessionId: string) => void;
  onOpenTranscript?: (sessionId: string) => void;
  onFinalMarkerContinue?: (prompt: string) => void;
  /** Fork the chat before this user message and restore it for editing. */
  onEditInFork?: (edit: { prompt: string; attachments: string[] }) => void;
  /** Rewind this chat to before this user message and restore it for editing. */
  onRewindToEdit?: (edit: {
    prompt: string;
    attachments: string[];
    restoreFiles: boolean;
  }) => void;
  /** This message has a checkpoint, so rewinding can also restore files. */
  canRestoreFiles?: boolean;
  /** Render the inline live-activity row; off when a pinned status bar owns it. */
  showStreamingActivity?: boolean;
}

export function MessageBubble({
  message,
  streaming,
  detectedQuestion,
  onDetectedQuestionAnswer,
  onDismissDetectedQuestion,
  onOpenFile,
  onOpenImageInEditor,
  onRevealToolCallTerminal,
  onContinueToolCallInBackground,
  onCompleteToolCall,
  onCancelToolCall,
  onPromoteMcpToolApproval,
  onOpenSpecialBlockPanel,
  onRetry,
  onSignIn,
  onSignInAnotherAccount,
  onCondense,
  bgSessions,
  onStopBackground,
  onOpenTranscript,
  onFinalMarkerContinue,
  onEditInFork,
  onRewindToEdit,
  canRestoreFiles = false,
  showStreamingActivity = true,
}: MessageBubbleProps) {
  const citations = useMemo(
    () => getProviderCitations(message.blocks),
    [message.blocks],
  );
  const [showAllDetectedOptions, setShowAllDetectedOptions] = useState(false);
  const [settledToolIds, setSettledToolIds] = useState<Set<string>>(
    () =>
      new Set(
        message.blocks.flatMap((block) =>
          (block.type === "tool_call" || block.type === "skill_load") &&
          block.complete
            ? [getToolSettleKey(message.id, block.id)]
            : [],
        ),
      ),
  );
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const toolSettleTimers = useRef<Map<string, number>>(new Map());

  // Hide spawn_background_agent tool_call — it's replaced by the bg_agent block.
  // Keep get_background_status/result/kill visible so users can see what the foreground
  // agent is doing (e.g. waiting for bg results vs actually stuck).
  const finalMarkerToolId = message.finalMarker?.toolCall?.id;
  const activityBlocks = useMemo(
    () =>
      message.role === "assistant"
        ? (message.blocks ?? []).filter(
            (b) =>
              !(
                b.type === "tool_call" && b.name === "spawn_background_agent"
              ) && !(b.type === "tool_call" && b.id === finalMarkerToolId),
          )
        : [],
    [message.role, message.blocks, finalMarkerToolId],
  );
  // Hide in-flight thinking (shown in the streaming status instead) and
  // completed thinking with no visible text. Some providers return signed
  // thinking with omitted/redacted content, which would otherwise render as an
  // empty expandable "Thinking" box. History restore drops these too.
  const blocks = useMemo(
    () =>
      activityBlocks.filter(
        (block) =>
          !(
            block.type === "thinking" &&
            (!block.complete || block.text.trim().length === 0)
          ),
      ),
    [activityBlocks],
  );
  const streamingActivity = streaming
    ? getStreamingActivity(activityBlocks)
    : undefined;
  const activeThinking =
    streamingActivity?.phase === "reasoning"
      ? [...activityBlocks]
          .reverse()
          .find((block) => block.type === "thinking" && !block.complete)
      : undefined;
  const canExpandThinking =
    activeThinking?.type === "thinking" &&
    activeThinking.text.trim().length > 0;
  const activeThinkingId =
    activeThinking?.type === "thinking" ? activeThinking.id : null;
  const latestThinkingSummary =
    activeThinking?.type === "thinking"
      ? getLatestThinkingSummary(activeThinking.text)
      : null;

  useEffect(() => {
    setThinkingExpanded(false);
  }, [activeThinkingId]);

  const blockSegments = useMemo(
    () =>
      segmentBlocks(blocks, {
        shouldGroupToolCall: (block) =>
          !streaming ||
          settledToolIds.has(getToolSettleKey(message.id, block.id)),
      }),
    [blocks, streaming, settledToolIds, message.id],
  );
  const activitySegments = useMemo(
    () => groupActivitySegments(blockSegments),
    [blockSegments],
  );
  const assistantMediaPlacement = useMemo(
    () => placeAssistantDisplayMedia(message.displayMedia, blocks),
    [message.displayMedia, blocks],
  );

  const parsedAttachments = useMemo(
    () =>
      message.role === "user"
        ? parseAttachments(message.content)
        : { files: [], mediaLabel: null, cleanText: message.content },
    [message.content, message.role],
  );

  useEffect(() => {
    return () => {
      for (const timer of toolSettleTimers.current.values()) {
        window.clearTimeout(timer);
      }
      toolSettleTimers.current.clear();
    };
  }, [message.id]);

  useEffect(() => {
    if (!streaming) {
      for (const timer of toolSettleTimers.current.values()) {
        window.clearTimeout(timer);
      }
      toolSettleTimers.current.clear();
      setSettledToolIds((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }

    const visibleToolIds = new Set(
      blocks
        .filter(
          (block) => block.type === "tool_call" || block.type === "skill_load",
        )
        .map((block) => getToolSettleKey(message.id, block.id)),
    );

    for (const [id, timer] of toolSettleTimers.current.entries()) {
      if (!visibleToolIds.has(id)) {
        window.clearTimeout(timer);
        toolSettleTimers.current.delete(id);
      }
    }

    setSettledToolIds((prev) => {
      let next: Set<string> | null = null;
      for (const id of prev) {
        if (!visibleToolIds.has(id)) {
          next ??= new Set(prev);
          next.delete(id);
        }
      }
      return next ?? prev;
    });

    for (const block of blocks) {
      if (
        (block.type !== "tool_call" && block.type !== "skill_load") ||
        !block.complete ||
        settledToolIds.has(getToolSettleKey(message.id, block.id)) ||
        toolSettleTimers.current.has(getToolSettleKey(message.id, block.id))
      ) {
        continue;
      }

      const settleKey = getToolSettleKey(message.id, block.id);
      const timer = window.setTimeout(() => {
        toolSettleTimers.current.delete(settleKey);
        setSettledToolIds((prev) => {
          if (prev.has(settleKey)) return prev;
          const next = new Set(prev);
          next.add(settleKey);
          return next;
        });
      }, TOOL_GROUP_SETTLE_MS);
      toolSettleTimers.current.set(settleKey, timer);
    }
  }, [blocks, message.id, settledToolIds, streaming]);

  useEffect(() => {
    setShowAllDetectedOptions(false);
  }, [message.id, detectedQuestion?.messageId]);

  if (message.mcpResourceUpdate) {
    return (
      <McpResourceUpdateCard
        text={message.content}
        update={message.mcpResourceUpdate}
      />
    );
  }

  if (message.role === "user") {
    // Annotation messages (follow-up / rejection from approval cards)
    if (message.badge) {
      const isReject = message.badge === "rejection";
      return (
        <div class="message user-message">
          <div
            class={`message-content user-content annotation-${message.badge}`}
          >
            <div class="annotation-badge">
              <i
                class={`codicon codicon-${isReject ? "circle-slash" : "comment"}`}
              />
              {isReject ? "Rejected" : "Follow up"}
            </div>
            {message.content}
          </div>
          <CopyButton text={message.content} />
        </div>
      );
    }
    const { files, mediaLabel, cleanText } = parsedAttachments;
    const displayMedia = message.displayMedia;
    const slashLabel = message.slashCommandLabel;
    const hasSlashLabel = Boolean(message.isSlashCommand && slashLabel);
    const btwThread = parseBtwThreadMessage(cleanText);
    const bodyText = btwThread ? btwThread.text : cleanText;
    const mcpPrompt = parseMcpPromptPresentation(
      bodyText,
      hasSlashLabel ? slashLabel : undefined,
    );
    const skillActivations = message.blocks.filter(
      (block) =>
        block.type === "skill_load" && block.origin === "user_selection",
    );
    const activationCards =
      skillActivations.length > 0 ? (
        <div class="user-skill-activations">
          {skillActivations.map((block) =>
            block.type === "skill_load" ? (
              <SkillLoadBlock key={block.id} block={block} />
            ) : null,
          )}
        </div>
      ) : null;
    const isStandaloneSlashCommand =
      hasSlashLabel &&
      cleanText.length > 0 &&
      cleanText === slashLabel &&
      files.length === 0 &&
      mediaLabel === null &&
      !displayMedia;

    if (isStandaloneSlashCommand) {
      return (
        <div class="message user-message">
          <SlashCommandToolCall label={slashLabel!} />
          {activationCards}
          <CopyButton text={message.content} />
        </div>
      );
    }

    const showAttachmentRow =
      files.length > 0 ||
      mediaLabel !== null ||
      (hasSlashLabel && !mcpPrompt) ||
      message.origin === "browser" ||
      Boolean(displayMedia);

    return (
      <div class="message user-message">
        <div class="message-content user-content">
          {message.handoff && (
            <div class="user-message-handoff">
              <i class="codicon codicon-arrow-right" />
              Continued from {message.handoff.sourceTitle}
            </div>
          )}
          {showAttachmentRow && (
            <UserAttachments
              files={files}
              mediaLabel={mediaLabel}
              displayMedia={displayMedia}
              slashLabel={hasSlashLabel && !mcpPrompt ? slashLabel : undefined}
              remote={message.origin === "browser"}
              onOpenFile={onOpenFile}
              onOpenImageInEditor={onOpenImageInEditor}
            />
          )}
          {btwThread && (
            <BtwThreadBlock thread={btwThread} onOpenFile={onOpenFile} />
          )}
          {mcpPrompt ? (
            <>
              {mcpPrompt.before && (
                <UserText text={mcpPrompt.before} onOpenFile={onOpenFile} />
              )}
              <McpPromptBlock prompt={mcpPrompt} />
              {mcpPrompt.after && (
                <UserText text={mcpPrompt.after} onOpenFile={onOpenFile} />
              )}
            </>
          ) : (
            bodyText && <UserText text={bodyText} onOpenFile={onOpenFile} />
          )}
        </div>
        {activationCards}
        <UserMessageEditMenu
          onRewind={
            onRewindToEdit
              ? () =>
                  onRewindToEdit({
                    prompt: cleanText,
                    attachments: files,
                    restoreFiles: false,
                  })
              : undefined
          }
          onRewindRestoreFiles={
            onRewindToEdit && canRestoreFiles
              ? () =>
                  onRewindToEdit({
                    prompt: cleanText,
                    attachments: files,
                    restoreFiles: true,
                  })
              : undefined
          }
          onFork={
            onEditInFork
              ? () => onEditInFork({ prompt: cleanText, attachments: files })
              : undefined
          }
        />
        <CopyButton
          text={
            mcpPrompt
              ? [mcpPrompt.before, mcpPrompt.body, mcpPrompt.after]
                  .filter(Boolean)
                  .join("\n\n")
              : message.content
          }
        />
      </div>
    );
  }

  const lastIdx = blocks.length - 1;
  const renderSegment = (segment: ActivitySegment): preact.ComponentChild => {
    if (segment.kind === "activity_group") {
      const tools = segment.segments.flatMap((child) =>
        child.kind === "tool_group"
          ? child.blocks
          : child.block.type === "skill_load"
            ? [child.block]
            : [],
      );
      const thinkingCount = segment.segments.filter(
        (child) => child.kind === "single" && child.block.type === "thinking",
      ).length;
      const summary = [
        thinkingCount > 0 &&
          `${thinkingCount} thinking step${thinkingCount === 1 ? "" : "s"}`,
        tools.length > 0 &&
          `${tools.length} tool call${tools.length === 1 ? "" : "s"}`,
        tools.length > 0 && getToolGroupLabel(tools),
      ]
        .filter(Boolean)
        .join(" · ");
      const first = segment.segments[0];
      return (
        <ActivityGroup
          key={`activity-${first.kind === "single" ? first.index : first.blocks[0].id}`}
          summary={summary}
        >
          {segment.segments.map(renderSegment)}
        </ActivityGroup>
      );
    }
    if (segment.kind === "tool_group") {
      const promotedMedia = combineDisplayMedia(
        segment.blocks.map((block) =>
          assistantMediaPlacement.promotedByToolCallId.get(block.id),
        ),
      );
      return (
        <Fragment key={`group-${segment.blocks[0].id}`}>
          <ToolCallGroup
            blocks={segment.blocks}
            onOpenFile={onOpenFile}
            onOpenImageInEditor={onOpenImageInEditor}
            onRevealToolCallTerminal={onRevealToolCallTerminal}
            onContinueToolCallInBackground={onContinueToolCallInBackground}
            onCompleteToolCall={onCompleteToolCall}
            onCancelToolCall={onCancelToolCall}
            onPromoteMcpToolApproval={onPromoteMcpToolApproval}
          />
          {promotedMedia && (
            <UserAttachments
              files={[]}
              mediaLabel={null}
              displayMedia={promotedMedia}
              imageLabel="generated image"
              imageAlt="Generated image"
              onOpenFile={onOpenFile}
              onOpenImageInEditor={onOpenImageInEditor}
            />
          )}
        </Fragment>
      );
    }

    const block = segment.block;
    const blockIndex = segment.index;
    switch (block.type) {
      case "thinking":
        return <ThinkingBlock key={block.id} block={block} />;
      case "tool_call": {
        const promotedMedia = assistantMediaPlacement.promotedByToolCallId.get(
          block.id,
        );
        return (
          <Fragment key={block.id}>
            <ToolCallBlock
              toolCall={block}
              onOpenFile={onOpenFile}
              onOpenImageInEditor={onOpenImageInEditor}
              onRevealToolCallTerminal={onRevealToolCallTerminal}
              onContinueToolCallInBackground={onContinueToolCallInBackground}
              onCompleteToolCall={onCompleteToolCall}
              onCancelToolCall={onCancelToolCall}
              onPromoteMcpToolApproval={onPromoteMcpToolApproval}
            />
            {promotedMedia && (
              <UserAttachments
                files={[]}
                mediaLabel={null}
                displayMedia={promotedMedia}
                imageLabel="generated image"
                imageAlt="Generated image"
                onOpenFile={onOpenFile}
                onOpenImageInEditor={onOpenImageInEditor}
              />
            )}
          </Fragment>
        );
      }
      case "skill_load":
        return <SkillLoadBlock key={block.id} block={block} />;
      case "text": {
        // addQuestionContextMessage inserts a complete preamble while the turn
        // is still running. Short context would otherwise buffer until answered.
        const isQuestionContext =
          blockIndex === 0 && message.id.startsWith("question-context-");
        const isActiveStream =
          streaming && blockIndex === lastIdx && !isQuestionContext;
        return (
          <TextBlock
            key={`text-${blockIndex}`}
            text={block.text}
            citations={citations}
            streaming={isActiveStream}
            showCopy={!isActiveStream}
            onOpenFile={onOpenFile}
            onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
          />
        );
      }
      case "bg_agent":
        return (
          <BgAgentBlock
            key={`bg-${block.sessionId}`}
            sessionId={block.sessionId}
            task={block.task}
            message={block.message}
            resolvedModel={block.resolvedModel}
            resolvedProvider={block.resolvedProvider}
            reasoningEffort={block.reasoningEffort}
            resolvedMode={block.resolvedMode}
            taskClass={block.taskClass}
            routingReason={block.routingReason}
            bgSession={bgSessions?.find((s) => s.id === block.sessionId)}
            onStop={onStopBackground}
          />
        );
      case "bg_agent_result": {
        const bgSession = bgSessions?.find(
          (session) => session.id === block.sessionId,
        );
        return (
          <BgAgentResultBlock
            key={`bgr-${block.sessionId}`}
            sessionId={block.sessionId}
            task={block.task}
            status={block.status}
            resultState={block.resultState}
            terminalReason={block.terminalReason}
            resultText={block.resultText}
            partialOutput={block.partialOutput}
            summary={block.summary}
            resolvedModel={bgSession?.resolvedModel}
            resolvedProvider={bgSession?.resolvedProvider}
            reasoningEffort={bgSession?.reasoningEffort}
            onOpenTranscript={onOpenTranscript}
            onOpenFile={onOpenFile}
          />
        );
      }
      case "question_answer": {
        const askUserCall = block.toolCallId
          ? blocks.find(
              (candidate) =>
                candidate.type === "tool_call" &&
                candidate.id === block.toolCallId,
            )
          : undefined;
        return (
          <QuestionAnswerBlock
            key={`qa-${blockIndex}`}
            block={block}
            askUserInputJson={
              askUserCall?.type === "tool_call"
                ? askUserCall.inputJson
                : undefined
            }
            onOpenFile={onOpenFile}
          />
        );
      }
      case "pairing_code":
        return (
          <PairingCodeBlock key={`pair-${block.pairingId}`} block={block} />
        );
    }
  };

  const finalMarker = !streaming ? message.finalMarker : undefined;
  const finalContinueAction = finalMarker
    ? getFinalMessageContinueAction(finalMarker)
    : undefined;
  const hasVisibleFinalContinueAction =
    Boolean(finalContinueAction) && Boolean(onFinalMarkerContinue);
  const finalRegionClass = finalMarker
    ? `assistant-final-region assistant-final-region-${finalMarker.status}`
    : undefined;

  return (
    <div class="message assistant-message">
      <div class="assistant-blocks">
        {assistantMediaPlacement.unplaced && (
          <UserAttachments
            files={[]}
            mediaLabel={null}
            displayMedia={assistantMediaPlacement.unplaced}
            imageLabel="generated image"
            imageAlt="Generated image"
            onOpenFile={onOpenFile}
            onOpenImageInEditor={onOpenImageInEditor}
          />
        )}
        {activitySegments.map(renderSegment)}

        {/* General live activity stays visible through every streaming gap. */}
        {streamingActivity && showStreamingActivity && (
          <div
            class={`streaming-indicator${canExpandThinking ? " streaming-indicator-expandable" : ""}`}
          >
            {canExpandThinking ? (
              <>
                <button
                  class="streaming-indicator-summary"
                  type="button"
                  aria-expanded={thinkingExpanded}
                  aria-label={
                    latestThinkingSummary
                      ? `${streamingActivity.label} ${latestThinkingSummary}`
                      : streamingActivity.label
                  }
                  onClick={() => setThinkingExpanded((expanded) => !expanded)}
                >
                  <LiveLinkIndicator motion={streamingActivity.motion} />
                  <span class="streaming-thinking-status-copy">
                    <span class="streaming-activity-label">
                      {streamingActivity.label}
                    </span>
                    {latestThinkingSummary && (
                      <span class="streaming-thinking-status-detail">
                        <span aria-hidden="true">↳</span>
                        <span>{latestThinkingSummary}</span>
                      </span>
                    )}
                  </span>
                  <i
                    class={`codicon codicon-chevron-${thinkingExpanded ? "down" : "right"} streaming-indicator-chevron`}
                  />
                </button>
                {thinkingExpanded && (
                  <div class="streaming-indicator-thinking-content">
                    <ThinkingContent text={activeThinking.text} />
                  </div>
                )}
              </>
            ) : (
              <>
                <LiveLinkIndicator motion={streamingActivity.motion} />
                <span class="streaming-activity-label">
                  {streamingActivity.label}
                </span>
              </>
            )}
          </div>
        )}

        {/* Empty response fallback — shown when streaming ended with no visible content */}
        {!streaming &&
          blocks.length === 0 &&
          !message.error &&
          !finalMarker && (
            <div class="message-content assistant-content empty-response">
              (No response)
            </div>
          )}

        {finalMarker && (
          <div class={finalRegionClass}>
            <FinalMarkerHeader marker={finalMarker} />
            {(finalMarker.summary ||
              finalMarker.result ||
              message.remoteFinalResult ||
              (finalMarker.continueAction && finalContinueAction) ||
              finalMarker.toolCall ||
              finalMarker.workSummary ||
              message.remoteWorkSummary ||
              hasVisibleFinalContinueAction) && (
              <FinalMarkerActions
                marker={finalMarker}
                remoteWorkSummary={message.remoteWorkSummary}
                remoteFinalResult={message.remoteFinalResult}
                citations={citations}
                onContinue={onFinalMarkerContinue}
                onOpenFile={onOpenFile}
                onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
              />
            )}
          </div>
        )}
      </div>

      {!streaming &&
        detectedQuestion &&
        !hasVisibleFinalContinueAction &&
        (() => {
          const visibleOptions = showAllDetectedOptions
            ? detectedQuestion.options
            : detectedQuestion.options.slice(0, 6);
          const hiddenCount = Math.max(0, detectedQuestion.options.length - 6);

          return (
            <div class="detected-question-card">
              <div class="detected-question-header">
                <i class="codicon codicon-lightbulb" />
                <span>Detected choice prompt</span>
                {onDismissDetectedQuestion && (
                  <button
                    class="icon-button detected-question-dismiss"
                    title="Dismiss"
                    onClick={() => onDismissDetectedQuestion(message.id)}
                  >
                    <i class="codicon codicon-close" />
                  </button>
                )}
              </div>
              <div class="detected-question-text">
                {detectedQuestion.prompt}
              </div>
              <div class="detected-question-options">
                {visibleOptions.map((opt) => (
                  <button
                    key={`${opt.label}-${opt.payload}`}
                    class="question-option detected-question-option"
                    onClick={() => {
                      onDismissDetectedQuestion?.(message.id);
                      onDetectedQuestionAnswer?.(opt.payload);
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
                {hiddenCount > 0 && !showAllDetectedOptions && (
                  <button
                    class="question-option detected-question-option detected-question-more"
                    onClick={() => setShowAllDetectedOptions(true)}
                    type="button"
                  >
                    Show {hiddenCount} more
                  </button>
                )}
              </div>
            </div>
          );
        })()}

      {message.memoryDisclosure && (
        <MemoryDisclosure disclosure={message.memoryDisclosure} />
      )}

      {/* API request inspector */}
      {message.apiRequest && (
        <ApiRequestBlock
          requestId={message.apiRequest.requestId}
          model={message.apiRequest.model}
          reasoningEffort={message.apiRequest.reasoningEffort}
          inputTokens={message.apiRequest.inputTokens}
          uncachedInputTokens={message.apiRequest.uncachedInputTokens}
          cacheReadTokens={message.apiRequest.cacheReadTokens}
          cacheCreationTokens={message.apiRequest.cacheCreationTokens}
          outputTokens={message.apiRequest.outputTokens}
          usageEstimated={message.apiRequest.usageEstimated}
          durationMs={message.apiRequest.durationMs}
          timeToFirstToken={message.apiRequest.timeToFirstToken}
          transport={message.apiRequest.transport}
          speedTier={message.apiRequest.speedTier}
          contextBreakdown={message.apiRequest.contextBreakdown}
        />
      )}

      {/* Error block */}
      {message.error && (
        <ErrorBlock
          error={message.error.message}
          retryable={message.error.retryable}
          code={message.error.code}
          actions={message.error.actions}
          onRetry={onRetry}
          onSignIn={onSignIn}
          onSignInAnotherAccount={onSignInAnotherAccount}
          onCondense={onCondense}
        />
      )}
    </div>
  );
}

function ActivityGroup({
  summary,
  children,
}: {
  summary: string;
  children: preact.ComponentChildren;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div class="activity-group-block">
      <button
        class="tool-call-header activity-group-header"
        type="button"
        aria-expanded={expanded}
        aria-label={`Activity ${summary}`}
        onClick={() => setExpanded((current) => !current)}
      >
        <i
          class={`codicon codicon-chevron-${expanded ? "down" : "right"} tool-call-chevron`}
        />
        <i class="codicon codicon-lightbulb thinking-icon" />
        <span class="tool-call-name">Activity</span>
        <span class="tool-call-summary">{summary}</span>
      </button>
      {expanded && <div class="activity-group-children">{children}</div>}
    </div>
  );
}

function MemoryDisclosure({
  disclosure,
}: {
  disclosure: NonNullable<ChatMessage["memoryDisclosure"]>;
}) {
  const summaryLabel =
    disclosure.summaryCount === 1
      ? "1 memory summary"
      : `${disclosure.summaryCount} memory summaries`;
  const excerptLabel =
    disclosure.transcriptExcerptCount === 0
      ? null
      : disclosure.transcriptExcerptCount === 1
        ? "1 transcript excerpt"
        : `${disclosure.transcriptExcerptCount} transcript excerpts`;
  const label = excerptLabel
    ? `Memory used · ${summaryLabel}, ${excerptLabel}`
    : `Memory used · ${summaryLabel}`;

  return (
    <details class="memory-disclosure-block">
      <summary class="memory-disclosure-header">
        <i class="codicon codicon-history" />
        <span>{label}</span>
      </summary>
      <div class="memory-disclosure-content">
        <div class="memory-disclosure-note">
          Local conversation memory was injected as background recall, not as
          durable instructions.
        </div>
        {disclosure.sources.length > 0 && (
          <ul class="memory-disclosure-sources">
            {disclosure.sources.map((source) => (
              <li key={`${source.kind}:${source.label}`}>
                <span class="memory-disclosure-source-kind">
                  {source.kind === "transcript" ? "Transcript" : "Summary"}
                </span>
                <span class="memory-disclosure-source-title">
                  {source.title || source.label}
                </span>
                {typeof source.score === "number" && (
                  <span class="memory-disclosure-source-score">
                    {Math.round(source.score * 100)}%
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}

// Regex to extract [Attached: path] markers from user message content
function getFinalMarkerMeta(marker: NonNullable<ChatMessage["finalMarker"]>) {
  switch (marker.status) {
    case "completed":
      return { icon: "check", label: "Task complete" };
    case "waiting_for_user":
      return { icon: "comment-discussion", label: "Waiting for input" };
    case "blocked":
      return { icon: "warning", label: "Blocked" };
    case "cancelled":
      return { icon: "debug-stop", label: "Stopped" };
  }
}

/** Formats an ask duration as "42s", "3m 05s" or "1h 07m". */
export function formatAskElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}h ${pad(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`;
  return `${seconds}s`;
}

function FinalMarkerHeader({
  marker,
}: {
  marker: NonNullable<ChatMessage["finalMarker"]>;
}) {
  const meta = getFinalMarkerMeta(marker);
  const elapsed =
    typeof marker.elapsedMs === "number" && Number.isFinite(marker.elapsedMs)
      ? formatAskElapsed(marker.elapsedMs)
      : undefined;
  return (
    <div class={`final-marker-header final-marker-header-${marker.status}`}>
      <i class={`codicon codicon-${meta.icon}`} />
      <span>{meta.label}</span>
      {elapsed && (
        <span
          class="final-marker-elapsed"
          title="Time since this ask started (after the agent's previous stop)"
        >
          · {elapsed}
        </span>
      )}
    </div>
  );
}

function FinalMarkerActions({
  marker,
  remoteWorkSummary,
  remoteFinalResult,
  citations,
  onContinue,
  onOpenFile,
  onOpenSpecialBlockPanel,
}: {
  marker: NonNullable<ChatMessage["finalMarker"]>;
  remoteWorkSummary?: ChatMessage["remoteWorkSummary"];
  remoteFinalResult?: ChatMessage["remoteFinalResult"];
  citations: readonly CoreWebCitation[];
  onContinue?: (prompt: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenSpecialBlockPanel?: (block: {
    kind: "mermaid" | "vega" | "vega-lite";
    source: string;
  }) => void;
}) {
  const action = getFinalMessageContinueAction(marker);
  return (
    <div class={`final-marker-actions final-marker-actions-${marker.status}`}>
      {marker.summary && (
        <div class="final-marker-summary">
          <StreamingText
            text={marker.summary}
            citations={citations}
            streaming={false}
            onOpenFile={onOpenFile}
            onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
          />
          <CopyButton text={marker.summary} />
        </div>
      )}
      {marker.result ? (
        <FinalMarkerResult
          result={marker.result}
          summary={marker.summary}
          citations={citations}
          onOpenFile={onOpenFile}
          onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
        />
      ) : remoteFinalResult ? (
        <RemoteFinalMarkerResult
          reference={remoteFinalResult}
          summary={marker.summary}
          citations={citations}
          onOpenFile={onOpenFile}
          onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
        />
      ) : null}
      {marker.workSummary ? (
        <WorkSummaryBlock
          summary={marker.workSummary}
          onOpenFile={onOpenFile}
        />
      ) : remoteWorkSummary ? (
        <RemoteWorkSummaryBlock
          reference={remoteWorkSummary}
          onOpenFile={onOpenFile}
        />
      ) : null}
      {marker.autoContinueStopReason && (
        <div class="final-marker-auto-continue-stopped">
          <i class="codicon codicon-debug-pause" />
          <span>{marker.autoContinueStopReason}</span>
        </div>
      )}
      {marker.toolCall && (
        <FinalMarkerToolCallBlock toolCall={marker.toolCall} />
      )}
      {action && (marker.continueAction || onContinue) && (
        <section class="final-marker-next-step" aria-label="Next step">
          {marker.continueAction && (
            <div class="final-marker-next-step-content">
              <div class="final-marker-section-label">Next step</div>
              <div class="final-marker-continue-prompt">{action.prompt}</div>
            </div>
          )}
          {onContinue && (
            <button
              class="final-marker-continue"
              type="button"
              title="Add to composer for review before sending"
              onClick={() => onContinue(action.prompt)}
            >
              {action.label}
            </button>
          )}
        </section>
      )}
    </div>
  );
}

function FinalMarkerToolCallBlock({
  toolCall,
}: {
  toolCall: FinalMarkerToolCall;
}) {
  return (
    <div class="final-marker-tool-call">
      <ToolCallBlock
        toolCall={{
          type: "tool_call",
          id: toolCall.id,
          name: toolCall.name,
          inputJson: toolCall.inputJson,
          result: toolCall.result ?? "",
          complete: true,
          durationMs: toolCall.durationMs,
        }}
      />
    </div>
  );
}

const ATTACHED_FILE_RE = /\[Attached: ([^\]]+)\]\n*/g;
// Regex to extract [N image(s), N file(s) attached] media indicator
const MEDIA_INDICATOR_RE = /\[([^\]]*attached)\]\n*/;

/** Parse attachment markers out of user message text, returning chips + clean text */
function parseAttachments(content: string): {
  files: string[];
  mediaLabel: string | null;
  cleanText: string;
} {
  const files: string[] = [];
  let text = content;

  // Extract file attachments
  let match: RegExpExecArray | null;
  ATTACHED_FILE_RE.lastIndex = 0;
  while ((match = ATTACHED_FILE_RE.exec(content)) !== null) {
    files.push(match[1]);
  }
  text = text.replace(ATTACHED_FILE_RE, "");

  // Extract media indicator (images/files)
  let mediaLabel: string | null = null;
  const mediaMatch = MEDIA_INDICATOR_RE.exec(text);
  if (mediaMatch) {
    mediaLabel = mediaMatch[1];
    text = text.replace(MEDIA_INDICATOR_RE, "");
  }

  return { files, mediaLabel, cleanText: text.trim() };
}

type DisplayImage = NonNullable<ChatMessage["displayMedia"]>["images"][number];

/** One attached/generated image preview; relay-backed images load lazily. */
function UserImagePreviewCard({
  image: projectedImage,
  label,
  alt,
  onOpenImageInEditor,
}: {
  image: DisplayImage;
  label: string;
  alt: string;
  onOpenImageInEditor?: OpenImageInEditor;
}) {
  const { image, loading, error } = useRemoteDisplayImage(projectedImage);
  const attribution = projectedImage.attribution;
  if (!image.src) {
    return (
      <div
        class="user-image-preview-card user-image-preview-pending"
        title={error ?? label}
      >
        <span class="user-attachment-chip user-attachment-media">
          <i
            class={`codicon ${loading ? "codicon-loading codicon-modifier-spin" : "codicon-file-media"}`}
          />
          <span class="user-attachment-chip-name">
            {loading ? `Loading ${label}…` : (error ?? label)}
          </span>
        </span>
        <ImageSourceCaption attribution={attribution} />
      </div>
    );
  }
  return (
    <div class="user-image-preview-card">
      <ImagePreview
        image={image}
        alt={alt}
        className="user-image-preview"
        buttonClassName="user-image-preview-button"
        onOpenInEditor={onOpenImageInEditor}
        showDownload
      />
      <a
        class="icon-button user-image-download"
        href={image.src}
        download={imageDownloadName(image)}
        rel="noopener"
        title={`Download ${label}`}
        aria-label={`Download ${label}`}
        onClick={(event) => event.stopPropagation()}
      >
        <i class="codicon codicon-save" />
      </a>
      <ImageSourceCaption attribution={attribution} />
    </div>
  );
}

/** Renders attachment chips above user message text */
function UserAttachments({
  files,
  mediaLabel,
  displayMedia,
  slashLabel,
  remote,
  imageLabel = "attached image",
  imageAlt = "Attached image",
  onOpenFile,
  onOpenImageInEditor,
}: {
  files: string[];
  mediaLabel: string | null;
  displayMedia?: ChatMessage["displayMedia"];
  slashLabel?: string;
  remote?: boolean;
  imageLabel?: string;
  imageAlt?: string;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenImageInEditor?: OpenImageInEditor;
}) {
  if (
    files.length === 0 &&
    !mediaLabel &&
    !displayMedia &&
    !slashLabel &&
    !remote
  ) {
    return null;
  }
  const documents = displayMedia?.documents ?? [];
  // Named document chips describe the files exactly, so the generic
  // "[N files attached]" text marker would only duplicate them. Surfaces that
  // store raw text (Browser Ask Agent) have no marker at all.
  const visibleMediaLabel = documents.length > 0 ? null : mediaLabel;
  const showChipRow =
    files.length > 0 ||
    documents.length > 0 ||
    Boolean(visibleMediaLabel) ||
    Boolean(slashLabel) ||
    Boolean(remote);

  return (
    <>
      {displayMedia?.images && displayMedia.images.length > 0 && (
        <div class="user-image-previews">
          {displayMedia.images.map((image, index) => (
            <UserImagePreviewCard
              key={`${image.name}-${index}`}
              image={image}
              label={image.name || `${imageLabel} ${index + 1}`}
              alt={image.name || `${imageAlt} ${index + 1}`}
              onOpenImageInEditor={onOpenImageInEditor}
            />
          ))}
        </div>
      )}
      {showChipRow && (
        <div class="user-attachments">
          {files.map((filePath) => {
            const name = filePath.split("/").pop() ?? filePath;
            return (
              <span
                key={filePath}
                class="user-attachment-chip"
                title={filePath}
                onClick={
                  onOpenFile
                    ? (e: MouseEvent) => {
                        e.preventDefault();
                        if (e.currentTarget instanceof HTMLElement) {
                          recordFileLinkClick(e.currentTarget, filePath);
                        }
                        onOpenFile(filePath);
                      }
                    : undefined
                }
                style={onOpenFile ? { cursor: "pointer" } : undefined}
              >
                <i class="codicon codicon-file" />
                <span class="user-attachment-chip-name">{name}</span>
              </span>
            );
          })}
          {documents.map((document, index) => (
            <span
              key={`document-${document.name}-${index}`}
              class="user-attachment-chip user-attachment-document"
              title={document.mimeType}
            >
              <i class="codicon codicon-file" />
              <span class="user-attachment-chip-name">
                {document.name || `Attached file ${index + 1}`}
              </span>
            </span>
          ))}
          {visibleMediaLabel && (
            <span class="user-attachment-chip user-attachment-media">
              <i class="codicon codicon-file-media" />
              <span class="user-attachment-chip-name">{visibleMediaLabel}</span>
            </span>
          )}
          {slashLabel && (
            <span class="user-attachment-chip user-attachment-slash-command">
              <i class="codicon codicon-terminal" />
              <span class="user-attachment-chip-name">{slashLabel}</span>
            </span>
          )}
          {remote && (
            <span class="user-attachment-chip user-attachment-remote">
              <i class="codicon codicon-device-mobile" />
              <span class="user-attachment-chip-name">Remote</span>
            </span>
          )}
        </div>
      )}
    </>
  );
}

function SlashCommandToolCall({ label }: { label: string }) {
  const firstSpace = label.indexOf(" ");
  const command = firstSpace >= 0 ? label.slice(0, firstSpace) : label;
  const args = firstSpace >= 0 ? label.slice(firstSpace + 1).trim() : "";

  return (
    <div class="tool-call-block slash-standalone-command-block">
      <div class="slash-standalone-command-row">
        <i class="codicon codicon-terminal slash-standalone-command-icon" />
        <span class="slash-standalone-command-name">{command}</span>
        {args && <span class="slash-standalone-command-args">{args}</span>}
      </div>
    </div>
  );
}

function UserText({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  return (
    <StreamingText text={text} streaming={false} onOpenFile={onOpenFile} />
  );
}

function TextBlock({
  text,
  citations,
  streaming,
  showCopy,
  onOpenFile,
  onOpenSpecialBlockPanel,
  onRevealStart: onRevealStartProp,
}: {
  text: string;
  citations: readonly CoreWebCitation[];
  streaming: boolean;
  showCopy: boolean;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenSpecialBlockPanel?: (block: {
    kind: "mermaid" | "vega" | "vega-lite";
    source: string;
  }) => void;
  onRevealStart?: () => void;
}) {
  const [revealed, setRevealed] = useState(false);

  const handleRevealStart = useCallback(() => {
    setRevealed(true);
    onRevealStartProp?.();
  }, [onRevealStartProp]);

  return (
    <div
      class="message-content assistant-content"
      style={streaming && !revealed ? { display: "none" } : undefined}
    >
      <StreamingText
        text={text}
        citations={citations}
        streaming={streaming}
        onRevealStart={handleRevealStart}
        onOpenFile={onOpenFile}
        onOpenSpecialBlockPanel={onOpenSpecialBlockPanel}
      />
      {showCopy && extractStandaloneFencedCode(text) === null && (
        <CopyButton text={text} />
      )}
    </div>
  );
}

function extractStandaloneFencedCode(text: string): string | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let openingIndex = 0;
  while (openingIndex < lines.length && lines[openingIndex]?.trim() === "") {
    openingIndex++;
  }

  const opening = lines[openingIndex]?.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!opening) return null;

  const fence = opening[1]!;
  if (fence[0] === "`" && opening[2]?.includes("`")) return null;

  for (
    let closingIndex = openingIndex + 1;
    closingIndex < lines.length;
    closingIndex++
  ) {
    const closing = lines[closingIndex]?.match(/^ {0,3}(`+|~+)[ \t]*$/)?.[1];
    if (
      closing === undefined ||
      closing[0] !== fence[0] ||
      closing.length < fence.length
    ) {
      continue;
    }

    if (lines.slice(closingIndex + 1).some((line) => line.trim() !== "")) {
      return null;
    }
    return lines.slice(openingIndex + 1, closingIndex).join("\n");
  }

  return null;
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const standaloneCode = extractStandaloneFencedCode(text);
  const clipboardText = standaloneCode ?? text;

  const handleCopy = useCallback(() => {
    navigator.clipboard
      ?.writeText(clipboardText)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {
        // Clipboard can be unavailable or reject (e.g. denied permission).
        // Don't surface an unhandled rejection for a copy button.
      });
  }, [clipboardText]);

  const label = copied
    ? "Copied!"
    : standaloneCode !== null
      ? "Copy code block"
      : "Copy message as Markdown";

  return (
    <button
      class={`copy-button ${copied ? "copied" : ""}`}
      onClick={handleCopy}
      title={label}
      aria-label={label}
    >
      <i class={`codicon codicon-${copied ? "check" : "copy"}`} />
    </button>
  );
}
