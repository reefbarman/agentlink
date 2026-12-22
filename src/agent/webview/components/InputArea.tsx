import {
  AttachmentChip,
  DocumentAttachmentChip,
  ImageAttachmentChip,
} from "./AttachmentChip";
import type {
  ChatModeInfo as ModeInfo,
  ChatReasoningEffort as ReasoningEffort,
  ChatSlashCommandInfo as SlashCommandInfo,
  ChatModelInfo as WebviewModelInfo,
  ExplicitSkillSelection,
} from "@agentlink/protocol/chat-catalog";
import {
  autosizeTextarea,
  canSubmitComposer,
  focusAndAutosizeTextarea,
  observeTextareaAutosize,
} from "../../../shared/composerBehavior";
import {
  findTrailingEmojiShortcode,
  resolveEmojiShortcode,
  shouldOpenEmojiPopup,
} from "../emojiShortcodes";
import {
  getSlashCommandSelectionState,
  parseMatchedSlashCommand,
  shouldOpenSlashPopup,
  wrapSlashCommandInBackticks,
} from "../slashCommandInput";
import {
  applyMcpPromptCompletion,
  parseMcpPromptArguments,
} from "../../../shared/mcpPromptArguments.js";
import { useMcpPromptComposer } from "./useMcpPromptComposer.js";
import { McpPromptArgumentPicker } from "./McpPromptArgumentPicker.js";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import {
  useSlashCommandPopup,
  withSlashCommandDisplayName,
} from "./useSlashCommandPopup";

import type { CommandApprovalPolicy } from "@agentlink/protocol/command-approval-policy";
import type { ComponentChildren } from "preact";
import { ComposerBox } from "../../../shared/ui/ComposerBox";
import { EmojiPopup } from "./EmojiPopup";
import { FilePicker } from "./FilePicker";
import type { Injection } from "../App";
import { ModeSelector } from "./ModeSelector";
import { ModelSelector, type ModelSelectorProps } from "./ModelSelector";
import type { QuestionAttachmentDraft } from "./QuestionCard";
import { ReasoningEffortSelector } from "./ReasoningEffortSelector";
import { SlashCommandPopup } from "./SlashCommandPopup";
import { ToolbarControlButton } from "../../../shared/ui/ToolbarSelector";
import { SpeedTierPicker } from "../../../shared/ui/SpeedTierPicker";
import type { CoreServiceTierSelection } from "@agentlink/protocol/model-catalog";
import type { WriteApprovalSelection } from "@agentlink/protocol/selection-commands";
import { WriteApprovalSelector } from "./WriteApprovalSelector";
import { randomId } from "../../../shared/randomId";
import { useEmojiPopup } from "./useEmojiPopup";
import { useFileMentionPopup } from "./useFileMentionPopup";
import {
  formatVoiceElapsed,
  insertTranscript,
  useComposerVoiceInput,
  type ComposerVoiceInput,
} from "./composerVoiceInput";

/** Alt+M: hold for push-to-talk, tap to toggle dictation. */
const SESSION_APPROVAL_LABELS = ["Ask first", "Auto-run"] as const;

/**
 * Toggle label that always reserves the width of its widest variant, so
 * flipping the toggle never resizes the button or rewraps the toolbar.
 */
function StableToggleLabel({
  current,
  labels,
}: {
  current: string;
  labels: readonly string[];
}) {
  return (
    <span class="toolbar-stable-label">
      {labels.map((label) => (
        <span
          key={label}
          class={label === current ? undefined : "toolbar-stable-label-reserve"}
          aria-hidden={label === current ? undefined : "true"}
        >
          {label}
        </span>
      ))}
    </span>
  );
}

function isVoiceShortcut(event: KeyboardEvent): boolean {
  return (
    event.code === "KeyM" &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey
  );
}

export interface ComposerMedia {
  name: string;
  mimeType: string;
  base64: string;
  kind: "image" | "document";
}

/** A pasted or dropped file held in webview state before sending. */
export interface MediaAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  kind: "image" | "document";
}

const ACCEPTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
const ACCEPTED_DOC_TYPES = new Set([
  "application/json",
  "application/pdf",
  "application/typescript",
  "application/xml",
  "application/x-javascript",
  "application/x-jsonlines",
  "application/x-ndjson",
  "application/x-yaml",
  "text/css",
  "text/csv",
  "text/html",
  "text/javascript",
  "text/jsx",
  "text/markdown",
  "text/plain",
  "text/tsx",
  "text/typescript",
  "text/xml",
  "text/yaml",
]);

const DOCUMENT_EXTENSION_MIME_TYPES: Record<string, string> = {
  c: "text/x-c",
  cc: "text/x-c++src",
  cpp: "text/x-c++src",
  cs: "text/x-csharp",
  css: "text/css",
  csv: "text/csv",
  go: "text/x-go",
  h: "text/x-c",
  hpp: "text/x-c++hdr",
  html: "text/html",
  java: "text/x-java-source",
  js: "text/javascript",
  json: "application/json",
  jsonl: "application/x-jsonlines",
  jsx: "text/jsx",
  kt: "text/x-kotlin",
  log: "text/plain",
  md: "text/markdown",
  mjs: "text/javascript",
  ndjson: "application/x-ndjson",
  pdf: "application/pdf",
  php: "text/x-php",
  py: "text/x-python",
  rb: "text/x-ruby",
  rs: "text/x-rust",
  sh: "text/x-shellscript",
  sql: "text/x-sql",
  swift: "text/x-swift",
  toml: "text/plain",
  ts: "text/typescript",
  tsx: "text/tsx",
  txt: "text/plain",
  xml: "application/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_DOC_BYTES = 10 * 1024 * 1024; // 10 MB (conservative for v1)
const ATTACHMENT_KEY_SEPARATOR = "\u001f";
const LOCAL_BUILTIN_COMMANDS = new Set([
  "new",
  "mode",
  "model",
  "environment",
  "memory",
  "fleet",
  "mcp-watches",
]);

/** Device sources offered by the composer's local media picker buttons. */
export type MediaPickerSource = "files" | "photos" | "camera";

const MEDIA_PICKER_FILE_ACCEPT = [
  ...ACCEPTED_IMAGE_TYPES,
  ...ACCEPTED_DOC_TYPES,
  ...Object.keys(DOCUMENT_EXTENSION_MIME_TYPES).map((ext) => `.${ext}`),
].join(",");

const MEDIA_PICKER_BUTTONS: Record<
  MediaPickerSource,
  { icon: string; title: string; accept: string; capture?: "environment" }
> = {
  files: {
    icon: "codicon-file",
    title: "Add files",
    accept: MEDIA_PICKER_FILE_ACCEPT,
  },
  photos: {
    icon: "codicon-file-media",
    title: "Add photos from library",
    accept: "image/*",
  },
  camera: {
    icon: "codicon-device-camera",
    title: "Take a photo",
    accept: "image/*",
    capture: "environment",
  },
};

function getDocumentMimeType(file: File): string | null {
  if (ACCEPTED_DOC_TYPES.has(file.type)) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase();
  return ext ? (DOCUMENT_EXTENSION_MIME_TYPES[ext] ?? null) : null;
}

export type ComposerSubmitHandler = (
  text: string,
  attachments: string[],
  displayText?: string,
  slashCommandLabel?: string,
  media?: ComposerMedia[],
  skillSelection?: ExplicitSkillSelection,
) => void | boolean | Promise<void | boolean>;

export interface ComposerContextMode {
  key: string;
  questionId?: string;
  title: string;
  placeholder: string;
  initialText: string;
  initialAttachments?: string[];
  initialMedia?: ComposerMedia[];
  onSubmit: ComposerSubmitHandler;
  onCancel: () => void;
  focusComposer?: boolean;
  content?: ComponentChildren;
  actions?: {
    canGoBack: boolean;
    onBack: (text: string, attachments: QuestionAttachmentDraft) => void;
    primaryLabel: string;
    primaryDisabled: boolean;
    onPrimary: (text: string, attachments: QuestionAttachmentDraft) => void;
    hidePrimaryAction?: boolean;
  };
}

interface ComposerDraft {
  text: string;
  attachments: string[];
  mediaAttachments: MediaAttachment[];
}

const EMPTY_COMPOSER_DRAFT: ComposerDraft = {
  text: "",
  attachments: [],
  mediaAttachments: [],
};

interface InputAreaProps {
  onSend: ComposerSubmitHandler;
  /**
   * Chat tab that owns the unsent draft. Each key keeps its own draft while the
   * composer stays mounted. Undefined means the tab is not known yet and leaves
   * the current draft in place.
   */
  draftKey?: string;
  /** Opt in to retaining the draft until delivery is accepted in this chat. */
  sendAcceptanceScope?: string;
  /** Discard retained delivery identity when the user edits or leaves a draft. */
  onDraftChanged?: () => void;
  onInterject?: ComposerSubmitHandler;
  onStop: () => void;
  onPolishPrompt?: (draft: string) => Promise<string>;
  /** Shows a mic button beside send when the surface supports dictation. */
  voiceInput?: ComposerVoiceInput;
  streaming: boolean;
  reasoningEffort: ReasoningEffort;
  onSetReasoningEffort: (effort: ReasoningEffort) => void;
  serviceTier?: CoreServiceTierSelection;
  onSetServiceTier?: (tier: CoreServiceTierSelection) => void;
  onExportTranscript: () => void;
  hasMessages: boolean;
  vscodeApi: { postMessage: (msg: unknown) => void };
  injection: Injection | null;
  onInjectionConsumed: () => void;
  slashCommands?: SlashCommandInfo[];
  mcpSessionId?: string | null;
  onExecuteBuiltinCommand?: (name: string, args: string) => void;
  modes?: ModeInfo[];
  currentMode?: string;
  onSwitchMode?: (slug: string) => void;
  currentModel?: string;
  currentCondenseThreshold?: number;
  availableModels?: WebviewModelInfo[];
  onSelectModel?: (modelId: string) => void;
  onSetCondenseThreshold?: (threshold: number) => void;
  onResetCondenseThreshold?: () => void;
  onSignIn?: ModelSelectorProps["onSignIn"];
  agentWriteApproval?: WriteApprovalSelection;
  onSetAgentWriteApproval?: (mode: WriteApprovalSelection) => void;
  /**
   * A host's per-chat choice (the Assistant): work on its own, or ask before
   * every edit and command. Shown only when the handler is provided.
   */
  sessionApprovalMode?: "autonomous" | "ask";
  onSetSessionApprovalMode?: (mode: "autonomous" | "ask") => void;
  commandApprovalPolicy?: CommandApprovalPolicy;
  /** Surface-specific Approve for Me tooltip (on, off). */
  approveForMeTitles?: { readonly on: string; readonly off: string };
  configuredCommandApprovalPolicy?: Exclude<
    CommandApprovalPolicy,
    "approve-for-me"
  >;
  onSetCommandApprovalPolicy?: (policy: CommandApprovalPolicy) => void;
  autoContinueEnabled?: boolean;
  onToggleAutoContinue?: (enabled: boolean) => void;
  autoContinueStatus?: string;
  allowAttachments?: boolean;
  allowMediaPaste?: boolean;
  /**
   * Shows buttons that open the device file picker, photo library, or camera
   * and add the chosen files as media attachments. Requires allowMediaPaste.
   */
  mediaPickerSources?: readonly MediaPickerSource[];
  allowFileMentions?: boolean;
  allowUriAttachments?: boolean;
  allowThinkingToggle?: boolean;
  allowExportTranscript?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  /** Prevents provider-bound submits while preserving the editable draft. */
  sendBlockedReason?: string;
  placeholder?: string;
  submitOnEnter?: boolean;
  contextMode?: ComposerContextMode | null;
  onComposerEvent?: (
    event: string,
    fields?: Record<string, string | number | boolean | null | undefined>,
  ) => void;
}

export function InputArea({
  onSend,
  onInterject,
  onStop,
  onPolishPrompt,
  voiceInput,
  streaming,
  reasoningEffort,
  onSetReasoningEffort,
  serviceTier = "standard",
  onSetServiceTier,
  onExportTranscript,
  hasMessages,
  vscodeApi,
  injection,
  onInjectionConsumed,
  slashCommands = [],
  mcpSessionId,
  onExecuteBuiltinCommand,
  modes = [],
  currentMode = "code",
  onSwitchMode,
  currentModel = "",
  currentCondenseThreshold,
  availableModels = [],
  onSelectModel,
  onSetCondenseThreshold,
  onResetCondenseThreshold,
  onSignIn,
  agentWriteApproval = "prompt",
  onSetAgentWriteApproval,
  sessionApprovalMode = "autonomous",
  onSetSessionApprovalMode,
  commandApprovalPolicy = "safe",
  approveForMeTitles,
  configuredCommandApprovalPolicy = "safe",
  onSetCommandApprovalPolicy,
  autoContinueEnabled = false,
  onToggleAutoContinue,
  autoContinueStatus,
  allowAttachments = true,
  allowMediaPaste = true,
  mediaPickerSources,
  allowFileMentions = true,
  allowUriAttachments = true,
  allowThinkingToggle = true,
  allowExportTranscript = true,
  disabled = false,
  disabledReason,
  sendBlockedReason,
  placeholder,
  submitOnEnter = true,
  contextMode: requestedContextMode = null,
  onComposerEvent,
  sendAcceptanceScope,
  onDraftChanged,
  draftKey,
}: InputAreaProps) {
  // An open question card can be set aside so the composer behaves as the
  // normal chat input (slash commands such as /mcp, mode/model controls)
  // while the question stays pending and mounted. Keyed to the context so a
  // new question or step brings the card back automatically.
  const [chatInputContextKey, setChatInputContextKey] = useState<string | null>(
    null,
  );
  const questionSetAside =
    Boolean(requestedContextMode?.actions) &&
    chatInputContextKey === requestedContextMode?.key;
  const contextMode = questionSetAside ? null : requestedContextMode;
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [attachmentPreviews, setAttachmentPreviews] = useState<
    Record<string, string>
  >({});
  const [mediaAttachments, setMediaAttachments] = useState<MediaAttachment[]>(
    [],
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Identifies the active draft's content. Versions are never reused, so a
  // late delivery result cannot match a different tab's draft.
  const draftVersionRef = useRef(0);
  const lastDraftVersionRef = useRef(0);
  const bumpDraftVersion = () => {
    draftVersionRef.current = ++lastDraftVersionRef.current;
  };
  const activeDraftKeyRef = useRef(draftKey);
  const inactiveDraftsRef = useRef(
    new Map<string, ComposerDraft & { version: number }>(),
  );
  /**
   * Changes a draft whose tab is no longer selected. Returns false when that
   * draft is the active one, which the caller must update through state.
   */
  const updateInactiveDraft = useCallback(
    (
      key: string | undefined,
      change: (draft: ComposerDraft) => Partial<ComposerDraft>,
    ): boolean => {
      if (key === undefined || key === activeDraftKeyRef.current) return false;
      const draft = inactiveDraftsRef.current.get(key) ?? EMPTY_COMPOSER_DRAFT;
      inactiveDraftsRef.current.set(key, {
        ...draft,
        ...change(draft),
        version: ++lastDraftVersionRef.current,
      });
      return true;
    },
    [],
  );
  const draftChangedRef = useRef(onDraftChanged);
  draftChangedRef.current = onDraftChanged;

  const inputWrapperRef = useRef<HTMLDivElement>(null);
  const requestedAttachmentPreviewsRef = useRef(new Set<string>());
  const clearAttachmentPreviews = useCallback(() => {
    requestedAttachmentPreviewsRef.current.clear();
    setAttachmentPreviews({});
  }, []);
  const normalDraftRef = useRef<ComposerDraft | null>(null);
  const activeContextKeyRef = useRef<string | null>(null);
  // The last chat the composer was bound to. A scope that briefly disappears
  // while the page reloads its snapshot, then returns, is still the same chat:
  // it must not discard a pending delivery or keep an accepted draft.
  const observedScopeRef = useRef(sendAcceptanceScope);
  const observedNormalDraftRef = useRef<typeof normalDraftRef.current>(null);
  useLayoutEffect(() => {
    if (
      sendAcceptanceScope !== undefined &&
      observedScopeRef.current !== sendAcceptanceScope
    ) {
      observedScopeRef.current = sendAcceptanceScope;
      observedNormalDraftRef.current = null;
      bumpDraftVersion();
      draftChangedRef.current?.();
    }
    // Question context temporarily borrows the composer. It does not create a
    // new normal draft or invalidate that draft's uncertain delivery identity.
    if (contextMode || activeContextKeyRef.current !== null) return;
    const previous = observedNormalDraftRef.current;
    if (
      previous?.text === text &&
      previous.attachments === attachments &&
      previous.mediaAttachments === mediaAttachments
    )
      return;
    observedNormalDraftRef.current = { text, attachments, mediaAttachments };
    bumpDraftVersion();
    draftChangedRef.current?.();
  }, [
    text,
    attachments,
    mediaAttachments,
    sendAcceptanceScope,
    contextMode?.key,
  ]);
  const {
    open: emojiOpen,
    query: emojiQuery,
    selectedIndex: emojiSelectedIdx,
    suggestions: emojiSuggestions,
    visible: shouldShowEmojiPopup,
    close: closeEmoji,
    trackAt: trackEmojiAt,
    updateFromInput: updateEmojiFromInput,
    selectNext: selectNextEmoji,
    selectPrevious: selectPreviousEmoji,
    setSelectedIndex: setEmojiSelectedIdx,
    complete: handleEmojiSelect,
  } = useEmojiPopup({
    text,
    onTextChange: setText,
    textareaRef,
  });
  const {
    open: pickerOpen,
    query: pickerQuery,
    close: closePicker,
    openAt: openPickerAt,
    openStandalone: openStandalonePicker,
    updateFromInput: updatePickerFromInput,
    complete: completeFileMention,
  } = useFileMentionPopup({
    text,
    onTextChange: setText,
    textareaRef,
  });
  const hasSubmitContent = canSubmitComposer({
    text,
    hasAttachments: allowAttachments && attachments.length > 0,
    hasMedia: allowMediaPaste && mediaAttachments.length > 0,
  });

  // Keep the textarea's DOM value in sync with `text` WITHOUT making it a fully
  // controlled input. A controlled `value={text}` makes Preact re-apply the prop
  // to the live DOM on every render; on surfaces that re-render frequently (the
  // browser gateway polls a snapshot every 150ms), a render carrying a stale
  // `text` can land between a keystroke's `input` event and its batched setText
  // commit, reverting the just-typed/deleted character — which manifests as the
  // composer "replaying" the last keystroke and locking up under fast edits.
  // Syncing imperatively only when `text` actually changes leaves the live DOM
  // value untouched during typing (handleInput already mirrors it into state),
  // so frequent re-renders can no longer clobber in-progress input.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || el.value === text) return;
    el.value = text;
    autosizeTextarea(el);
  }, [text]);

  useEffect(() => observeTextareaAutosize(textareaRef.current), []);

  const [polishing, setPolishing] = useState(false);
  const [lastPolish, setLastPolish] = useState<{
    original: string;
    polished: string;
  } | null>(null);
  const [polishError, setPolishError] = useState<string | null>(null);

  useEffect(() => {
    setPolishError(null);
  }, [text]);

  const handlePolish = useCallback(async () => {
    if (!onPolishPrompt || polishing) return;
    const draft = textareaRef.current?.value ?? text;
    if (!draft.trim()) return;
    const polishedDraftKey = activeDraftKeyRef.current;
    setPolishError(null);
    setPolishing(true);
    onComposerEvent?.("polish.click", { chars: draft.length });
    try {
      const polished = await onPolishPrompt(draft);
      // The user may have kept typing while the request was in flight; never
      // clobber a draft that no longer matches what was sent for polishing.
      const current = textareaRef.current?.value ?? "";
      if (current !== draft || activeDraftKeyRef.current !== polishedDraftKey) {
        onComposerEvent?.("polish.stale", {});
        return;
      }
      if (!polished.trim() || polished === draft) {
        setLastPolish(null);
        onComposerEvent?.("polish.unchanged", {});
        return;
      }
      setText(polished);
      setLastPolish({ original: draft, polished });
      onComposerEvent?.("polish.applied", { chars: polished.length });
      requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.selectionStart = el.selectionEnd = polished.length;
        }
      });
    } catch (err) {
      setPolishError(err instanceof Error ? err.message : String(err));
      onComposerEvent?.("polish.failed", {});
    } finally {
      setPolishing(false);
    }
  }, [onPolishPrompt, polishing, text, onComposerEvent]);

  // Dictation belongs to the tab it was started in, even if it finishes after
  // another tab is selected.
  const voiceDraftKeyRef = useRef<string | undefined>(undefined);
  const handleVoiceTranscript = useCallback((transcript: string) => {
    if (
      updateInactiveDraft(voiceDraftKeyRef.current, (draft) => ({
        text: insertTranscript(
          draft.text,
          draft.text.length,
          draft.text.length,
          transcript,
        ).value,
      }))
    )
      return;
    const el = textareaRef.current;
    const value = el?.value ?? "";
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = insertTranscript(value, start, end, transcript);
    setText(next.value);
    requestAnimationFrame(() => {
      const current = textareaRef.current;
      if (!current) return;
      current.focus();
      current.selectionStart = current.selectionEnd = next.caret;
      autosizeTextarea(current);
    });
  }, []);
  const [voiceAutoSendPending, setVoiceAutoSendPending] = useState(false);
  const requestVoiceAutoSend = useCallback(() => {
    // Never submit another tab's draft on behalf of this dictation.
    if (
      voiceDraftKeyRef.current === undefined ||
      voiceDraftKeyRef.current === activeDraftKeyRef.current
    )
      setVoiceAutoSendPending(true);
  }, []);
  const {
    status: voiceStatus,
    error: voiceError,
    level: voiceLevel,
    elapsedMs: voiceElapsedMs,
    toggle: toggleVoice,
    pressStart: pressVoiceStart,
    pressEnd: pressVoiceEnd,
    cancel: cancelVoice,
  } = useComposerVoiceInput({
    voiceInput,
    onTranscript: handleVoiceTranscript,
    onAutoSend: requestVoiceAutoSend,
    onEvent: onComposerEvent,
  });
  const voiceActive = voiceStatus !== "idle";
  useLayoutEffect(() => {
    if (voiceActive) voiceDraftKeyRef.current = activeDraftKeyRef.current;
  }, [voiceActive]);
  const handleVoiceShortcutKeyUp = useCallback(
    (event: KeyboardEvent) => {
      if (event.code === "KeyM" || event.key === "Alt") pressVoiceEnd();
    },
    [pressVoiceEnd],
  );

  const handleUndoPolish = useCallback(() => {
    if (!lastPolish) return;
    const { original } = lastPolish;
    setText(original);
    setLastPolish(null);
    onComposerEvent?.("polish.reverted", {});
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.selectionStart = el.selectionEnd = original.length;
      }
    });
  }, [lastPolish, onComposerEvent]);
  const canUndoPolish =
    lastPolish !== null && !polishing && text === lastPolish.polished;

  const displaySlashCommands = useMemo(() => {
    const modelLabel =
      availableModels.find((model) => model.id === currentModel)?.displayName ??
      currentModel;
    return slashCommands.map((command) =>
      withSlashCommandDisplayName(
        command.name === "usage" && command.builtin
          ? {
              ...command,
              description: modelLabel
                ? `Show usage and reset times for ${modelLabel}`
                : "Show usage and reset times for the selected model",
            }
          : command,
      ),
    );
  }, [slashCommands, currentModel, availableModels]);

  const matchedSlashCommand = useMemo(
    () =>
      contextMode ? null : parseMatchedSlashCommand(text, displaySlashCommands),
    [text, displaySlashCommands, contextMode],
  );
  const pendingMedia = useMemo(() => {
    if (mediaAttachments.length === 0) return undefined;
    const result = mediaAttachments.map((m) => {
      const commaIdx = m.dataUrl.indexOf(",");
      const base64 = commaIdx >= 0 ? m.dataUrl.slice(commaIdx + 1) : m.dataUrl;
      return {
        name: m.name,
        mimeType: m.mimeType,
        base64,
        kind: m.kind,
      };
    });
    return result;
  }, [mediaAttachments]);
  const submitQuestionAction = useCallback(
    (action: "back" | "primary") => {
      if (!contextMode?.actions) return;
      const submitAttachments = allowAttachments ? attachments : [];
      const submitMedia = allowMediaPaste ? pendingMedia : undefined;
      const attachmentDraft: QuestionAttachmentDraft = {
        questionId:
          contextMode.questionId ?? contextMode.key.split(":").at(-1) ?? "",
        paths: submitAttachments,
        media: submitMedia ?? [],
      };
      const trimmed = text.trim();
      if (action === "primary" || hasSubmitContent) {
        contextMode.onSubmit(
          trimmed,
          submitAttachments,
          undefined,
          undefined,
          submitMedia,
        );
      }
      if (action === "back") {
        contextMode.actions.onBack(trimmed, attachmentDraft);
      } else {
        contextMode.actions.onPrimary(trimmed, attachmentDraft);
      }
    },
    [
      contextMode,
      allowAttachments,
      attachments,
      allowMediaPaste,
      pendingMedia,
      text,
      hasSubmitContent,
    ],
  );

  const lastSyncedQuestionDraftRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!contextMode?.actions) {
      lastSyncedQuestionDraftRef.current = null;
      return;
    }
    // A new key means the draft still belongs to the previous question until
    // the reset effect below loads this question's initial text.
    if (contextMode.key !== activeContextKeyRef.current) return;
    const submitAttachments = allowAttachments ? attachments : [];
    const submitMedia = allowMediaPaste ? pendingMedia : undefined;
    const signature = JSON.stringify({
      key: contextMode.key,
      text,
      attachments: submitAttachments,
      media: submitMedia,
    });
    if (signature === lastSyncedQuestionDraftRef.current) return;
    lastSyncedQuestionDraftRef.current = signature;
    contextMode.onSubmit(
      text,
      submitAttachments,
      undefined,
      undefined,
      submitMedia,
    );
  }, [
    contextMode?.key,
    contextMode?.actions,
    contextMode?.onSubmit,
    text,
    attachments,
    pendingMedia,
    allowAttachments,
    allowMediaPaste,
  ]);

  const matchedExecutableSlashCommand = useMemo(() => {
    if (!matchedSlashCommand) {
      return null;
    }
    if (
      matchedSlashCommand.command.builtin &&
      ((allowAttachments && attachments.length > 0) ||
        (allowMediaPaste && mediaAttachments.length > 0))
    ) {
      return null;
    }
    return matchedSlashCommand;
  }, [
    matchedSlashCommand,
    attachments.length,
    mediaAttachments.length,
    allowAttachments,
    allowMediaPaste,
  ]);
  const mcp = useMcpPromptComposer(
    (message) => vscodeApi.postMessage(message),
    mcpSessionId,
  );
  const mcpSubmitRef = useRef({ onSend, onInterject, streaming });
  mcpSubmitRef.current = { onSend, onInterject, streaming };
  const [mcpError, setMcpError] = useState("");
  const [mcpSuggestions, setMcpSuggestions] = useState<string[]>([]);
  const mcpPrompt = matchedExecutableSlashCommand?.command.mcpPrompt;
  const [mcpCursor, setMcpCursor] = useState<number | undefined>();
  const [mcpSelectedIndex, setMcpSelectedIndex] = useState(0);
  const [mcpDismissed, setMcpDismissed] = useState(false);
  const syncMcpCursor = useCallback(() => {
    setMcpCursor(textareaRef.current?.selectionStart);
  }, []);
  useEffect(() => {
    const syncSelection = () => {
      if (document.activeElement === textareaRef.current) syncMcpCursor();
    };
    document.addEventListener("selectionchange", syncSelection);
    return () => document.removeEventListener("selectionchange", syncSelection);
  }, [syncMcpCursor]);
  const mcpCommandOffset = mcpPrompt
    ? text.indexOf(
        `/${matchedExecutableSlashCommand!.command.displayName ?? matchedExecutableSlashCommand!.command.name}`,
      )
    : -1;
  const mcpArgsOffset =
    mcpCommandOffset < 0
      ? text.length
      : mcpCommandOffset +
        (
          matchedExecutableSlashCommand!.command.displayName ??
          matchedExecutableSlashCommand!.command.name
        ).length +
        2;
  const mcpArgsText = text.slice(mcpArgsOffset);
  const mcpArgumentCursor = Math.max(
    0,
    (mcpCursor ?? text.length) - mcpArgsOffset,
  );
  useEffect(() => {
    setMcpSuggestions([]);
    setMcpSelectedIndex(0);
    setMcpDismissed(false);
    setMcpError("");
    if (!mcpPrompt?.completions) return;
    const parsed = parseMcpPromptArguments(
      mcpArgsText,
      mcpPrompt.arguments,
      mcpArgumentCursor,
    );
    if (!parsed.active) return;
    let current = true;
    const timer = setTimeout(() => {
      void mcp
        .complete(
          { ...mcpPrompt, arguments: parsed.values },
          parsed.active!.name,
          parsed.active!.value,
        )
        .then((values) => {
          if (current) setMcpSuggestions(values);
        });
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [mcpArgsText, mcpPrompt, mcpSessionId, mcpArgumentCursor]);

  const matchedLocalBuiltin =
    matchedExecutableSlashCommand?.command.builtin === true &&
    LOCAL_BUILTIN_COMMANDS.has(matchedExecutableSlashCommand.command.name);
  const providerSendBlocked =
    Boolean(sendBlockedReason) && !matchedLocalBuiltin;
  const {
    open: slashOpen,
    start: slashStart,
    view: slashView,
    selectedIndex: slashSelectedIdx,
    popupRef: slashPopupRef,
    filteredCommands: filteredSlashCommands,
    query: slashQuery,
    setSelectedIndex: setSlashSelectedIdx,
    visible: shouldShowSlashPopup,
    close: closeSlash,
    openAt: openSlashAt,
    updateFromInput: updateSlashFromInput,
    enterView: enterSlashView,
    back: backSlashView,
    selectNext: selectNextSlash,
    selectPrevious: selectPreviousSlash,
  } = useSlashCommandPopup({
    commands: displaySlashCommands,
    modes,
    currentMode,
    availableModels,
    currentModel,
    matchedCommand: matchedExecutableSlashCommand?.command ?? null,
    inputWrapperRef,
  });

  useLayoutEffect(() => {
    const nextKey = contextMode?.key ?? null;
    const contextChanged = nextKey !== activeContextKeyRef.current;
    const previousDraftKey = activeDraftKeyRef.current;
    const draftKeyChanged =
      draftKey !== undefined && draftKey !== previousDraftKey;
    if (draftKeyChanged) activeDraftKeyRef.current = draftKey;
    // The first known tab adopts whatever was typed before it was known.
    const switchesDraft = draftKeyChanged && previousDraftKey !== undefined;
    if (!contextChanged && !switchesDraft) return;

    let normalDraft: ComposerDraft =
      activeContextKeyRef.current !== null && normalDraftRef.current
        ? normalDraftRef.current
        : { text, attachments, mediaAttachments };
    if (switchesDraft) {
      inactiveDraftsRef.current.set(previousDraftKey, {
        ...normalDraft,
        version: draftVersionRef.current,
      });
      const restored = inactiveDraftsRef.current.get(draftKey);
      inactiveDraftsRef.current.delete(draftKey);
      normalDraft = restored ?? EMPTY_COMPOSER_DRAFT;
      if (restored) draftVersionRef.current = restored.version;
      else bumpDraftVersion();
      // Showing another tab's draft is not an edit to it.
      observedNormalDraftRef.current = normalDraft;
      setLastPolish(null);
      setPolishError(null);
      setMcpError("");
      closeSlash();
      closePicker();
      closeEmoji();
    }
    if (nextKey && !contextChanged) {
      // The same question stays open, so only the draft behind it changes.
      normalDraftRef.current = normalDraft;
      return;
    }

    clearAttachmentPreviews();
    if (nextKey) {
      normalDraftRef.current = normalDraft;
      setText(contextMode?.initialText ?? "");
      setAttachments(contextMode?.initialAttachments ?? []);
      setMediaAttachments(
        (contextMode?.initialMedia ?? []).map((media) => ({
          id: randomId(),
          name: media.name,
          mimeType: media.mimeType,
          dataUrl: `data:${media.mimeType};base64,${media.base64}`,
          kind: media.kind,
        })),
      );
      closeSlash();
      closePicker();
      closeEmoji();
      if (contextMode?.focusComposer !== false) {
        requestAnimationFrame(() => {
          focusAndAutosizeTextarea(textareaRef.current);
        });
      }
    } else {
      setText(normalDraft.text);
      setAttachments(normalDraft.attachments);
      setMediaAttachments(normalDraft.mediaAttachments);
      normalDraftRef.current = null;
    }
    activeContextKeyRef.current = nextKey;
  }, [clearAttachmentPreviews, contextMode?.key, draftKey]);

  const handleSubmit = useCallback(
    (asInterjection = false) => {
      const trimmed = text.trim();
      onComposerEvent?.("submit.attempt", {
        textChars: trimmed.length,
        hasSubmitContent,
        streaming,
        asInterjection,
        attachmentCount: allowAttachments ? attachments.length : 0,
        mediaCount: allowMediaPaste ? mediaAttachments.length : 0,
        slashMatch: Boolean(matchedExecutableSlashCommand),
      });
      if (disabled) {
        onComposerEvent?.("submit.ignored", { reason: "disabled" });
        return;
      }
      if (providerSendBlocked) {
        onComposerEvent?.("submit.ignored", { reason: "provider_setup" });
        return;
      }
      if (!hasSubmitContent) {
        onComposerEvent?.("submit.ignored", { reason: "empty" });
        return;
      }

      if (contextMode?.actions) {
        // The composer tick is still available for direct-confirmation cards.
        // It must complete the card action, not merely save the draft context.
        submitQuestionAction("primary");
        return;
      }

      const submitAttachments = allowAttachments ? attachments : [];
      const submitMedia = allowMediaPaste ? pendingMedia : undefined;
      const submitMessage = contextMode
        ? contextMode.onSubmit
        : asInterjection && onInterject
          ? onInterject
          : onSend;

      const submittedDraftVersion = draftVersionRef.current;
      const submittedDraftKey = activeDraftKeyRef.current;
      const settleSubmission = (
        submission: ReturnType<ComposerSubmitHandler>,
      ) => {
        if (contextMode || sendAcceptanceScope === undefined) return;
        void Promise.resolve(submission)
          .then((accepted) => {
            if (
              submittedDraftKey !== undefined &&
              submittedDraftKey !== activeDraftKeyRef.current
            ) {
              // Accepted after another tab was selected: drop the sent draft so
              // it is not offered again, unless it has changed since.
              const drafts = inactiveDraftsRef.current;
              if (
                accepted !== false &&
                drafts.get(submittedDraftKey)?.version === submittedDraftVersion
              )
                drafts.delete(submittedDraftKey);
              return;
            }
            if (
              accepted === false ||
              observedScopeRef.current !== sendAcceptanceScope ||
              draftVersionRef.current !== submittedDraftVersion
            )
              return;
            if (activeContextKeyRef.current !== null) {
              // The agent may ask a question before the acknowledgement arrives.
              // Clear the accepted normal draft, not the question being answered.
              normalDraftRef.current = {
                text: "",
                attachments: [],
                mediaAttachments: [],
              };
              return;
            }
            // Preserve edits and attachments added while delivery was pending.
            setText((current) => (current === text ? "" : current));
            setAttachments((current) =>
              current.filter((item) => !submitAttachments.includes(item)),
            );
            setMediaAttachments((current) =>
              current.filter((item) => !mediaAttachments.includes(item)),
            );
            clearAttachmentPreviews();
          })
          .catch(() => {});
      };

      if (!contextMode && matchedExecutableSlashCommand?.command.mcpPrompt) {
        if (mcp.pending) return;
        const match = matchedExecutableSlashCommand;
        const prompt = match.command.mcpPrompt!;
        const parsed = parseMcpPromptArguments(match.args, prompt.arguments);
        if (parsed.missing.length > 0) {
          setMcpError(`Fill in: ${parsed.missing.join(", ")}`);
          return;
        }
        void mcp
          .prepare({ ...prompt, arguments: parsed.values })
          .then((result) => {
            if (result.error) setMcpError(result.error);
            if (!result.text) return;
            const current = mcpSubmitRef.current;
            const send =
              asInterjection && current.streaming && current.onInterject
                ? current.onInterject
                : current.onSend;
            const submission = send(
              [match.prefixText, result.text].filter(Boolean).join("\n\n"),
              submitAttachments,
              undefined,
              match.displayText,
              submitMedia,
            );
            if (sendAcceptanceScope !== undefined) {
              settleSubmission(submission);
              closeSlash();
              return;
            }
            // Don't erase a new draft typed while the approval card was open.
            setText((current) => (current === text ? "" : current));
            setAttachments((current) =>
              current.filter((item) => !submitAttachments.includes(item)),
            );
            setMediaAttachments((current) =>
              current.filter((item) => !mediaAttachments.includes(item)),
            );
            clearAttachmentPreviews();
            closeSlash();
          });
        return;
      }

      if (!contextMode && matchedExecutableSlashCommand) {
        if (
          sendAcceptanceScope === undefined ||
          matchedExecutableSlashCommand.command.builtin
        ) {
          setText("");
          setAttachments([]);
          setMediaAttachments([]);
          clearAttachmentPreviews();
        }
        closeSlash();
        if (textareaRef.current) textareaRef.current.style.height = "auto";

        const { command, args, displayText, userText, prefixText } =
          matchedExecutableSlashCommand;
        if (command.builtin) {
          onComposerEvent?.("submit.builtin", { command: command.name });
          onExecuteBuiltinCommand?.(command.name, args);
        } else if (command.body) {
          const contextParts = [prefixText, args].filter(
            (part) => part.length > 0,
          );
          const commandInput = contextParts.join("\n\n");
          const selection =
            command.source === "skill" &&
            command.directActivation &&
            command.skillId &&
            command.skillRevision
              ? {
                  skillId: command.skillId,
                  skillRevision: command.skillRevision,
                }
              : undefined;
          const finalText = selection
            ? commandInput
            : commandInput
              ? `${commandInput}\n\n${command.body}`
              : command.body;
          onComposerEvent?.("submit.send", {
            route: "slash_command_body",
            command: command.name,
          });
          settleSubmission(
            submitMessage(
              finalText,
              submitAttachments,
              userText,
              displayText,
              submitMedia,
              ...(selection ? ([selection] as const) : []),
            ),
          );
        }
        return;
      }

      onComposerEvent?.("submit.send", { route: "message" });
      const submission = submitMessage(
        trimmed,
        submitAttachments,
        undefined,
        undefined,
        submitMedia,
      );
      settleSubmission(submission);
      if (!contextMode && sendAcceptanceScope === undefined) {
        setText("");
        setAttachments([]);
        setMediaAttachments([]);
        clearAttachmentPreviews();
        if (textareaRef.current) {
          textareaRef.current.style.height = "auto";
        }
      }
    },
    [
      text,
      mcpSessionId,
      mcp.pending,
      attachments,
      mediaAttachments,
      allowAttachments,
      allowMediaPaste,
      hasSubmitContent,
      onSend,
      onInterject,
      matchedExecutableSlashCommand,
      onExecuteBuiltinCommand,
      closeSlash,
      pendingMedia,
      onComposerEvent,
      streaming,
      disabled,
      providerSendBlocked,
      contextMode,
      clearAttachmentPreviews,
      submitQuestionAction,
      sendAcceptanceScope,
    ],
  );

  // Hands-free dictation: submit once the final transcript is in the draft.
  useEffect(() => {
    if (!voiceAutoSendPending) return;
    setVoiceAutoSendPending(false);
    if (text.trim()) handleSubmit();
  }, [voiceAutoSendPending, text, handleSubmit]);

  // Commands that execute immediately with no args needed
  const ZERO_ARG_BUILTINS = new Set([
    "new",
    "fork",
    "condense",
    "context-doctor",
    "workspace",
    "checkpoint",
    "revert",
    "help",
    "skills",
    "mcp",
    "mcp-watches",
    "mcp-refresh",
    "worktree",
    "pair",
  ]);
  // Commands that open a sub-picker
  const SUB_PICKER_CMDS = new Set(["mode", "model", "mcp-config"]);

  const handleSlashSelect = useCallback(
    (cmd: SlashCommandInfo) => {
      const before = slashStart >= 0 ? text.slice(0, slashStart) : "";
      const selectionState = getSlashCommandSelectionState(
        text,
        slashStart,
        cmd.displayName ?? cmd.name,
      );

      // Virtual sub-picker selections (prefixed with __)
      if (cmd.name.startsWith("__mcp:")) {
        const scope = cmd.name.slice(6) as "project" | "global";
        setText(before);
        closeSlash();
        onExecuteBuiltinCommand?.("mcp-config", scope);
        return;
      }
      if (cmd.name.startsWith("__mode:")) {
        const slug = cmd.name.slice(7);
        setText(before);
        closeSlash();
        onSwitchMode?.(slug);
        return;
      }
      if (cmd.name.startsWith("__model:")) {
        const modelId = cmd.name.slice(8);
        setText(before);
        closeSlash();
        onExecuteBuiltinCommand?.("model", modelId);
        return;
      }

      // Commands that drill into a sub-picker — clear typed text, stay open
      if (SUB_PICKER_CMDS.has(cmd.name)) {
        setText(before);
        enterSlashView(cmd.name as "mode" | "model" | "mcp-config");
        return;
      }

      // Everything else closes the popup first
      closeSlash();

      if (
        providerSendBlocked &&
        !(cmd.builtin && LOCAL_BUILTIN_COMMANDS.has(cmd.name))
      ) {
        setText(selectionState.replacementText);
        requestAnimationFrame(() => {
          focusAndAutosizeTextarea(textareaRef.current);
        });
        return;
      }

      if (cmd.builtin) {
        if (
          ZERO_ARG_BUILTINS.has(cmd.name) &&
          !selectionState.args &&
          (!allowAttachments || attachments.length === 0) &&
          (!allowMediaPaste || mediaAttachments.length === 0)
        ) {
          setText(before);
          onExecuteBuiltinCommand?.(cmd.name, "");
        } else {
          setText(selectionState.replacementText);
          requestAnimationFrame(() => {
            if (textareaRef.current) {
              textareaRef.current.focus();
              textareaRef.current.selectionStart =
                selectionState.replacementText.length;
              textareaRef.current.selectionEnd =
                selectionState.replacementText.length;
            }
          });
        }
      } else if (cmd.mcpPrompt) {
        setText(selectionState.replacementText);
        requestAnimationFrame(() =>
          focusAndAutosizeTextarea(textareaRef.current),
        );
      } else if (cmd.body) {
        if (selectionState.args) {
          setText(selectionState.replacementText);
          requestAnimationFrame(() => {
            if (textareaRef.current) {
              textareaRef.current.focus();
              textareaRef.current.selectionStart =
                selectionState.replacementText.length;
              textareaRef.current.selectionEnd =
                selectionState.replacementText.length;
            }
          });
        } else {
          setText(before);
          const selection =
            cmd.source === "skill" &&
            cmd.directActivation &&
            cmd.skillId &&
            cmd.skillRevision
              ? { skillId: cmd.skillId, skillRevision: cmd.skillRevision }
              : undefined;
          const label = `/${cmd.displayName ?? cmd.name}`;
          if (selection) {
            onSend(
              before.trim(),
              [],
              [before.trim(), label].filter(Boolean).join("\n"),
              label,
              undefined,
              selection,
            );
          } else {
            onSend(cmd.body, [], label);
          }
        }
      }
    },
    [
      text,
      slashStart,
      closeSlash,
      onExecuteBuiltinCommand,
      onSwitchMode,
      onSend,
      enterSlashView,
      allowAttachments,
      allowMediaPaste,
      attachments.length,
      mediaAttachments.length,
      providerSendBlocked,
    ],
  );

  const mcpActiveArgument = mcpPrompt
    ? parseMcpPromptArguments(
        mcpArgsText,
        mcpPrompt.arguments,
        mcpArgumentCursor,
      ).active
    : undefined;
  const mcpArgumentIndex =
    mcpPrompt?.arguments.findIndex(
      (argument) => argument.name === mcpActiveArgument?.name,
    ) ?? -1;
  const mcpSuggestionsVisible =
    !shouldShowSlashPopup &&
    !mcpDismissed &&
    !mcp.pending &&
    mcpSuggestions.length > 0;
  const selectMcpCompletion = useCallback(
    (value: string) => {
      if (!mcpActiveArgument || !matchedExecutableSlashCommand) return;
      const replaced = applyMcpPromptCompletion(
        mcpArgsText,
        mcpActiveArgument,
        value,
      );
      // Retain the exact prefix and trailing question, including when the
      // user moves back into an earlier argument of a pasted command.
      setText(`${text.slice(0, mcpArgsOffset)}${replaced.text}`);
      setMcpSuggestions([]);
      setMcpCursor(mcpArgsOffset + replaced.cursor);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(
          mcpArgsOffset + replaced.cursor,
          mcpArgsOffset + replaced.cursor,
        );
      });
    },
    [
      mcpActiveArgument,
      matchedExecutableSlashCommand,
      mcpArgsText,
      text,
      mcpArgsOffset,
    ],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (mcpSuggestionsVisible) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          setMcpSelectedIndex(
            (index) =>
              (index +
                (e.key === "ArrowDown" ? 1 : -1) +
                mcpSuggestions.length) %
              mcpSuggestions.length,
          );
          return;
        }
        if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
          e.preventDefault();
          const selected = mcpSuggestions[mcpSelectedIndex];
          if (selected !== undefined) selectMcpCompletion(selected);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setMcpDismissed(true);
          return;
        }
      }
      // Handle emoji popup navigation
      if (shouldShowEmojiPopup) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          selectNextEmoji(emojiSuggestions.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          selectPreviousEmoji(emojiSuggestions.length);
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          const selected = emojiSuggestions[emojiSelectedIdx];
          if (selected) {
            handleEmojiSelect(selected);
          }
          return;
        }
        if (e.key === "Tab") {
          e.preventDefault();
          const selected = emojiSuggestions[emojiSelectedIdx];
          if (selected) {
            handleEmojiSelect(selected);
          }
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          closeEmoji();
          return;
        }
      }

      // Handle slash popup navigation
      if (shouldShowSlashPopup) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          selectNextSlash(filteredSlashCommands.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          selectPreviousSlash(filteredSlashCommands.length);
          return;
        }
        if (e.key === "Home" && filteredSlashCommands.length > 0) {
          e.preventDefault();
          setSlashSelectedIdx(0);
          return;
        }
        if (e.key === "End" && filteredSlashCommands.length > 0) {
          e.preventDefault();
          setSlashSelectedIdx(filteredSlashCommands.length - 1);
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          const cmd = filteredSlashCommands[slashSelectedIdx];
          if (cmd) handleSlashSelect(cmd);
          return;
        }
        if (e.key === "Tab") {
          e.preventDefault();
          const cmd = filteredSlashCommands[slashSelectedIdx];
          if (cmd && !cmd.name.startsWith("__")) {
            const selectionState = getSlashCommandSelectionState(
              text,
              slashStart,
              cmd.displayName ?? cmd.name,
            );
            setText(selectionState.replacementText);
            closeSlash();
            requestAnimationFrame(() => {
              if (textareaRef.current) {
                textareaRef.current.focus();
                textareaRef.current.selectionStart =
                  selectionState.replacementText.length;
                textareaRef.current.selectionEnd =
                  selectionState.replacementText.length;
              }
            });
          }
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          if (slashView !== "main") {
            backSlashView();
          } else {
            closeSlash();
          }
          return;
        }
      }
      // Let FilePicker handle navigation keys when open
      if (
        pickerOpen &&
        ["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(e.key)
      ) {
        return;
      }
      if (
        e.key === "Escape" &&
        (voiceStatus === "recording" || voiceStatus === "starting")
      ) {
        e.preventDefault();
        cancelVoice();
        return;
      }
      if (voiceInput && isVoiceShortcut(e)) {
        // Option+M would otherwise type "µ" on macOS.
        e.preventDefault();
        if (!e.repeat && !voiceInput?.disabledReason) pressVoiceStart();
        return;
      }
      if (
        contextMode?.actions?.hidePrimaryAction &&
        e.key === "Enter" &&
        (e.metaKey || e.ctrlKey)
      ) {
        e.preventDefault();
        onComposerEvent?.("submit.key", { key: "Cmd/Ctrl+Enter" });
        handleSubmit();
      } else if (
        contextMode?.actions &&
        !contextMode.actions.hidePrimaryAction &&
        !(contextMode.actions.primaryDisabled && !hasSubmitContent) &&
        e.key === "Enter" &&
        (e.metaKey || e.ctrlKey)
      ) {
        e.preventDefault();
        onComposerEvent?.("submit.key", { key: "Cmd/Ctrl+Enter" });
        submitQuestionAction("primary");
      } else if (
        !contextMode?.actions &&
        submitOnEnter &&
        e.key === "Enter" &&
        !e.shiftKey
      ) {
        e.preventDefault();
        onComposerEvent?.("submit.key", { key: "Enter" });
        handleSubmit();
      }
    },
    [
      handleSubmit,
      mcpSuggestionsVisible,
      mcpSuggestions,
      mcpSelectedIndex,
      selectMcpCompletion,
      submitOnEnter,
      contextMode,
      submitQuestionAction,
      hasSubmitContent,
      pickerOpen,
      filteredSlashCommands,
      slashSelectedIdx,
      handleSlashSelect,
      closeSlash,
      backSlashView,
      selectNextSlash,
      selectPreviousSlash,
      setSlashSelectedIdx,
      shouldShowSlashPopup,
      shouldShowEmojiPopup,
      emojiSuggestions,
      emojiSelectedIdx,
      handleEmojiSelect,
      closeEmoji,
      selectNextEmoji,
      selectPreviousEmoji,
      onComposerEvent,
      voiceStatus,
      cancelVoice,
      voiceInput,
      pressVoiceStart,
    ],
  );

  const handleFileSelect = useCallback(
    (path: string) => {
      if (!allowAttachments) {
        closePicker();
        return;
      }

      completeFileMention(path);
      if (!attachments.includes(path)) {
        setAttachments((prev) => [...prev, path]);
      }
    },
    [allowAttachments, attachments, closePicker, completeFileMention],
  );

  const handleRemoveAttachment = useCallback((path: string) => {
    setAttachments((prev) => prev.filter((p) => p !== path));
    requestedAttachmentPreviewsRef.current.delete(path);
    setAttachmentPreviews((prev) => {
      if (!(path in prev)) return prev;
      const next = { ...prev };
      delete next[path];
      return next;
    });
  }, []);

  const handleRemoveMedia = useCallback((id: string) => {
    setMediaAttachments((prev) => prev.filter((m) => m.id !== id));
  }, []);

  // Files are read asynchronously, so the tab may have changed by the time one
  // is ready.
  const addMediaToDraft = useCallback(
    (key: string | undefined, attachment: MediaAttachment) => {
      if (
        !updateInactiveDraft(key, (draft) => ({
          mediaAttachments: [...draft.mediaAttachments, attachment],
        }))
      )
        setMediaAttachments((prev) => [...prev, attachment]);
    },
    [updateInactiveDraft],
  );

  /**
   * Reads accepted image/document files into media attachments. Returns how
   * many files were accepted (including ones rejected only for size).
   */
  const addMediaFiles = useCallback(
    (files: File[], fallbackNamePrefix: string): number => {
      const targetDraftKey = activeDraftKeyRef.current;
      const acceptedFiles = files.filter(
        (file) =>
          ACCEPTED_IMAGE_TYPES.has(file.type) || getDocumentMimeType(file),
      );

      for (const file of acceptedFiles) {
        const isImage = ACCEPTED_IMAGE_TYPES.has(file.type);
        const docMimeType = isImage ? null : getDocumentMimeType(file);
        if (!isImage && !docMimeType) continue;
        const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_DOC_BYTES;

        if (file.size > maxBytes) {
          const limitMB = Math.round(maxBytes / (1024 * 1024));
          const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
          vscodeApi.postMessage({
            command: "agentToast",
            message: `File too large (${sizeMB}MB). Max ${limitMB}MB for ${isImage ? "images" : "files"}.`,
            level: "error",
          });
          continue;
        }

        const fileName =
          file.name ||
          (isImage
            ? `${fallbackNamePrefix}-image.png`
            : `${fallbackNamePrefix}-file.txt`);
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          const attachment: MediaAttachment = {
            id: randomId(),
            name: fileName,
            mimeType: docMimeType || file.type || "text/plain",
            dataUrl,
            kind: isImage ? "image" : "document",
          };
          addMediaToDraft(targetDraftKey, attachment);
        };
        reader.readAsDataURL(file);
      }

      return acceptedFiles.length;
    },
    [vscodeApi],
  );

  const mediaPickerInputRefs = useRef<
    Partial<Record<MediaPickerSource, HTMLInputElement | null>>
  >({});
  const handleMediaPickerChange = useCallback(
    (e: Event) => {
      const input = e.target as HTMLInputElement;

      const files = Array.from(input.files ?? []);
      // Reset so picking the same file again still fires `change`.
      input.value = "";
      if (files.length === 0) return;
      const accepted = addMediaFiles(files, "picked");
      const rejected = files.length - accepted;
      if (rejected > 0) {
        vscodeApi.postMessage({
          command: "agentToast",
          message:
            rejected === 1
              ? "That file type can't be attached. Use an image (PNG, JPEG, GIF, WebP), PDF, or text file."
              : `${rejected} files couldn't be attached. Use images (PNG, JPEG, GIF, WebP), PDFs, or text files.`,
          level: "warning",
        });
      }
    },
    [addMediaFiles, vscodeApi],
  );

  const handlePaste = useCallback(
    (e: ClipboardEvent) => {
      if (!allowMediaPaste) {
        return;
      }
      if (!e.clipboardData) return;

      const items = Array.from(e.clipboardData.items);
      const clipboardFiles = Array.from(e.clipboardData.files);
      const mediaItems: Array<{
        file: File;
        itemType: string;
        isImage: boolean;
        docMimeType: string | null;
      }> = [];
      // Dedup by file metadata, not object identity: the same clipboard entry
      // surfaces in both `items` (via getAsFile()) and `files`, but each access
      // returns a distinct File instance, so an identity Set wouldn't catch it.
      const seenFiles = new Set<string>();

      const addClipboardFile = (file: File, itemType = file.type) => {
        const key = [file.name, file.size, file.type, file.lastModified].join(
          ATTACHMENT_KEY_SEPARATOR,
        );
        if (seenFiles.has(key)) return;
        const mimeType = itemType || file.type;
        const isImage = ACCEPTED_IMAGE_TYPES.has(mimeType);
        const docMimeType = isImage ? null : getDocumentMimeType(file);
        if (!isImage && !docMimeType) return;
        seenFiles.add(key);
        mediaItems.push({ file, itemType: mimeType, isImage, docMimeType });
      };

      // `items` and `files` expose the SAME clipboard entries. Read from a
      // single source — otherwise each entry gets added twice (and the two File
      // instances carry different lastModified/name, so metadata dedup misses
      // them). Prefer `items`, which also gives us the precise MIME via
      // item.type; only fall back to `files` when no file-kind items exist.
      const fileItems = items.filter((item) => item.kind === "file");
      if (fileItems.length > 0) {
        for (const item of fileItems) {
          const file = item.getAsFile();
          if (!file) continue;
          addClipboardFile(file, item.type || file.type);
        }
      } else {
        for (const file of clipboardFiles) {
          addClipboardFile(file);
        }
      }

      if (mediaItems.length === 0) {
        if (!allowAttachments || !allowUriAttachments) return;
        const uriList = e.clipboardData.getData("text/uri-list");
        const copiedPaths = uriList
          .split("\n")
          .map((entry) => entry.trim())
          .filter(
            (entry) =>
              entry &&
              !entry.startsWith("#") &&
              (entry.startsWith("file://") || entry.startsWith("vscode-")),
          )
          .map((entry) => {
            try {
              return decodeURIComponent(new URL(entry).pathname);
            } catch {
              return entry;
            }
          });
        if (copiedPaths.length === 0) return; // Let text paste through
        e.preventDefault();
        vscodeApi.postMessage({
          command: "agentResolveDroppedFiles",
          paths: copiedPaths,
        });
        return;
      }

      e.preventDefault();

      for (const { file, itemType, isImage, docMimeType } of mediaItems) {
        const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_DOC_BYTES;

        if (file.size > maxBytes) {
          const limitMB = Math.round(maxBytes / (1024 * 1024));
          const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
          // Post an error to the extension for display
          vscodeApi.postMessage({
            command: "agentToast",
            message: `File too large (${sizeMB}MB). Max ${limitMB}MB for ${isImage ? "images" : "files"}.`,
            level: "error",
          });
          continue;
        }

        const fileName =
          file.name || (isImage ? "pasted-image.png" : "pasted-file.txt");
        const targetDraftKey = activeDraftKeyRef.current;
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = reader.result as string;
          // Use the synchronously-captured itemType. If it's somehow still
          // empty, infer from the data URL prefix or fall back to file extension.
          let mimeType = itemType;
          if (!mimeType) {
            const dataUrlMatch = dataUrl.match(/^data:([^;,]+)/);
            if (dataUrlMatch) {
              mimeType = dataUrlMatch[1];
            }
          }
          if (!mimeType) {
            const ext = fileName.split(".").pop()?.toLowerCase();
            const extMap: Record<string, string> = {
              png: "image/png",
              jpg: "image/jpeg",
              jpeg: "image/jpeg",
              gif: "image/gif",
              webp: "image/webp",
            };
            mimeType =
              (ext && (extMap[ext] || DOCUMENT_EXTENSION_MIME_TYPES[ext])) ||
              docMimeType ||
              (isImage ? "image/png" : "text/plain");
          }
          const attachment: MediaAttachment = {
            id: randomId(),
            name: fileName,
            mimeType,
            dataUrl,
            kind: isImage ? "image" : "document",
          };
          addMediaToDraft(targetDraftKey, attachment);
        };
        reader.readAsDataURL(file);
      }
    },
    [allowAttachments, allowMediaPaste, allowUriAttachments, vscodeApi],
  );

  const handleInput = useCallback(
    (e: Event) => {
      const target = e.target as HTMLTextAreaElement;
      const value = target.value;
      const cursor = target.selectionStart ?? value.length;
      setMcpCursor(cursor);
      setText(value);

      // Auto-resize textarea
      autosizeTextarea(target);

      // Auto-convert :shortcode: when trailing colon is typed.
      const matchedShortcode = findTrailingEmojiShortcode(value, cursor);
      if (matchedShortcode) {
        const emoji = resolveEmojiShortcode(matchedShortcode.shortcode);
        if (emoji) {
          const before = value.slice(0, matchedShortcode.start);
          const after = value.slice(matchedShortcode.end);
          const nextValue = `${before}${emoji}${after}`;
          const nextCursor = (before + emoji).length;
          setText(nextValue);
          closeEmoji();
          requestAnimationFrame(() => {
            if (textareaRef.current) {
              textareaRef.current.selectionStart = nextCursor;
              textareaRef.current.selectionEnd = nextCursor;
              autosizeTextarea(textareaRef.current);
            }
          });
          return;
        }
      }

      updatePickerFromInput(value, cursor);

      if (!contextMode) {
        updateSlashFromInput(value, cursor);
      }

      updateEmojiFromInput(value, cursor);

      if (!pickerOpen && !slashOpen && !emojiOpen) {
        // Check if user just typed @
        const charBefore = cursor >= 2 ? value[cursor - 2] : undefined;
        if (
          allowFileMentions &&
          allowAttachments &&
          value[cursor - 1] === "@" &&
          (charBefore === undefined ||
            charBefore === " " ||
            charBefore === "\n")
        ) {
          openPickerAt(cursor - 1);
        }
        // Check if user just typed / at start or after whitespace
        if (
          !contextMode &&
          value[cursor - 1] === "/" &&
          shouldOpenSlashPopup(value, cursor - 1)
        ) {
          openSlashAt(cursor - 1);
          // Reload slash commands from disk on every open
          vscodeApi.postMessage({ command: "agentRefreshSlashCommands" });
        }
      }

      if (!matchedShortcode && !pickerOpen && !slashOpen && !emojiOpen) {
        if (
          value[cursor - 1] === ":" &&
          shouldOpenEmojiPopup(value, cursor - 1)
        ) {
          trackEmojiAt(cursor - 1);
        }
      }
    },
    [
      pickerOpen,
      updatePickerFromInput,
      openPickerAt,
      slashOpen,
      updateSlashFromInput,
      openSlashAt,
      emojiOpen,
      closeEmoji,
      updateEmojiFromInput,
      trackEmojiAt,
      vscodeApi,
      allowFileMentions,
      contextMode,
    ],
  );

  // Handle injections from extension (code actions, context menus)
  useEffect(() => {
    if (!injection) return;
    switch (injection.type) {
      case "prompt": {
        const promptText = injection.prompt ?? "";
        const promptAttachments = allowAttachments
          ? (injection.attachments ?? [])
          : [];
        if (injection.autoSubmit && promptText.trim()) {
          onSend(promptText, promptAttachments);
        } else {
          setText(promptText);
          if (allowAttachments && promptAttachments.length) {
            setAttachments((prev) => {
              const next = [...prev];
              for (const p of promptAttachments) {
                if (!next.includes(p)) next.push(p);
              }
              return next;
            });
          }
          requestAnimationFrame(() => {
            focusAndAutosizeTextarea(textareaRef.current);
          });
        }
        break;
      }
      case "attachment":
        if (allowAttachments && injection.path) {
          const path = injection.path;
          setAttachments((prev) =>
            prev.includes(path) ? prev : [...prev, path],
          );
        }
        requestAnimationFrame(() => textareaRef.current?.focus());
        break;
      case "context":
        setText((prev) =>
          prev
            ? prev + "\n\n" + (injection.context ?? "")
            : (injection.context ?? ""),
        );
        requestAnimationFrame(() => {
          focusAndAutosizeTextarea(textareaRef.current);
        });
        break;
    }
    onInjectionConsumed();
  }, [injection, allowAttachments, onInjectionConsumed, onSend]);

  // Drag & drop file handling
  const [dragOver, setDragOver] = useState(false);
  // Surfaces without workspace file attachments (Browser Ask Agent) still
  // accept dropped images and documents as media.
  const acceptsDrop = allowAttachments || allowMediaPaste;

  const handleDragOver = useCallback(
    (e: DragEvent) => {
      if (!acceptsDrop) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }
    },
    [acceptsDrop],
  );

  const handleDragLeave = useCallback(
    (e: DragEvent) => {
      if (!acceptsDrop) return;
      e.preventDefault();
      setDragOver(false);
    },
    [acceptsDrop],
  );

  const handleDrop = useCallback(
    (e: DragEvent) => {
      if (!acceptsDrop) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);

      if (!e.dataTransfer) return;

      if (!allowAttachments) {
        // Media-only: dropped File objects become media; paths and URIs have
        // nowhere to resolve to, so ignore them.
        const droppedFiles = Array.from(e.dataTransfer.files ?? []);
        if (addMediaFiles(droppedFiles, "dropped") > 0) {
          textareaRef.current?.focus();
        }
        return;
      }

      // Try text/uri-list first (standard), then VS Code's custom types, then plain text
      let uriList = e.dataTransfer.getData("text/uri-list");
      if (!uriList) {
        // VS Code webviews may provide resources as plain text URIs
        const text =
          e.dataTransfer.getData("text/plain") ||
          e.dataTransfer.getData("text");
        if (
          text &&
          (text.startsWith("file://") || text.startsWith("vscode-"))
        ) {
          uriList = text;
        }
      }

      // Also handle dropped File objects (e.g. from OS file manager)
      if (!uriList && e.dataTransfer.files.length > 0) {
        const droppedFiles = Array.from(e.dataTransfer.files);

        if (allowMediaPaste) {
          if (addMediaFiles(droppedFiles, "dropped") > 0) {
            textareaRef.current?.focus();
            return;
          }
        }

        // Fallback to extension-side dropped path resolver.
        const names = droppedFiles.map((f) => f.name);
        vscodeApi.postMessage({
          command: "agentResolveDroppedFiles",
          paths: names,
        });
        return;
      }

      if (!uriList) return;

      // Parse URIs — each line is a URI, extract file paths
      const paths = uriList
        .split("\n")
        .map((u) => u.trim())
        .filter((u) => u && !u.startsWith("#"))
        .map((u) => {
          try {
            const url = new URL(u);
            return decodeURIComponent(url.pathname);
          } catch {
            // Might be a plain path
            return u;
          }
        })
        .filter((p): p is string => !!p);

      if (paths.length === 0) return;

      // Send paths to extension to resolve to workspace-relative paths
      vscodeApi.postMessage({
        command: "agentResolveDroppedFiles",
        paths,
      });
    },
    [acceptsDrop, addMediaFiles, allowAttachments, allowMediaPaste, vscodeApi],
  );

  // Listen for resolved dropped file paths
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (!allowAttachments) return;
      const msg = event.data;
      if (msg.type === "agentOpenFilePicker") {
        if (!allowFileMentions || !allowAttachments) {
          return;
        }
        openStandalonePicker();
        return;
      }

      if (
        msg.type === "agentDroppedFilesResolved" &&
        Array.isArray(msg.files)
      ) {
        setAttachments((prev) => {
          const next = [...prev];
          for (const p of msg.files as string[]) {
            if (!next.includes(p)) next.push(p);
          }
          return next;
        });
        textareaRef.current?.focus();
        return;
      }

      if (
        msg.type === "agentAttachmentPreviewsResolved" &&
        Array.isArray(msg.images)
      ) {
        setAttachmentPreviews((prev) => {
          const next = { ...prev };
          for (const image of msg.images as Array<{
            path?: unknown;
            mimeType?: unknown;
            base64?: unknown;
          }>) {
            if (
              typeof image.path === "string" &&
              typeof image.mimeType === "string" &&
              typeof image.base64 === "string"
            ) {
              next[image.path] =
                `data:${image.mimeType};base64,${image.base64}`;
            }
          }
          return next;
        });
      }
    };
    window.addEventListener("message", handler);
    return () => window.removeEventListener("message", handler);
  }, [allowAttachments, allowFileMentions, openStandalonePicker]);

  useEffect(() => {
    const unresolved = attachments.filter(
      (path) => !requestedAttachmentPreviewsRef.current.has(path),
    );
    if (unresolved.length === 0) return;
    for (const path of unresolved) {
      requestedAttachmentPreviewsRef.current.add(path);
    }
    vscodeApi.postMessage({
      command: "agentResolveAttachmentPreviews",
      paths: unresolved,
    });
  }, [attachments, vscodeApi]);

  const getPickerAnchor = useCallback(() => {
    const wrapper = inputWrapperRef.current;
    if (!wrapper) return { left: 0, bottom: 0 };
    return { left: 8, bottom: wrapper.offsetHeight + 4 };
  }, []);

  const questionNavigation = contextMode?.actions &&
    (!contextMode.actions.hidePrimaryAction ||
      contextMode.actions.canGoBack) && (
      <div class="question-nav question-composer-nav">
        {contextMode.actions.canGoBack && (
          <button
            class="question-nav-btn"
            type="button"
            onClick={() => submitQuestionAction("back")}
          >
            Back
          </button>
        )}
        {!contextMode.actions.hidePrimaryAction && (
          <button
            class={
              contextMode.actions.primaryLabel === "Submit"
                ? "question-submit"
                : "question-nav-btn question-nav-next"
            }
            type="button"
            disabled={contextMode.actions.primaryDisabled && !hasSubmitContent}
            onClick={() => submitQuestionAction("primary")}
            title="Continue (Cmd/Ctrl+Enter)"
          >
            {contextMode.actions.primaryLabel}
          </button>
        )}
      </div>
    );

  return (
    <div
      class={`input-area${contextMode?.actions ? " question-context-composer" : ""}${questionSetAside ? " question-set-aside" : ""}`}
    >
      {requestedContextMode?.content}
      {questionSetAside && (
        <div class="question-set-aside-banner" role="status">
          <i class="codicon codicon-question" aria-hidden="true" />
          <span>The agent is still waiting for your answer</span>
          <button
            type="button"
            class="question-nav-btn"
            onClick={() => setChatInputContextKey(null)}
          >
            Back to question
          </button>
        </div>
      )}
      {questionNavigation}
      {contextMode?.actions && (
        <div
          id="question-context-composer-help"
          class="question-context-composer-header"
        >
          <div>
            <strong>Additional context or answer</strong>
            <span>
              Add supporting details, a screenshot, or answer in your own words
            </span>
          </div>
          <button
            type="button"
            class="question-chat-input-btn"
            title="Use the normal chat input (for example /mcp) while this question stays open"
            onClick={() => {
              setChatInputContextKey(contextMode.key);
              requestAnimationFrame(() => {
                focusAndAutosizeTextarea(textareaRef.current);
              });
            }}
          >
            <i class="codicon codicon-comment" aria-hidden="true" />
            Chat input
          </button>
        </div>
      )}
      <>
        <>
          <div class="input-toolbar">
            {contextMode && !contextMode.actions && (
              <div class="composer-context-mode" role="status">
                <i
                  class="codicon codicon-comment-discussion"
                  aria-hidden="true"
                />
                <span>{contextMode.title}</span>
              </div>
            )}
            {!contextMode && modes.length > 0 && onSwitchMode && (
              <ModeSelector
                currentMode={currentMode}
                modes={modes}
                onSelect={onSwitchMode}
              />
            )}
            {!contextMode && availableModels.length > 0 && onSelectModel && (
              <ModelSelector
                currentModel={currentModel}
                currentCondenseThreshold={currentCondenseThreshold}
                models={availableModels}
                onSelect={onSelectModel}
                onSetCondenseThreshold={onSetCondenseThreshold}
                onResetCondenseThreshold={onResetCondenseThreshold}
                onSignIn={onSignIn}
              />
            )}
            {!contextMode && allowThinkingToggle && (
              <ReasoningEffortSelector
                current={reasoningEffort}
                currentModel={currentModel}
                models={availableModels}
                onSelect={onSetReasoningEffort}
              />
            )}
            {!contextMode && onSetServiceTier && (
              <SpeedTierPicker
                current={serviceTier}
                currentModel={currentModel}
                models={availableModels}
                onSelect={onSetServiceTier}
              />
            )}
            {!contextMode && onSetAgentWriteApproval && (
              <WriteApprovalSelector
                current={agentWriteApproval}
                onSelect={onSetAgentWriteApproval}
              />
            )}
            {!contextMode && onSetSessionApprovalMode && (
              <ToolbarControlButton
                active={sessionApprovalMode === "ask"}
                aria-pressed={sessionApprovalMode === "ask"}
                className="session-approval-toggle"
                onClick={() =>
                  onSetSessionApprovalMode(
                    sessionApprovalMode === "ask" ? "autonomous" : "ask",
                  )
                }
                title={
                  sessionApprovalMode === "ask"
                    ? "Ask first is on: every file edit and command in this chat waits for your approval. Click to let it work on its own."
                    : "This chat works on its own: edits and commands in the project run without asking (protected files, background commands and background agents still ask). Click to approve every change yourself."
                }
                type="button"
              >
                <i
                  class={`codicon codicon-${sessionApprovalMode === "ask" ? "shield" : "zap"}`}
                />
                <StableToggleLabel
                  current={
                    sessionApprovalMode === "ask" ? "Ask first" : "Auto-run"
                  }
                  labels={SESSION_APPROVAL_LABELS}
                />
              </ToolbarControlButton>
            )}
            {!contextMode && onSetCommandApprovalPolicy && (
              <ToolbarControlButton
                active={commandApprovalPolicy === "approve-for-me"}
                aria-pressed={commandApprovalPolicy === "approve-for-me"}
                className="approve-for-me-toggle"
                onClick={() =>
                  onSetCommandApprovalPolicy(
                    commandApprovalPolicy === "approve-for-me"
                      ? configuredCommandApprovalPolicy
                      : "approve-for-me",
                  )
                }
                title={
                  approveForMeTitles
                    ? commandApprovalPolicy === "approve-for-me"
                      ? approveForMeTitles.on
                      : approveForMeTitles.off
                    : commandApprovalPolicy === "approve-for-me"
                      ? "Approve for Me is on. Eligible workspace and temporary-file commands go to a separate reviewer. High-confidence, bounded commands may run automatically; guardrail-triggered commands ask you directly with a short reason, while reviewer uncertainty shows the review reason. Uses model quota."
                      : "Let a separate reviewer approve eligible workspace and temporary-file commands. Guardrail-triggered commands ask you directly; reviewer uncertainty includes the review reason. Uses model quota and applies only to this session."
                }
                type="button"
              >
                <i class="codicon codicon-shield" />
                <span>Approve for Me</span>
              </ToolbarControlButton>
            )}
            {!contextMode && onToggleAutoContinue && (
              <ToolbarControlButton
                active={autoContinueEnabled}
                aria-pressed={autoContinueEnabled}
                className="auto-continue-toggle"
                onClick={() => onToggleAutoContinue(!autoContinueEnabled)}
                title={
                  autoContinueStatus ||
                  (autoContinueEnabled
                    ? "Auto Continue is on. Completed turns will automatically continue until the agent marks the task definitely complete."
                    : "Automatically send Continue after completed turns until the agent marks the task definitely complete.")
                }
                type="button"
              >
                <i class="codicon codicon-debug-continue" />
                <span>Auto Continue</span>
              </ToolbarControlButton>
            )}
            {allowAttachments && (
              <button
                class="icon-button"
                onClick={() =>
                  vscodeApi.postMessage({ command: "agentAttachFile" })
                }
                title="Attach file"
                type="button"
                disabled={(!contextMode && streaming) || disabled}
              >
                <i class="codicon codicon-attach" />
              </button>
            )}
            {allowMediaPaste &&
              mediaPickerSources?.map((source) => {
                const config = MEDIA_PICKER_BUTTONS[source];
                return (
                  <span key={source} class="media-picker-control">
                    <button
                      class={`icon-button media-picker-button media-picker-${source}`}
                      onClick={() =>
                        mediaPickerInputRefs.current[source]?.click()
                      }
                      title={config.title}
                      aria-label={config.title}
                      type="button"
                      disabled={disabled}
                    >
                      <i class={`codicon ${config.icon}`} />
                    </button>
                    <input
                      ref={(element) => {
                        mediaPickerInputRefs.current[source] = element;
                      }}
                      type="file"
                      accept={config.accept}
                      capture={config.capture}
                      multiple={source !== "camera"}
                      hidden
                      tabIndex={-1}
                      aria-hidden="true"
                      data-media-picker={source}
                      onChange={handleMediaPickerChange}
                    />
                  </span>
                );
              })}
            {onPolishPrompt && (
              <button
                class="icon-button polish-button"
                onClick={() => void handlePolish()}
                title="Polish prompt — fix spelling and grammar and improve wording (uses model quota)"
                type="button"
                disabled={disabled || polishing || !text.trim()}
                aria-busy={polishing}
              >
                <i
                  class={`codicon ${polishing ? "codicon-loading codicon-modifier-spin" : "codicon-sparkle"}`}
                />
              </button>
            )}
            {onPolishPrompt && canUndoPolish && (
              <button
                class="icon-button polish-undo-button"
                onClick={handleUndoPolish}
                title="Revert polish — restore what you had typed"
                type="button"
              >
                <i class="codicon codicon-discard" />
              </button>
            )}
            <div class="input-toolbar-spacer" />
            {contextMode && !contextMode.actions && (
              <button
                class="composer-context-cancel"
                onClick={contextMode.onCancel}
                title="Cancel other context"
                type="button"
              >
                Cancel
              </button>
            )}
            {!contextMode && allowExportTranscript && hasMessages && (
              <button
                class="icon-button"
                onClick={onExportTranscript}
                title="Export Transcript"
                type="button"
              >
                <i class="codicon codicon-export" />
              </button>
            )}
          </div>
          {((allowAttachments && attachments.length > 0) ||
            (allowMediaPaste && mediaAttachments.length > 0)) && (
            <div class="attachment-chips">
              {allowAttachments &&
                attachments.map((path) => (
                  <AttachmentChip
                    key={path}
                    path={path}
                    previewSrc={attachmentPreviews[path]}
                    onRemove={handleRemoveAttachment}
                  />
                ))}
              {allowMediaPaste &&
                mediaAttachments
                  .filter((m) => m.kind === "image")
                  .map((img) => (
                    <ImageAttachmentChip
                      key={img.id}
                      id={img.id}
                      name={img.name}
                      dataUrl={img.dataUrl}
                      onRemove={handleRemoveMedia}
                    />
                  ))}
              {allowMediaPaste &&
                mediaAttachments
                  .filter((m) => m.kind === "document")
                  .map((doc) => (
                    <DocumentAttachmentChip
                      key={doc.id}
                      id={doc.id}
                      name={doc.name}
                      onRemove={handleRemoveMedia}
                    />
                  ))}
            </div>
          )}
          {allowFileMentions && allowAttachments && pickerOpen && (
            <FilePicker
              query={pickerQuery}
              anchor={getPickerAnchor()}
              onSelect={handleFileSelect}
              onClose={closePicker}
              vscodeApi={vscodeApi}
            />
          )}

          {shouldShowEmojiPopup && (
            <EmojiPopup
              suggestions={emojiSuggestions}
              selectedIndex={emojiSelectedIdx}
              query={emojiQuery}
              anchor={getPickerAnchor()}
              onSelect={handleEmojiSelect}
              onHover={setEmojiSelectedIdx}
            />
          )}
          {disabled && disabledReason && (
            <div class="composer-disabled-notice" role="status">
              <i class="codicon codicon-warning" />
              <span>{disabledReason}</span>
            </div>
          )}
          {!disabled && sendBlockedReason && (
            <div class="composer-disabled-notice" role="status">
              <i class="codicon codicon-key" />
              <span>{sendBlockedReason}</span>
            </div>
          )}
          {polishError && (
            <div class="composer-disabled-notice" role="status">
              <i class="codicon codicon-warning" />
              <span>Polish failed: {polishError}</span>
            </div>
          )}
          {voiceError && (
            <div class="composer-disabled-notice" role="status">
              <i class="codicon codicon-warning" />
              <span>Voice input failed: {voiceError}</span>
            </div>
          )}
          <ComposerBox
            ref={inputWrapperRef}
            className={`input-wrapper ${dragOver ? "drag-over" : ""} ${pickerOpen ? "picker-active" : ""} ${shouldShowSlashPopup || mcpSuggestionsVisible ? "slash-popup-open" : ""} ${matchedExecutableSlashCommand ? "slash-match-active" : ""}`}
            mainAlign="center"
            accessory={
              <>
                {shouldShowSlashPopup && (
                  <SlashCommandPopup
                    ref={slashPopupRef}
                    commands={filteredSlashCommands}
                    selectedIndex={slashSelectedIdx}
                    query={slashQuery}
                    anchor={{ left: 0, bottom: 0 }}
                    attachedToInput
                    onSelect={handleSlashSelect}
                    onHover={setSlashSelectedIdx}
                    onClose={closeSlash}
                    isSubView={slashView !== "main"}
                    subViewTitle={
                      slashView === "mode"
                        ? "Switch Mode"
                        : slashView === "model"
                          ? "Switch Model"
                          : slashView === "mcp-config"
                            ? "Open MCP Config"
                            : undefined
                    }
                    onBack={backSlashView}
                  />
                )}
                {mcpPrompt && (
                  <McpPromptArgumentPicker
                    argument={mcpPrompt.arguments[mcpArgumentIndex]}
                    argumentIndex={mcpArgumentIndex}
                    argumentCount={mcpPrompt.arguments.length}
                    values={mcpSuggestionsVisible ? mcpSuggestions : []}
                    selectedIndex={mcpSelectedIndex}
                    onSelect={selectMcpCompletion}
                    onHover={setMcpSelectedIndex}
                    pending={mcp.pending}
                    error={mcpError}
                  />
                )}
                {matchedExecutableSlashCommand && (
                  <div class="slash-match-pill-row">
                    <div
                      class="slash-match-pill"
                      title={matchedExecutableSlashCommand.command.description}
                    >
                      <i
                        class={`codicon codicon-${matchedExecutableSlashCommand.command.icon ?? (matchedExecutableSlashCommand.command.builtin ? "symbol-event" : matchedExecutableSlashCommand.command.source === "skill" ? "sparkle" : "file")}`}
                      />
                      <span class="slash-match-pill-name">
                        /
                        {matchedExecutableSlashCommand.command.displayName ??
                          matchedExecutableSlashCommand.command.name}
                      </span>
                      <span class="slash-match-pill-desc">
                        {matchedExecutableSlashCommand.command.description}
                      </span>
                    </div>
                    <button
                      class="slash-match-escape"
                      type="button"
                      title="Wrap in backticks to send this slash command as raw text"
                      onClick={() => {
                        const escaped = wrapSlashCommandInBackticks(text);
                        setText(escaped);
                        closeSlash();
                        requestAnimationFrame(() => {
                          if (textareaRef.current) {
                            textareaRef.current.focus();
                            textareaRef.current.selectionStart = escaped.length;
                            textareaRef.current.selectionEnd = escaped.length;
                          }
                        });
                      }}
                    >
                      <code>`raw`</code>
                    </button>
                  </div>
                )}
              </>
            }
          >
            <textarea
              ref={textareaRef}
              class="chat-input"
              aria-describedby={
                contextMode?.actions
                  ? "question-context-composer-help"
                  : undefined
              }
              // Preact 11 limits <textarea> to role="textbox"; the slash
              // picker intentionally uses the ARIA combobox pattern.
              role={
                (shouldShowSlashPopup || mcpSuggestionsVisible
                  ? "combobox"
                  : undefined) as unknown as "textbox" | undefined
              }
              aria-autocomplete={
                shouldShowSlashPopup || mcpSuggestionsVisible
                  ? "list"
                  : undefined
              }
              aria-expanded={shouldShowSlashPopup || mcpSuggestionsVisible}
              aria-controls={
                shouldShowSlashPopup
                  ? "slash-command-picker"
                  : mcpSuggestionsVisible
                    ? "mcp-argument-picker"
                    : undefined
              }
              aria-activedescendant={
                shouldShowSlashPopup && filteredSlashCommands.length > 0
                  ? `slash-command-picker-option-${slashSelectedIdx}`
                  : mcpSuggestionsVisible
                    ? `mcp-argument-option-${mcpSelectedIndex}`
                    : undefined
              }
              placeholder={
                disabled
                  ? (disabledReason ?? "Local execution unavailable")
                  : contextMode
                    ? contextMode.placeholder
                    : (placeholder ??
                      (allowFileMentions && allowAttachments
                        ? "Message... (/ for commands, @ to attach files, : for emoji)"
                        : "Message... (/ for commands, : for emoji)"))
              }
              disabled={disabled}
              onInput={handleInput}
              onSelect={(event) =>
                setMcpCursor(event.currentTarget.selectionStart)
              }
              onKeyDown={handleKeyDown}
              onClick={syncMcpCursor}
              onFocus={syncMcpCursor}
              onKeyUp={(event) => {
                syncMcpCursor();
                handleVoiceShortcutKeyUp(event);
              }}
              onPaste={handlePaste}
              rows={1}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
            />
            <div class="composer-action-buttons">
              {voiceInput && voiceStatus === "recording" && (
                <span class="voice-input-timer" aria-live="off">
                  {formatVoiceElapsed(voiceElapsedMs)}
                </span>
              )}
              {voiceInput && (
                <button
                  class={`send-button voice-input-button voice-input-${voiceStatus}`}
                  style={{ "--voice-level": String(voiceLevel) }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    // Keep focus (and the caret) in the draft.
                    event.preventDefault();
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    pressVoiceStart();
                  }}
                  onPointerUp={pressVoiceEnd}
                  onPointerCancel={pressVoiceEnd}
                  onClick={(event) => {
                    // Pointer presses are handled above; this is Enter/Space.
                    if (event.detail === 0) void toggleVoice();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      cancelVoice();
                    } else if (isVoiceShortcut(event)) {
                      event.preventDefault();
                      if (!event.repeat) pressVoiceStart();
                    }
                  }}
                  onKeyUp={handleVoiceShortcutKeyUp}
                  disabled={
                    Boolean(voiceInput.disabledReason) ||
                    (disabled && voiceStatus === "idle") ||
                    voiceStatus === "transcribing"
                  }
                  aria-pressed={voiceStatus === "recording"}
                  aria-busy={
                    voiceStatus === "starting" || voiceStatus === "transcribing"
                  }
                  title={
                    voiceInput.disabledReason ??
                    (voiceStatus === "recording"
                      ? "Click to stop, or pause to finish automatically (Esc cancels)"
                      : voiceStatus === "transcribing"
                        ? "Transcribing…"
                        : voiceStatus === "starting"
                          ? "Starting microphone…"
                          : "Dictate with voice: click, or hold to talk (Alt+M). Uses your ChatGPT/Codex subscription")
                  }
                  type="button"
                >
                  <i
                    class={`codicon ${
                      voiceStatus === "transcribing" ||
                      voiceStatus === "starting"
                        ? "codicon-loading codicon-modifier-spin"
                        : voiceStatus === "recording"
                          ? "codicon-primitive-square"
                          : "codicon-mic"
                    }`}
                  />
                </button>
              )}
              {(!contextMode || contextMode.actions) && streaming && (
                <button
                  class="send-button stop-button"
                  onClick={onStop}
                  title="Stop generation"
                  type="button"
                >
                  <i class="codicon codicon-debug-stop" />
                </button>
              )}
              {!contextMode &&
                streaming &&
                onInterject &&
                !matchedExecutableSlashCommand?.command.builtin &&
                hasSubmitContent && (
                  <button
                    class="send-button interject-button"
                    onClick={() => {
                      onComposerEvent?.("submit.click", {
                        disabled:
                          disabled || providerSendBlocked || !hasSubmitContent,
                        asInterjection: true,
                      });
                      handleSubmit(true);
                    }}
                    disabled={
                      disabled || providerSendBlocked || !hasSubmitContent
                    }
                    title={
                      providerSendBlocked
                        ? sendBlockedReason
                        : "Interject at next break"
                    }
                    type="button"
                  >
                    <i class="codicon codicon-reply" />
                  </button>
                )}
              {(!contextMode ||
                !contextMode.actions ||
                contextMode.actions.hidePrimaryAction) &&
                (contextMode || !streaming || hasSubmitContent) && (
                  <button
                    class="send-button"
                    onClick={() => {
                      onComposerEvent?.("submit.click", {
                        disabled:
                          disabled || providerSendBlocked || !hasSubmitContent,
                      });
                      handleSubmit();
                    }}
                    disabled={
                      disabled || providerSendBlocked || !hasSubmitContent
                    }
                    title={
                      disabled
                        ? (disabledReason ?? "Local execution unavailable")
                        : providerSendBlocked
                          ? sendBlockedReason
                          : contextMode
                            ? contextMode.actions?.hidePrimaryAction
                              ? "Add context (Cmd/Ctrl+Enter)"
                              : submitOnEnter
                                ? "Add context (Enter)"
                                : "Add context"
                            : submitOnEnter
                              ? "Send message (Enter)"
                              : "Send message"
                    }
                    type="button"
                  >
                    <i
                      class={`codicon ${contextMode ? "codicon-check" : "codicon-send"}`}
                    />
                  </button>
                )}
            </div>
          </ComposerBox>
        </>
      </>
    </div>
  );
}
