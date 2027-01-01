import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import {
  CODEX_SOUND_MAX_SECONDS,
  CODEX_SOUND_TASK_ID_PATTERN,
  CODEX_VOICE_ID_PATTERN,
  CodexSoundError,
  getCodexVoice,
  runCodexSoundTask,
  type CodexSoundOutcome,
  type CodexSoundRequest,
  type CodexTranscriptLine,
  type CodexVoice,
} from "@agentlink/node-host";
import type { OnApprovalRequest } from "@agentlink/protocol/inline-approval";
import {
  errorResult,
  jsonResult,
  type ToolResult,
} from "@agentlink/protocol/tool-result";

import type { ApprovalManager } from "../approvals/ApprovalManager.js";
import {
  getRelativePath,
  resolveAndValidatePath,
  resolveWorkspacePathLexically,
} from "../util/paths.js";
import { resolveCodexSoundLogin } from "./codexSoundAuth.js";
import { isNearlySilent, raiseQuietSpeech, readWav } from "./wavAudio.js";

const DEFAULT_TIMEOUT_SECONDS = 300;
const MAX_TIMEOUT_SECONDS = 900;
const MAX_DESCRIPTION_LENGTH = 4000;
const MAX_STYLE_ITEMS = 5;
const MAX_LANGUAGE_LENGTH = 100;
const MAX_LINE_LENGTH = 8000;

export interface GenerateAudioContext {
  approvalManager: ApprovalManager;
  sessionId: string;
  onApprovalRequest: OnApprovalRequest | undefined;
  signal: AbortSignal | undefined;
  onProgress:
    | ((progress: { progress: number; message: string }) => void)
    | undefined;
}

interface AudioTarget {
  wav: string;
  /** OpenAI's untouched WAV, saved only when quiet speech is turned up. */
  original: string;
  state: string;
  /** Holds the task ID while a submitted clip has not been saved yet. */
  receipt: string;
}

/** A receipt this call may delete, but only while its contents are unchanged. */
interface Receipt {
  path: string;
  text: string;
}

function parseStyleList(value: unknown, field: string): string[] | undefined {
  if (value == null) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > MAX_STYLE_ITEMS ||
    !value.every((item) => typeof item === "string" && item.trim())
  ) {
    throw new Error(
      `${field} must be a list of up to ${MAX_STYLE_ITEMS} non-empty strings`,
    );
  }
  return value.length > 0
    ? value.map((item: string) => item.trim())
    : undefined;
}

function parseTranscript(
  value: unknown,
  clipSeconds: number,
): CodexTranscriptLine[] {
  const lines: unknown[] = Array.isArray(value) ? value : [];
  if (lines.length === 0) {
    throw new Error("transcript must be a list with at least one line");
  }
  return lines.map((item, index) => {
    const label = `transcript line ${index + 1}`;
    const line = (item ?? {}) as Record<string, unknown>;
    const text =
      typeof line.text === "string"
        ? line.text.replace(/\r\n?/g, "\n").trim()
        : "";
    if (!text || text.length > MAX_LINE_LENGTH) {
      throw new Error(
        `${label} needs text of at most ${MAX_LINE_LENGTH} characters`,
      );
    }
    if (line.start == null && line.end == null) {
      if (lines.length > 1) {
        throw new Error(
          `${label} needs start and end, because the transcript has more than one line`,
        );
      }
      // OpenAI's `throughout` also covers the voice's own sample, which is cut
      // from the clip: lines sent that way came back silent.
      return { text, start: 0, end: clipSeconds };
    }
    const start = Number(line.start ?? NaN);
    const end = Number(line.end ?? NaN);
    if (!(start >= 0 && end > start && end <= clipSeconds)) {
      throw new Error(
        `${label} needs both start and end, in seconds, with start before end and end within duration_seconds`,
      );
    }
    return { text, start, end };
  });
}

/** Speech needs a voice and a script; neither is useful alone. */
function parseSpeech(
  params: Record<string, unknown>,
  clipSeconds: number,
):
  | { voiceId: string; transcript: CodexTranscriptLine[]; language?: string }
  | undefined {
  const { voice_id: voiceId, transcript } = params;
  if (voiceId == null) {
    const unused = ["transcript", "language"].filter(
      (field) => params[field] != null,
    );
    if (unused.length > 0) {
      throw new Error(
        `voice_id is required with ${unused.join(" and ")}. Choose one with list_voices.`,
      );
    }
    return undefined;
  }
  if (typeof voiceId !== "string" || !CODEX_VOICE_ID_PATTERN.test(voiceId)) {
    throw new Error("voice_id is not valid. Choose one with list_voices.");
  }
  if (transcript == null) {
    throw new Error("voice_id needs a transcript with the words to speak");
  }
  let language: string | undefined;
  if (params.language != null) {
    language =
      typeof params.language === "string" ? params.language.trim() : "";
    if (!language || language.length > MAX_LANGUAGE_LENGTH) {
      throw new Error("language must be a language name, such as Spanish");
    }
  }
  return {
    voiceId,
    transcript: parseTranscript(transcript, clipSeconds),
    ...(language ? { language } : {}),
  };
}

function parseRequest(params: Record<string, unknown>): CodexSoundRequest {
  const description =
    typeof params.description === "string" ? params.description.trim() : "";
  if (!description || description.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(
      `description is required and must be at most ${MAX_DESCRIPTION_LENGTH} characters`,
    );
  }
  const seconds = Math.round(Number(params.duration_seconds) * 10) / 10;
  if (!(seconds >= 0.1 && seconds <= CODEX_SOUND_MAX_SECONDS)) {
    throw new Error(
      `duration_seconds is required and must be from 0.1 to ${CODEX_SOUND_MAX_SECONDS}`,
    );
  }
  const genres = parseStyleList(params.genres, "genres");
  const instruments = parseStyleList(params.instruments, "instruments");
  const keywords = parseStyleList(params.keywords, "keywords");
  const seed = params.seed == null ? undefined : Number(params.seed);
  if (seed !== undefined && (!Number.isSafeInteger(seed) || seed < 0)) {
    throw new Error("seed must be a non-negative integer");
  }
  const speech = parseSpeech(params, seconds);
  return {
    caption: {
      description,
      ...(genres ? { genres } : {}),
      ...(instruments ? { instruments } : {}),
      ...(keywords ? { keywords } : {}),
      ...(speech?.language ? { language: speech.language } : {}),
    },
    seconds,
    ...(seed !== undefined ? { seed } : {}),
    ...(speech
      ? { voice_id: speech.voiceId, transcript: speech.transcript }
      : {}),
  };
}

function parseTaskId(params: Record<string, unknown>): string | undefined {
  if (params.task_id == null) return undefined;
  if (
    typeof params.task_id !== "string" ||
    !CODEX_SOUND_TASK_ID_PATTERN.test(params.task_id)
  ) {
    throw new Error("task_id is not a valid sound task ID");
  }
  const conflicting = [
    "description",
    "duration_seconds",
    "genres",
    "instruments",
    "keywords",
    "seed",
    "voice_id",
    "transcript",
    "language",
  ].filter((field) => params[field] != null);
  if (conflicting.length > 0) {
    throw new Error(
      `task_id recovers an existing clip and cannot be combined with ${conflicting.join(", ")}`,
    );
  }
  return params.task_id;
}

function parseTimeoutMs(value: unknown): number {
  const seconds = Number(value ?? DEFAULT_TIMEOUT_SECONDS);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return DEFAULT_TIMEOUT_SECONDS * 1000;
  }
  return Math.min(seconds, MAX_TIMEOUT_SECONDS) * 1000;
}

/** True for symlinks too, even dangling ones, so they are never followed. */
async function exists(filePath: string): Promise<boolean> {
  return fs.lstat(filePath).then(
    () => true,
    () => false,
  );
}

async function isTaken(target: AudioTarget): Promise<boolean> {
  return (
    (await exists(target.wav)) ||
    (await exists(target.original)) ||
    (await exists(target.state))
  );
}

async function readReceipt(
  filePath: string,
  taskId: string,
): Promise<Receipt | undefined> {
  try {
    const text = await fs.readFile(filePath, "utf8");
    const receipt = JSON.parse(text) as { task_id?: unknown } | null;
    return receipt?.task_id === taskId ? { path: filePath, text } : undefined;
  } catch {
    return undefined;
  }
}

/** A recovered clip's receipt is the only record of whether it is speech. */
function isSpeechReceipt(receipt: Receipt): boolean {
  return (JSON.parse(receipt.text) as { speech?: unknown }).speech === true;
}

async function removeReceipt(receipt: Receipt): Promise<void> {
  const current = await fs
    .readFile(receipt.path, "utf8")
    .catch(() => undefined);
  if (current !== receipt.text) return;
  // The clip's outcome matters more than a leftover receipt.
  await fs.rm(receipt.path, { force: true }).catch(() => undefined);
}

/** Used when the receipt beside the clip can no longer be written. */
function fallbackReceiptPath(taskId: string): string {
  return path.join(
    os.homedir(),
    ".agentlink",
    "pending-audio",
    `${taskId}.json`,
  );
}

/** Add the task ID to the reserved receipt, or store it in the home folder. */
async function recordTaskId(
  reserved: Receipt,
  taskId: string,
): Promise<Receipt | undefined> {
  const text = `${JSON.stringify(
    { ...JSON.parse(reserved.text), status: "submitted", task_id: taskId },
    null,
    2,
  )}\n`;
  try {
    if ((await fs.readFile(reserved.path, "utf8")) !== reserved.text) {
      throw new Error("The receipt was changed");
    }
    await fs.writeFile(reserved.path, text);
    return { path: reserved.path, text };
  } catch {
    const fallback = fallbackReceiptPath(taskId);
    try {
      await fs.mkdir(path.dirname(fallback), { recursive: true });
      await fs.writeFile(fallback, text, { flag: "wx" });
      return { path: fallback, text };
    } catch {
      return undefined;
    }
  }
}

/**
 * Claim the output name before spending quota. Throws, so nothing is
 * submitted, when the receipt cannot be written.
 */
async function reserveReceipt(
  target: AudioTarget,
  account: string,
  speech: boolean,
): Promise<Receipt> {
  const text = `${JSON.stringify(
    {
      tool: "generate_audio",
      status: "submitting",
      ...(speech ? { speech } : {}),
      output_path: getRelativePath(target.wav),
      chatgpt_account: account,
      submitted_at: new Date().toISOString(),
    },
    null,
    2,
  )}\n`;
  const receipt = { path: target.receipt, text };
  try {
    await fs.mkdir(path.dirname(target.receipt), { recursive: true });
    await fs.writeFile(target.receipt, text, { flag: "wx" });
  } catch (error) {
    throw new Error(
      `Nothing was generated, because ${getRelativePath(target.receipt)} could not be created: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (await isTaken(target)) {
    await removeReceipt(receipt);
    throw new Error(
      `Nothing was generated, because a file now exists at ${getRelativePath(target.wav)} or its .original.wav or .dat path. Call generate_audio again to use a new name.`,
    );
  }
  return receipt;
}

/** Choose names that overwrite nothing, finding a recovered clip's receipts. */
async function resolveTarget(
  outputPath: unknown,
  taskId: string | undefined,
): Promise<{ target: AudioTarget; receipts: Receipt[] }> {
  if (typeof outputPath !== "string" || !outputPath.trim()) {
    throw new Error("output_path is required");
  }
  const requested = outputPath.trim();
  const extension = path.extname(requested).toLowerCase();
  if (extension && extension !== ".wav") {
    throw new Error("output_path must be a .wav file or a directory");
  }
  const lexicalPath = resolveWorkspacePathLexically(
    extension
      ? requested
      : path.join(
          requested,
          `audio-${new Date().toISOString().replace(/[:.]/g, "-")}.wav`,
        ),
  );
  // Check the folder, not the file: the names below are derived from it,
  // and following a symlink at the file name could move them elsewhere.
  const folder = resolveAndValidatePath(path.dirname(lexicalPath));
  if (!folder.inWorkspace) {
    throw new Error(
      "generate_audio output_path must resolve inside the workspace",
    );
  }
  const base = path.join(
    folder.absolutePath,
    path.basename(lexicalPath).slice(0, -".wav".length),
  );
  const receipts: Receipt[] = [];
  if (taskId) {
    const fallback = await readReceipt(fallbackReceiptPath(taskId), taskId);
    if (fallback) receipts.push(fallback);
  }
  for (let collision = 0; ; collision++) {
    const stem = collision === 0 ? base : `${base}-${collision}`;
    const target = {
      wav: `${stem}.wav`,
      original: `${stem}.original.wav`,
      state: `${stem}.dat`,
      receipt: `${stem}.pending.json`,
    };
    const receipt = taskId
      ? await readReceipt(target.receipt, taskId)
      : undefined;
    if (receipt) receipts.push(receipt);
    if (await isTaken(target)) continue;
    if (!receipt && (await exists(target.receipt))) continue;
    return { target, receipts };
  }
}

const APPROVAL_CHOICES = [
  { label: "Generate", value: "accept", isPrimary: true },
  { label: "Generate for Session", value: "accept-session" },
  { label: "Deny", value: "reject", isDanger: true },
];

const RECOVERY_CHOICES = [
  { label: "Save Clip", value: "accept", isPrimary: true },
  { label: "Deny", value: "reject", isDanger: true },
];

function describeSpeech(
  request: CodexSoundRequest,
  voice: CodexVoice | undefined,
): string[] {
  if (!request.transcript) return [];
  return [
    `Voice: ${voice?.description || "(no description)"}`,
    `Voice ID: ${request.voice_id}`,
    ...(request.caption.language
      ? [`Language: ${request.caption.language}`]
      : []),
    "Script:",
    ...request.transcript.map(
      (line) => `${line.start}s to ${line.end}s: ${line.text}`,
    ),
    "",
  ];
}

async function requestApproval(params: {
  context: GenerateAudioContext;
  request: CodexSoundRequest | undefined;
  voice: CodexVoice | undefined;
  taskId: string | undefined;
  target: AudioTarget;
  speech: boolean;
  account: string;
}): Promise<{
  approved: boolean;
  followUp?: string;
  rejectionReason?: string;
}> {
  const { context, request, taskId, target } = params;
  const { approvalManager, sessionId, onApprovalRequest } = context;
  if (approvalManager.isBuiltInToolApproved(sessionId, "generate_audio")) {
    return { approved: true };
  }
  if (!onApprovalRequest) return { approved: false };

  const files = [
    "Outputs:",
    `- ${getRelativePath(target.wav)}`,
    `- ${getRelativePath(target.state)}`,
    ...(params.speech
      ? [
          `- ${getRelativePath(target.original)} (OpenAI's original, only if the speech is quiet and its volume is raised)`,
        ]
      : []),
  ];
  const detail = request
    ? [
        ...describeSpeech(request, params.voice),
        `Sound description:\n${request.caption.description}`,
        `Length: ${request.seconds} seconds`,
        ...(["genres", "instruments", "keywords"] as const).flatMap((field) => {
          const items = request.caption[field];
          return items ? [`${field}: ${items.join(", ")}`] : [];
        }),
        ...(request.seed !== undefined ? [`Seed: ${request.seed}`] : []),
        `ChatGPT account: ${params.account}`,
        ...files,
        "",
        "This uses your ChatGPT plan's sound generation allowance.",
        `OpenAI may save the finished clip and this ${request.transcript ? "description and script" : "description"} in your private Sound history.`,
        "Generate for Session also authorizes later generate_audio calls in this chat, including speech and new workspace audio files.",
      ]
    : [
        `Task: ${taskId}`,
        `ChatGPT account: ${params.account}`,
        ...files,
        "",
        "This fetches a clip that was already submitted. It does not generate a new one.",
      ];
  const choices = request ? APPROVAL_CHOICES : RECOVERY_CHOICES;
  const raw = await onApprovalRequest(
    {
      kind: "write",
      title: request
        ? `Generate ${request.seconds}s of ${request.transcript ? "speech" : "audio"}?`
        : "Save recovered audio clip?",
      detail: detail.join("\n"),
      targetPath: target.wav,
      choices,
      writeChoices: choices,
    },
    sessionId,
  );
  const response = typeof raw === "string" ? { decision: raw } : raw;
  if (request && response.decision === "accept-session") {
    approvalManager.approveBuiltInTool(sessionId, "generate_audio");
  }
  return {
    approved:
      response.decision === "accept" || response.decision === "accept-session",
    ...("followUp" in response && response.followUp
      ? { followUp: response.followUp }
      : {}),
    ...("rejectionReason" in response && response.rejectionReason
      ? { rejectionReason: response.rejectionReason }
      : {}),
  };
}

async function saveClip(
  outcome: Extract<CodexSoundOutcome, { status: "completed" }>,
  target: AudioTarget,
  speech: boolean,
): Promise<Record<string, unknown>> {
  await fs.mkdir(path.dirname(target.wav), { recursive: true });
  const warnings = outcome.warning ? [outcome.warning] : [];
  const { seconds: duration, pcm } = readWav(outcome.wav);
  let raised = speech && pcm ? raiseQuietSpeech(outcome.wav, pcm) : undefined;
  // "wx" refuses to replace a file that appeared while the clip was generated.
  if (raised) {
    try {
      await fs.writeFile(target.original, outcome.wav, { flag: "wx" });
    } catch (error) {
      // Never save only an altered copy.
      raised = undefined;
      warnings.push(
        `The speech is quiet, but its volume was left alone because the original could not be saved separately: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  await fs.writeFile(target.wav, raised?.wav ?? outcome.wav, { flag: "wx" });
  let statePath: string | undefined;
  if (outcome.state) {
    try {
      await fs.writeFile(target.state, outcome.state, { flag: "wx" });
      statePath = getRelativePath(target.state);
    } catch (error) {
      warnings.push(
        `The .dat file could not be saved: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (pcm && isNearlySilent(pcm)) {
    warnings.push(
      "The clip is almost silent, so the user may hear nothing. Tell them, and ask before generating it again.",
    );
  }
  return {
    path: getRelativePath(target.wav),
    ...(statePath ? { state_path: statePath } : {}),
    size_bytes: outcome.wav.byteLength,
    ...(duration !== undefined ? { duration_seconds: duration } : {}),
    ...(raised
      ? {
          volume: {
            raised_db: raised.raisedDb,
            from_lufs: raised.fromLufs,
            to_lufs: raised.toLufs,
            original_path: getRelativePath(target.original),
          },
        }
      : {}),
    ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
  };
}

export async function handleGenerateAudio(
  params: Record<string, unknown>,
  context: GenerateAudioContext,
): Promise<ToolResult> {
  let followUp: string | undefined;
  try {
    const requestedTaskId = parseTaskId(params);
    const request = requestedTaskId ? undefined : parseRequest(params);
    const timeoutMs = parseTimeoutMs(params.timeout_seconds);
    const { target, receipts } = await resolveTarget(
      params.output_path,
      requestedTaskId,
    );

    const speech = request
      ? request.voice_id !== undefined
      : receipts.some(isSpeechReceipt);

    const login = await resolveCodexSoundLogin();
    if (!login) {
      return errorResult(
        "generate_audio needs a ChatGPT/Codex sign-in. OpenAI does not offer sound generation with an API key.",
      );
    }
    const { auth, account, refreshAuth, signInHint } = login;

    // Checked first so a wrong ID spends nothing and the user sees the voice.
    let voice: CodexVoice | undefined;
    if (request?.voice_id) {
      try {
        voice = await getCodexVoice(request.voice_id, {
          auth,
          refreshAuth,
          signal: context.signal,
        });
      } catch (error) {
        if (!(error instanceof CodexSoundError)) throw error;
        return errorResult(
          `Nothing was generated, because the voice could not be checked: ${error.message}`,
          {
            status: "not_generated",
            voice_id: request.voice_id,
            ...signInHint(error.httpStatus),
          },
        );
      }
    }

    const approval = await requestApproval({
      context,
      request,
      voice,
      taskId: requestedTaskId,
      target,
      speech,
      account,
    });
    followUp = approval.followUp;
    const followUpField = followUp ? { follow_up: followUp } : {};
    if (!approval.approved) {
      return jsonResult({
        status: "rejected_by_user",
        output_path: getRelativePath(target.wav),
        ...(approval.rejectionReason
          ? { reason: approval.rejectionReason }
          : {}),
        ...followUpField,
      });
    }

    const reserved = request
      ? await reserveReceipt(target, account, speech)
      : undefined;
    if (reserved) receipts.push(reserved);
    const clearReceipts = () => Promise.all(receipts.map(removeReceipt));
    const recoverable = (taskId: string | undefined) => ({
      ...(taskId ? { task_id: taskId } : {}),
      ...(receipts.length > 0
        ? { receipt_path: getRelativePath(receipts.at(-1)!.path) }
        : {}),
      output_path: getRelativePath(target.wav),
      chatgpt_account: account,
      do_not_resubmit: true,
      ...(taskId
        ? {
            next_step:
              "Call generate_audio with this task_id and output_path to fetch the clip. Do not generate it again.",
          }
        : {}),
    });

    let outcome: CodexSoundOutcome;
    try {
      outcome = await runCodexSoundTask({
        auth,
        refreshAuth,
        task: request ? { request } : { taskId: requestedTaskId! },
        timeoutMs,
        signal: context.signal,
        onAccepted: async (taskId) => {
          // Stopping the turn discards this tool's result, so the task ID has
          // to be on disk before waiting.
          const receipt = reserved && (await recordTaskId(reserved, taskId));
          if (receipt) receipts.push(receipt);
        },
        onWaiting: (taskId, elapsedMs) =>
          context.onProgress?.({
            progress: Math.round(elapsedMs / 1000),
            message: `Generating audio (${taskId})`,
          }),
      });
    } catch (error) {
      if (!(error instanceof CodexSoundError)) throw error;
      let details: Record<string, unknown>;
      if (requestedTaskId) {
        details = { status: "lookup_failed", ...recoverable(requestedTaskId) };
      } else if (error.mayHaveSubmitted) {
        details = {
          status: "outcome_unknown",
          ...recoverable(undefined),
          note: "The request may have reached OpenAI. Do not generate it again without asking the user, who can check their Sound history in ChatGPT.",
        };
      } else {
        await clearReceipts();
        details = { status: "not_generated" };
      }
      return errorResult(error.message, {
        ...details,
        ...signInHint(error.httpStatus),
        ...followUpField,
      });
    }

    const taskField = outcome.taskId ? { task_id: outcome.taskId } : {};

    if (outcome.status === "completed") {
      let saved: Record<string, unknown>;
      try {
        saved = await saveClip(outcome, target, speech);
      } catch (error) {
        return errorResult(
          `The clip was generated but could not be saved: ${error instanceof Error ? error.message : String(error)}`,
          {
            status: "save_failed",
            ...recoverable(outcome.taskId),
            ...followUpField,
          },
        );
      }
      await clearReceipts();
      return jsonResult({
        status: "accepted",
        ...saved,
        ...taskField,
        chatgpt_account: account,
        ...(request ? { requested_seconds: request.seconds } : {}),
        // Absolute, so it also resolves in multi-root workspaces.
        show_in_chat: `Put ![short description](<${target.wav.replace(/\\/g, "/")}>) in your reply to give the user a player.`,
        ...followUpField,
      });
    }

    if (outcome.status === "failed" || outcome.status === "blocked") {
      // Only a clip submitted by this call is known to be finished: a failed
      // lookup of an older one can also mean the wrong account is active.
      if (request) await clearReceipts();
      return errorResult(outcome.message, {
        status: outcome.status,
        ...taskField,
        chatgpt_account: account,
        note: "Ask the user before generating this clip again.",
        ...signInHint(),
        ...followUpField,
      });
    }

    const payload = {
      status: outcome.status,
      message: outcome.message,
      ...recoverable(outcome.taskId),
      ...(outcome.status === "pending" ? {} : signInHint()),
      ...followUpField,
    };
    return outcome.status === "pending"
      ? jsonResult(payload)
      : errorResult(outcome.message, payload);
  } catch (error) {
    return errorResult(
      error instanceof Error ? error.message : String(error),
      followUp ? { follow_up: followUp } : undefined,
    );
  }
}
