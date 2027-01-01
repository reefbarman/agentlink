import { Fragment } from "preact";
import { useCallback, useMemo, useState } from "preact/hooks";

import type { ContentBlock } from "@agentlink/protocol/chat-transcript";
import { ImagePreview, type OpenImageInEditor } from "./ImagePreview";
import { ImageSourceCaption } from "./ImageSourceCaption";
import { InlineDiff } from "./InlineDiff";
import { MarkdownAudio } from "./MarkdownAudio";
import { useMarkdownImageHost } from "./MarkdownImage";
import { generatedAudioSource } from "../../../shared/generatedAudioSource";
import { JsonHighlight } from "../../../shared/ui/JsonHighlight";
import type { McpApprovalPromotionMeta } from "@agentlink/protocol/tool-result";
import type { McpElicitationInteraction } from "@agentlink/protocol/mcp-elicitation";
import { matchFilePaths } from "./filePathLinks";
import { recordFileLinkClick } from "./fileLinkFeedback";
import { useRemoteToolDetail } from "./RemoteToolDetail";

export type ToolCallData = ContentBlock & { type: "tool_call" };

const MCP_APPROVAL_SCOPE_PRESENTATION = {
  session: {
    label: "Session",
    icon: "codicon-history",
    title: "Allow for this chat session",
  },
  project: {
    label: "Project",
    icon: "codicon-folder",
    title: "Allow whenever this project uses the tool",
  },
  global: {
    label: "Global",
    icon: "codicon-globe",
    title: "Allow whenever any project uses the tool",
  },
} as const;

interface ToolCallBlockProps {
  toolCall: ToolCallData;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenImageInEditor?: OpenImageInEditor;
  onRevealToolCallTerminal?: (id: string) => void;
  onContinueToolCallInBackground?: (id: string) => void;
  onCompleteToolCall?: (id: string) => void;
  onCancelToolCall?: (id: string) => void;
  onPromoteMcpToolApproval?: (
    promotion: Pick<
      McpApprovalPromotionMeta,
      "serverName" | "bareToolName" | "mutationTarget"
    > & { scope: "session" | "project" | "global" },
  ) => void;
}

function FilePathLinkedText({
  text,
  onOpenFile,
}: {
  text: string;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  const matches = useMemo(
    () => (onOpenFile ? matchFilePaths(text) : []),
    [onOpenFile, text],
  );
  if (matches.length === 0) return <>{text}</>;

  const parts = [];
  let lastIndex = 0;
  for (const match of matches) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    parts.push(
      <a
        key={`${match.index}:${match.fullMatch}`}
        class="tool-file-link"
        href="#"
        title={`Open ${match.filePath}${match.line !== undefined ? `:${match.line}` : ""}`}
        onClick={(event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.currentTarget instanceof HTMLElement) {
            recordFileLinkClick(event.currentTarget, match.filePath);
          }
          onOpenFile?.(match.filePath, match.line);
        }}
      >
        {match.fullMatch}
      </a>,
    );
    lastIndex = match.index + match.fullMatch.length;
  }
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }

  return <>{parts}</>;
}

/** Format duration as a compact, human-readable string. */
export function fmtDuration(ms: number): string {
  if (ms < 1_000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;

  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours}h`;
}

export function fmtToolTimestamp(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(timestamp);
}

/** Number of viewable images in a completed tool call's result. */
export function countResultImages(toolCall: ToolCallData): number {
  return toolCall.complete
    ? toolCall.resultImages?.length || toolCall.remoteDetail?.imageCount || 0
    : 0;
}

export function formatResultImageLabel(count: number): string {
  return count === 1 ? "1 image result" : `${count} image results`;
}

export function countResultDocuments(toolCall: ToolCallData): number {
  return toolCall.complete
    ? toolCall.resultDocuments?.length ||
        toolCall.remoteDetail?.documentCount ||
        0
    : 0;
}

export function formatResultMediaLabel(
  imageCount: number,
  documentCount: number,
): string {
  if (documentCount === 0) return formatResultImageLabel(imageCount);
  const parts = [
    imageCount > 0
      ? imageCount === 1
        ? "1 image"
        : `${imageCount} images`
      : "",
    documentCount > 0
      ? documentCount === 1
        ? "1 document"
        : `${documentCount} documents`
      : "",
  ].filter(Boolean);
  return `${parts.join(" and ")} attached`;
}

/** Parse partial/full JSON safely. */
function tryParseJson(json: string): Record<string, unknown> | null {
  try {
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/** A summary part — either plain text or a clickable file link. */
type SummaryPart =
  | { type: "text"; text: string }
  | { type: "file"; display: string; path: string; line?: number }
  | { type: "badge"; text: string; title?: string };

function stripMediaPlaceholderLines(result: string): string {
  return result
    .split(/\r?\n/)
    .filter((line) => !/^\[(?:image|document)\]$/i.test(line.trim()))
    .join("\n")
    .trim();
}

function getGenericInputSummary(
  input: Record<string, unknown> | null,
): SummaryPart[] {
  if (!input) return [];
  const description = String(input.description ?? "").trim();
  if (description) {
    return [{ type: "text", text: truncateSummaryText(description, 100) }];
  }
  const command = String(input.command ?? "").trim();
  if (command) {
    return [{ type: "text", text: truncateSummaryText(command, 80) }];
  }
  const path = String(input.path ?? input.file_path ?? "").trim();
  if (path) return [filePart(path)];
  const query = String(input.query ?? "").trim();
  if (query) return [{ type: "text", text: query.slice(0, 100) }];
  const url = String(input.url ?? "").trim();
  return url ? [{ type: "text", text: url.slice(0, 140) }] : [];
}

/** Percentage (0-100) when the progress carries a usable total. */
export function toolProgressPercent(
  progress: NonNullable<ToolCallData["progress"]>,
): number | undefined {
  if (progress.total === undefined || !(progress.total > 0)) return undefined;
  const ratio = progress.progress / progress.total;
  if (!Number.isFinite(ratio)) return undefined;
  return Math.round(Math.min(1, Math.max(0, ratio)) * 100);
}

/** Live progress reported by a running tool, such as an MCP server. */
function ToolCallProgressLine({
  progress,
}: {
  progress: NonNullable<ToolCallData["progress"]>;
}) {
  const percent = toolProgressPercent(progress);
  // Without a total, a server message usually already states the count
  // ("step 11 of 20"), so the raw number is shown only when there is none.
  const label =
    percent !== undefined
      ? `${percent}%`
      : progress.message
        ? undefined
        : String(progress.progress);
  return (
    <div class="tool-call-progress" role="status" aria-live="polite">
      {percent !== undefined && (
        <span
          class="tool-call-progress-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span
            class="tool-call-progress-fill"
            style={{ width: `${percent}%` }}
          />
        </span>
      )}
      {label !== undefined && (
        <span class="tool-call-progress-value">{label}</span>
      )}
      {progress.message && (
        <span class="tool-call-progress-message" title={progress.message}>
          {progress.message}
        </span>
      )}
    </div>
  );
}

const MCP_INTERACTION_OUTCOME: Record<
  McpElicitationInteraction["kind"],
  Record<McpElicitationInteraction["action"], string>
> = {
  form: { accept: "Submitted", decline: "Declined", cancel: "Cancelled" },
  url: { accept: "Opened", decline: "Declined", cancel: "Cancelled" },
};

/** One-line record of each elicitation the user answered during the call. */
function McpInteractionLines({
  interactions,
}: {
  interactions: readonly McpElicitationInteraction[];
}) {
  return (
    <div class="tool-call-interactions">
      {interactions.map((interaction, index) => (
        <div
          key={index}
          class={`tool-call-interaction tool-call-interaction-${interaction.action}`}
        >
          <i
            class={`codicon codicon-${interaction.kind === "url" ? "link-external" : "list-selection"}`}
            aria-hidden="true"
          />
          <span class="tool-call-interaction-text" title={interaction.message}>
            <span class="tool-call-interaction-server">
              {interaction.serverName}
            </span>{" "}
            asked: {interaction.message}
          </span>
          <span class="tool-call-interaction-outcome">
            {MCP_INTERACTION_OUTCOME[interaction.kind]?.[interaction.action] ??
              interaction.action}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Expanded detail: the answers the user gave, as label/value pairs. */
function McpInteractionDetails({
  interactions,
}: {
  interactions: readonly McpElicitationInteraction[];
}) {
  const withDetail = interactions.filter(
    (interaction) => interaction.answers?.length || interaction.origin,
  );
  if (withDetail.length === 0) return null;
  return (
    <div class="tool-call-section">
      <div class="tool-call-section-label">Your input</div>
      {withDetail.map((interaction, index) => (
        <dl key={index} class="tool-call-interaction-answers">
          {interaction.origin && (
            <>
              <dt>Page</dt>
              <dd>{interaction.origin}</dd>
            </>
          )}
          {interaction.answers?.map((answer, answerIndex) => (
            <Fragment key={answerIndex}>
              <dt>{answer.label}</dt>
              <dd>{answer.value || "(empty)"}</dd>
            </Fragment>
          ))}
          {interaction.omittedAnswers ? (
            <dd class="tool-call-interaction-omitted">
              +{interaction.omittedAnswers} more
            </dd>
          ) : null}
        </dl>
      ))}
    </div>
  );
}

/** Generate a smart one-liner summary for known tools. */
function getToolSummary(
  name: string,
  input: Record<string, unknown> | null,
  result: string,
  complete: boolean,
): SummaryPart[] {
  // While streaming input, show what we can parse
  if (!complete) {
    return getStreamingSummary(name, input);
  }

  // Completed tool — summarize based on tool name
  const p = input ?? {};
  const displayResult = stripMediaPlaceholderLines(result);
  switch (name) {
    case "web_search":
    case "search_images":
    case "list_voices":
      return [{ type: "text", text: String(p.query ?? "").slice(0, 100) }];
    case "web_fetch":
      return [{ type: "text", text: String(p.url ?? "").slice(0, 140) }];
    case "read_file": {
      const path = String(p.path ?? "");
      if (p.view === "context") return [filePart(path)];
      const lines = extractField(result, "total_lines");
      const suffix = lines ? ` (${lines} lines)` : "";
      return [filePart(path), { type: "text", text: suffix }];
    }
    case "list_files": {
      const dir = String(p.path ?? ".");
      const count =
        extractField(result, "total_files") ??
        extractField(result, "total_results");
      const suffix = count ? ` — ${count} files` : "";
      return [filePart(dir), { type: "text", text: suffix }];
    }
    case "search_files": {
      if (p.query !== undefined) {
        const count = extractField(result, "total_results");
        const query = String(p.query).slice(0, 60);
        return [
          {
            type: "text",
            text: count !== null ? `${query} · ${count} results` : query,
          },
        ];
      }
      const pat = String(p.regex ?? "");
      const matches = extractField(result, "total_matches");
      return [
        {
          type: "text",
          text: matches !== null ? `/${pat}/ — ${matches} matches` : `/${pat}/`,
        },
      ];
    }

    case "write_file": {
      const path = String(p.path ?? "");
      if (extractField(result, "error")) {
        return [filePart(path), { type: "text", text: " — error" }];
      }
      const status = extractField(result, "status");
      if (status) {
        return [filePart(path), { type: "text", text: ` — ${status}` }];
      }
      const op = extractField(result, "operation") ?? "written";
      return [filePart(path), { type: "text", text: ` (${op})` }];
    }
    case "apply_diff": {
      const path = String(p.path ?? "");
      const status = extractField(result, "status") ?? "";
      const hasError = !!extractField(result, "error");
      return [
        filePart(path),
        ...(status
          ? [{ type: "text" as const, text: ` — ${status}` }]
          : hasError
            ? [{ type: "text" as const, text: " — error" }]
            : []),
      ];
    }
    case "find_and_replace": {
      const pat = String(p.file_pattern ?? "");
      return [{ type: "text", text: pat || "bulk replace" }];
    }
    case "execute_command": {
      const cmd = String(p.command ?? "");
      const exitCode = extractField(result, "exit_code");
      const resultPayload = parseResultObject(result);
      const approvalBadge = getCommandApprovalBadge(resultPayload);
      // Reserve space for exit/approval badges; truncate command to fit
      const maxLen =
        exitCode !== null && exitCode !== "0" ? 48 : approvalBadge ? 50 : 60;
      const cmdText = truncateSummaryText(cmd, maxLen);
      const parts: SummaryPart[] = [];
      if (exitCode !== null && exitCode !== "0") {
        parts.push({ type: "text", text: `\x00exit:${exitCode}` }); // sentinel for exit badge — rendered before command
      }
      if (approvalBadge) parts.push({ type: "badge", ...approvalBadge });
      const inlineFiles = Array.isArray(resultPayload?.inline_files)
        ? resultPayload.inline_files
        : [];
      if (inlineFiles.length > 0) {
        parts.push({
          type: "badge",
          text: `+${inlineFiles.length} files`,
          title: "Temporary inline files were attached to this command",
        });
      }
      parts.push({
        type: "text",
        text: `${parts.length ? " " : ""}${cmdText}`,
      });
      return parts;
    }
    case "get_terminal_output":
      return [
        {
          type: "text",
          text: p.terminal_id
            ? `terminal ${String(p.terminal_id).slice(0, 8)}`
            : "terminal",
        },
      ];
    case "get_diagnostics": {
      const path = String(p.path ?? "");
      return path ? [filePart(path)] : [{ type: "text", text: "workspace" }];
    }
    case "get_symbols":
    case "get_hover":
    case "get_references":
    case "get_completions":
    case "get_code_actions":
    case "go_to_definition":
    case "go_to_implementation":
    case "go_to_type_definition": {
      const path = String(p.path ?? "");
      const line = p.line ? Number(p.line) : undefined;
      return [filePart(path, line)];
    }
    case "rename_symbol": {
      const oldName = String(p.old_name ?? p.symbol ?? "");
      const newName = String(p.new_name ?? "");
      if (oldName && newName)
        return [{ type: "text", text: `${oldName} → ${newName}` }];
      return [filePart(String(p.path ?? ""))];
    }
    case "open_file":
      return [
        filePart(String(p.path ?? ""), p.line ? Number(p.line) : undefined),
      ];
    case "show_notification":
      return [{ type: "text", text: String(p.message ?? "").slice(0, 50) }];
    case "todo_write":
      return [{ type: "text", text: result || "updated" }];
    default: {
      const inputSummary = getGenericInputSummary(input);
      if (inputSummary.length > 0) return inputSummary;
      const t = truncateSummaryText(displayResult, 60);
      return [{ type: "text", text: t }];
    }
  }
}

function truncateSummaryText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const crossingPath = matchFilePaths(text).find(
    (match) =>
      match.index < maxLength &&
      match.index + match.fullMatch.length > maxLength,
  );
  if (crossingPath) {
    return `${text.slice(0, crossingPath.index)}${crossingPath.fullMatch}...`;
  }
  return `${text.slice(0, maxLength - 3)}...`;
}

/** Create a file link summary part. */
function filePart(path: string, line?: number): SummaryPart {
  if (!path) return { type: "text", text: "" };
  return {
    type: "file",
    display: formatToolFileDisplayPath(path) + (line ? `:${line}` : ""),
    path,
    line,
  };
}

/** Summary while tool input is still streaming. */
function getStreamingSummary(
  name: string,
  input: Record<string, unknown> | null,
): SummaryPart[] {
  if (!input) return [];
  const path = input.path ? String(input.path) : "";
  switch (name) {
    case "write_file":
      return path
        ? [
            { type: "text", text: "Writing " },
            filePart(path),
            { type: "text", text: "..." },
          ]
        : [{ type: "text", text: "Writing..." }];
    case "apply_diff":
      return path
        ? [
            { type: "text", text: "Editing " },
            filePart(path),
            { type: "text", text: "..." },
          ]
        : [{ type: "text", text: "Editing..." }];
    case "execute_command":
      return [
        {
          type: "text",
          text: input.command
            ? String(input.command).slice(0, 50) + "..."
            : "Running...",
        },
      ];
    default:
      return getGenericInputSummary(input);
  }
}

export function formatToolFileDisplayPath(p: string): string {
  if (!p) return "";
  if (
    p.startsWith("/") ||
    p === "." ||
    p === ".." ||
    p.startsWith("./") ||
    p.startsWith("../") ||
    /^[A-Za-z]:[\\/]/.test(p) ||
    p.startsWith("\\\\")
  ) {
    return p;
  }

  const parts = p.split("/");
  return parts.length > 3
    ? ".../" + parts.slice(-2).join("/")
    : parts.join("/");
}

function extractField(text: string, field: string): string | null {
  // Try JSON parse first
  try {
    const obj = JSON.parse(text);
    if (obj && typeof obj === "object" && field in obj) {
      const value = (obj as Record<string, unknown>)[field];
      if (value === null || value === undefined) return null;
      return String(value);
    }
  } catch {
    // Try regex fallback for partial JSON
    const re = new RegExp(`"${field}"\\s*:\\s*"?([^",}]+)`);
    const m = text.match(re);
    if (m) return m[1].trim();
  }
  return null;
}

function isJson(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith("{") || t.startsWith("[");
}

function formatJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function getCommandApprovalBadge(
  resultPayload: Record<string, unknown> | null,
): { text: string; title: string } | null {
  const security = resultPayload?.security;
  const securityRecord =
    security && typeof security === "object"
      ? (security as Record<string, unknown>)
      : null;
  const route =
    securityRecord?.route === "sandbox"
      ? "sandbox"
      : securityRecord?.route === "native"
        ? "native"
        : null;
  const routeSuffix = route ? ` · ${route}` : "";
  const sandbox = securityRecord?.sandbox;
  const sandboxRecord =
    sandbox && typeof sandbox === "object"
      ? (sandbox as Record<string, unknown>)
      : null;
  const routeTitle =
    route === "sandbox"
      ? ` · Verified sandbox${typeof sandboxRecord?.profileId === "string" ? ` (${sandboxRecord.profileId})` : ""}${typeof sandboxRecord?.attestationVersion === "string" ? ` · ${sandboxRecord.attestationVersion}` : ""}`
      : route === "native"
        ? ` · Native terminal (unsandboxed)${typeof securityRecord?.routeReason === "string" ? ` · ${securityRecord.routeReason}` : ""}`
        : "";
  const reviewerTitle =
    securityRecord?.approvalReviewerSnapshot === "auto-review"
      ? " · Auto reviewer"
      : securityRecord?.approvalReviewerSnapshot === "user"
        ? " · Human reviewer"
        : "";
  const presetTitle =
    securityRecord?.executionPresetSnapshot === "workspace-write"
      ? " · Workspace-write preset"
      : securityRecord?.executionPresetSnapshot === "native-manual"
        ? " · Native manual preset"
        : "";
  const securityTitle = `${routeTitle}${reviewerTitle}${presetTitle}`;
  const approval = resultPayload?.approval;
  if (approval && typeof approval === "object" && "by" in approval) {
    const record = approval as Record<string, unknown>;
    switch (record.by) {
      case "master_bypass":
        return {
          text: `approved · bypass${routeSuffix}`,
          title: `Approved by masterBypass${securityTitle}`,
        };
      case "explicit_rule":
        return {
          text: `approved · rule${routeSuffix}`,
          title: `Approved by command rule${securityTitle}`,
        };
      case "recent_approval":
        return {
          text: `approved · recent${routeSuffix}`,
          title: `Approved by recent single-use approval TTL${securityTitle}`,
        };
      case "sandbox_verification":
        return {
          text: `auto · verification${routeSuffix}`,
          title: `Auto-approved as a recognized project verification command in the verified baseline sandbox${securityTitle}`,
        };
      case "routine_tier":
        return {
          text: `auto · routine${routeSuffix}`,
          title: `Auto-approved as a routine development command (recognized read, build/test, workspace file, or repo-local git operation)${securityTitle}`,
        };
      case "tier":
        return typeof record.tier === "string"
          ? {
              text: `auto · ${record.tier}${routeSuffix}`,
              title: `Auto-approved by command safety tier${securityTitle}`,
            }
          : null;
      case "model_reviewer": {
        const model = typeof record.model === "string" ? record.model : "model";
        const reason = typeof record.reason === "string" ? record.reason : "";
        const confidence =
          typeof record.confidence === "string" ? record.confidence : "";
        const risk = typeof record.risk === "string" ? record.risk : "";
        const assessment =
          confidence && risk
            ? ` · ${confidence} confidence · ${risk} risk`
            : "";
        return {
          text: `approved · reviewer${routeSuffix}`,
          title: `Approved by one-shot reviewer (${model})${assessment}${reason ? `: ${reason}` : ""}${securityTitle}`,
        };
      }
      case "human":
        return {
          text: `approved · human${routeSuffix}`,
          title: `Approved manually${securityTitle}`,
        };
      case "human_edited":
        return {
          text: `approved · edited${routeSuffix}`,
          title: `Approved manually after editing the command${securityTitle}`,
        };
      default:
        return null;
    }
  }

  const autoApproved = resultPayload?.auto_approved;
  if (
    autoApproved &&
    typeof autoApproved === "object" &&
    "by" in autoApproved &&
    (autoApproved as Record<string, unknown>).by === "tier" &&
    typeof (autoApproved as Record<string, unknown>).tier === "string"
  ) {
    return {
      text: `auto · ${String((autoApproved as Record<string, unknown>).tier)}${routeSuffix}`,
      title: `Auto-approved by command safety tier${securityTitle}`,
    };
  }
  return null;
}

function parseResultObject(result: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(result);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore parse errors — many tools return plain text.
  }
  return null;
}

function getResultStatus(
  payload: Record<string, unknown> | null,
): string | null {
  if (!payload) return null;
  const status = payload.status;
  return typeof status === "string" ? status.toLowerCase() : null;
}

function hasToolError(payload: Record<string, unknown> | null): boolean {
  if (!payload) return false;
  if (typeof payload.error === "string" && payload.error.trim()) return true;
  const status = getResultStatus(payload);
  return status === "error" || status === "failed";
}

function hasToolWarning(payload: Record<string, unknown> | null): boolean {
  if (!payload) return false;
  if (payload.partial === true) return true;

  const failedBlocks = payload.failed_blocks;
  if (Array.isArray(failedBlocks) && failedBlocks.length > 0) return true;

  const malformedBlocks = payload.malformed_blocks;
  if (typeof malformedBlocks === "number" && malformedBlocks > 0) return true;

  return hasInterruptedStatus(payload);
}

const INTERRUPTED_RESULT_STATUSES = new Set([
  "cancelled",
  "rejected",
  "rejected_by_user",
  "timed_out",
  "force-completed",
  "stopped",
]);

function hasInterruptedStatus(payload: Record<string, unknown> | null) {
  const status = getResultStatus(payload);
  return status !== null && INTERRUPTED_RESULT_STATUSES.has(status);
}

/** True when a completed tool was rejected, cancelled, stopped, or timed out. */
export function isInterruptedToolResult(result: string): boolean {
  return hasInterruptedStatus(parseResultObject(result));
}

export interface ToolCallVisualState {
  statusClass: "tool-running" | "tool-success" | "tool-warning" | "tool-error";
  statusIconClass:
    | "codicon-loading codicon-modifier-spin"
    | "codicon-check"
    | "codicon-warning"
    | "codicon-error";
  cmdExitBadge: string | null;
}

export function getToolCallVisualState(toolCall: {
  name: string;
  complete: boolean;
  result: string;
  remoteDetail?: ToolCallData["remoteDetail"];
}): ToolCallVisualState {
  const { complete, name, result } = toolCall;
  const resultPayload = complete ? parseResultObject(result) : null;
  const rawExitCode =
    name === "execute_command" && complete
      ? extractField(result, "exit_code")
      : null;
  const cmdExitBadge =
    rawExitCode !== null && rawExitCode !== "0" ? rawExitCode : null;

  const isError =
    complete &&
    (toolCall.remoteDetail?.status === "error" || hasToolError(resultPayload));
  const isWarning =
    complete &&
    !isError &&
    (toolCall.remoteDetail?.status === "interrupted" ||
      cmdExitBadge !== null ||
      hasToolWarning(resultPayload));

  const statusClass = !complete
    ? "tool-running"
    : isError
      ? "tool-error"
      : isWarning
        ? "tool-warning"
        : "tool-success";

  const statusIconClass = !complete
    ? "codicon-loading codicon-modifier-spin"
    : isError
      ? "codicon-error"
      : isWarning
        ? "codicon-warning"
        : "codicon-check";

  return { statusClass, statusIconClass, cmdExitBadge };
}

export function countResultAudio(block: ToolCallData): number {
  if (!block.complete || block.name !== "generate_audio") return 0;
  return block.result
    ? Number(Boolean(generatedAudioSource(block)))
    : (block.remoteDetail?.audioCount ?? 0);
}

export function audioResultLabel(count: number) {
  return `${count} audio result${count === 1 ? "" : "s"}`;
}

export function AudioResultBadge({ count }: { count: number }) {
  if (!count) return null;
  const label = audioResultLabel(count);
  return (
    <span
      class="tool-image-badge"
      role="img"
      aria-label={label}
      title={`${label}, expand to listen`}
    >
      <i class="codicon codicon-unmute" aria-hidden="true" />
      {count > 1 && count}
    </span>
  );
}

function GeneratedAudioResult({ block }: { block: ToolCallData }) {
  const host = useMarkdownImageHost();
  const clip = generatedAudioSource(block);
  return clip && <MarkdownAudio key={clip.src} {...clip} store={host?.audio} />;
}

export function ToolCallBlock({
  toolCall: projectedToolCall,
  onOpenFile,
  onOpenImageInEditor,
  onRevealToolCallTerminal,
  onContinueToolCallInBackground,
  onCompleteToolCall,
  onCancelToolCall,
  onPromoteMcpToolApproval,
}: ToolCallBlockProps) {
  const [expanded, setExpanded] = useState(false);
  const remoteDetail = useRemoteToolDetail(projectedToolCall, expanded);
  const toolCall = remoteDetail.block;
  const [promotedScopes, setPromotedScopes] = useState<
    Set<"session" | "project" | "global">
  >(new Set());

  const complete = toolCall.complete;
  const input = useMemo(
    () => tryParseJson(toolCall.inputJson),
    [toolCall.inputJson],
  );
  const summaryParts = useMemo(
    () => getToolSummary(toolCall.name, input, toolCall.result, complete),
    [toolCall.name, input, toolCall.result, complete],
  );

  const { statusClass, statusIconClass, cmdExitBadge } = useMemo(
    () => getToolCallVisualState(toolCall),
    [toolCall],
  );

  const handleFileClick = useCallback(
    (e: MouseEvent, path: string, line?: number) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.currentTarget instanceof HTMLElement) {
        recordFileLinkClick(e.currentTarget, path);
      }
      onOpenFile?.(path, line);
    },
    [onOpenFile],
  );

  // Format input JSON for the expanded view — only rendered (and only worth
  // computing) when expanded.
  const formattedInput = useMemo(() => {
    if (!expanded) return toolCall.inputJson;
    return input ? JSON.stringify(input, null, 2) : toolCall.inputJson;
  }, [expanded, input, toolCall.inputJson]);

  const isCommand = toolCall.name === "execute_command";
  const isTerminalOutput = toolCall.name === "get_terminal_output";
  const isRunningCommand = isCommand && !complete;
  const terminalId = isTerminalOutput
    ? String(input?.terminal_id ?? "").trim()
    : "";
  const command = isCommand ? String(input?.command ?? "").trim() : "";
  const commandReason = isCommand ? String(input?.reason ?? "").trim() : "";
  const displayName = isCommand
    ? "Command"
    : isTerminalOutput
      ? "Terminal output"
      : toolCall.name;
  const visibleSummaryParts = isCommand
    ? summaryParts.filter((part) => part.type === "badge")
    : isTerminalOutput && !complete && terminalId
      ? []
      : summaryParts;
  const hasSummary = visibleSummaryParts.some(
    (p) =>
      p.type === "file" || p.type === "badge" || (p.type === "text" && p.text),
  );
  const mcpApprovalPromotion = toolCall.mcpApprovalPromotion;
  const composeTrace = toolCall.composeTrace;
  const mcpInteractions =
    toolCall.mcpInteractions ?? projectedToolCall.mcpInteractions;
  const composeScript =
    toolCall.name === "compose" && typeof input?.script === "string"
      ? input.script
      : undefined;
  const composeCounts = composeTrace
    ? [
        [
          composeTrace.succeededChildren ??
            composeTrace.children.filter(
              (child) => child.status === "completed",
            ).length,
          "succeeded",
        ],
        [
          composeTrace.failedChildren ??
            composeTrace.children.filter((child) => child.status === "error")
              .length,
          "failed",
        ],
        [
          composeTrace.cancelledChildren ??
            composeTrace.children.filter(
              (child) => child.status === "cancelled",
            ).length,
          "cancelled",
        ],
        [
          composeTrace.children.filter((child) => child.status === "running")
            .length,
          "running",
        ],
      ]
        .filter(([count]) => Number(count) > 0)
        .map(([count, label]) => `${count} ${label}`)
        .join(" · ")
    : "";
  const composeErrorResult =
    toolCall.name === "compose" &&
    complete &&
    (composeTrace?.status === "error" || composeTrace?.status === "cancelled")
      ? tryParseJson(toolCall.result)
      : undefined;
  const composeError =
    typeof composeErrorResult?.error === "string"
      ? composeErrorResult.error
      : undefined;
  const availablePromotionScopes =
    mcpApprovalPromotion?.scopes.filter(
      (scope) => !promotedScopes.has(scope),
    ) ?? [];
  const canContinueInBackground =
    toolCall.name === "execute_command" ||
    toolCall.name === "get_terminal_output" ||
    toolCall.name === "get_background_result";
  const showRunningActions =
    !complete &&
    (onContinueToolCallInBackground || onCompleteToolCall || onCancelToolCall);
  const resultImages =
    complete && toolCall.resultImages ? toolCall.resultImages : [];
  const resultDocuments =
    complete && toolCall.resultDocuments ? toolCall.resultDocuments : [];
  const resultMediaCount = resultImages.length + resultDocuments.length;
  const displayedImageCount = countResultImages(toolCall);
  const displayedDocumentCount = countResultDocuments(toolCall);
  const displayedMediaCount = displayedImageCount + displayedDocumentCount;
  const displayedResult =
    resultMediaCount > 0
      ? stripMediaPlaceholderLines(toolCall.result)
      : toolCall.result;
  const revealsRunningTerminal =
    !complete &&
    (toolCall.name === "execute_command" ||
      (isTerminalOutput && !!terminalId)) &&
    !!onRevealToolCallTerminal;
  // A finished command can still jump to its terminal when the result says
  // which terminal ran it. The host reports when that terminal has closed.
  const revealsCompletedTerminal =
    complete &&
    isCommand &&
    !!onRevealToolCallTerminal &&
    !!extractField(toolCall.result, "terminal_id");
  const revealsTerminal = revealsRunningTerminal || revealsCompletedTerminal;
  const revealTerminalTitle = revealsRunningTerminal
    ? "Show the running terminal"
    : "Show the terminal this command ran in";
  const handleHeaderClick = useCallback(() => {
    if (revealsTerminal) {
      onRevealToolCallTerminal?.(toolCall.id);
      return;
    }
    setExpanded((current) => !current);
  }, [onRevealToolCallTerminal, revealsTerminal, toolCall.id]);

  const handleToggleClick = useCallback(() => {
    setExpanded((current) => !current);
  }, []);

  const handleRowClick = useCallback(
    (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(".tool-call-inline-actions")
      ) {
        return;
      }
      handleHeaderClick();
    },
    [handleHeaderClick],
  );

  return (
    <div
      class={`tool-call-block ${statusClass}${isRunningCommand || (isTerminalOutput && !complete) ? " tool-running-command" : ""}`}
    >
      <div
        class={`tool-call-row${showRunningActions ? " tool-call-row-with-actions" : ""}`}
        onClick={handleRowClick}
      >
        <div class="tool-call-header">
          <button
            class="tool-call-header-toggle"
            type="button"
            onClick={(event: MouseEvent) => {
              event.stopPropagation();
              handleToggleClick();
            }}
            title={
              expanded ? "Hide tool call details" : "Show tool call details"
            }
            aria-label={isCommand && command ? "Command details" : undefined}
            aria-expanded={expanded}
          >
            <i
              class={`codicon codicon-chevron-${expanded ? "down" : "right"} tool-call-chevron`}
            />
            <i class={`codicon tool-call-status-icon ${statusIconClass}`} />
            <span class="tool-call-name">{toolCall.name}</span>
          </button>
          {(isCommand || isTerminalOutput) && !complete && (
            <span class="tool-command-state">Running</span>
          )}
          {isCommand && command && (
            <button
              class="tool-command-preview"
              type="button"
              title={revealsTerminal ? revealTerminalTitle : command}
              aria-label={revealsTerminal ? revealTerminalTitle : undefined}
              onClick={(event: MouseEvent) => {
                event.stopPropagation();
                handleHeaderClick();
              }}
            >
              {command}
            </button>
          )}
          {isTerminalOutput && !complete && terminalId && (
            <button
              class="tool-command-preview"
              type="button"
              title={
                revealsRunningTerminal
                  ? "Show the running terminal"
                  : terminalId
              }
              aria-label={
                revealsRunningTerminal ? "Show the running terminal" : undefined
              }
              onClick={(event: MouseEvent) => {
                event.stopPropagation();
                handleHeaderClick();
              }}
            >
              {terminalId}
            </button>
          )}
          {cmdExitBadge !== null && (
            <span class="tool-exit-badge">exit {cmdExitBadge}</span>
          )}
          {hasSummary && (
            <span class="tool-call-summary">
              {visibleSummaryParts
                .filter(
                  (p) => !(p.type === "text" && p.text.startsWith("\x00exit:")),
                )
                .map((part, i) =>
                  part.type === "file" ? (
                    <a
                      key={i}
                      class="tool-file-link"
                      href="#"
                      title={part.path + (part.line ? `:${part.line}` : "")}
                      onClick={(e: MouseEvent) =>
                        handleFileClick(e, part.path, part.line)
                      }
                    >
                      {part.display}
                    </a>
                  ) : part.type === "badge" ? (
                    <span
                      key={i}
                      class="tool-auto-approval-badge"
                      title={part.title}
                    >
                      {part.text}
                    </span>
                  ) : (
                    <span key={i}>
                      <FilePathLinkedText
                        text={part.text}
                        onOpenFile={onOpenFile}
                      />
                    </span>
                  ),
                )}
            </span>
          )}
          {displayedMediaCount > 0 && (
            <span
              class="tool-image-badge"
              role="img"
              aria-label={formatResultMediaLabel(
                displayedImageCount,
                displayedDocumentCount,
              )}
              title={`${formatResultMediaLabel(displayedImageCount, displayedDocumentCount)} — expand to view`}
            >
              <i class="codicon codicon-file-media" aria-hidden="true" />
              {displayedMediaCount > 1 && displayedMediaCount}
            </span>
          )}
          <AudioResultBadge count={countResultAudio(toolCall)} />
          {complete && toolCall.durationMs != null && (
            <span class="tool-call-duration">
              {fmtDuration(toolCall.durationMs)}
            </span>
          )}
        </div>
        {showRunningActions && (
          <div
            class="tool-call-inline-actions"
            aria-label={`Actions for ${displayName}`}
          >
            {canContinueInBackground && onContinueToolCallInBackground && (
              <button
                type="button"
                class="tool-call-inline-action"
                aria-label={`Continue ${displayName} in background`}
                title={
                  toolCall.name === "get_background_result"
                    ? "Return control to the agent while the background agent keeps running"
                    : "Return control to the agent while the terminal command keeps running"
                }
                onClick={() => onContinueToolCallInBackground(toolCall.id)}
              >
                <i class="codicon codicon-debug-continue" aria-hidden="true" />
              </button>
            )}
            {onCompleteToolCall && (
              <button
                type="button"
                class="tool-call-inline-action tool-call-inline-complete"
                aria-label={`Complete ${displayName}`}
                title={`Complete ${displayName}`}
                onClick={() => onCompleteToolCall(toolCall.id)}
              >
                <i class="codicon codicon-check" aria-hidden="true" />
              </button>
            )}
            {onCancelToolCall && (
              <button
                type="button"
                class="tool-call-inline-action tool-call-inline-cancel"
                aria-label={`Cancel ${displayName}`}
                title={`Cancel ${displayName}`}
                onClick={() => onCancelToolCall(toolCall.id)}
              >
                <i class="codicon codicon-close" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>

      {commandReason && (
        <div class="tool-command-reason">
          <span class="tool-command-reason-label">Reason</span>
          <span>{commandReason}</span>
        </div>
      )}

      {!complete && projectedToolCall.progress && (
        <ToolCallProgressLine progress={projectedToolCall.progress} />
      )}

      {mcpInteractions && mcpInteractions.length > 0 && (
        <McpInteractionLines interactions={mcpInteractions} />
      )}

      {expanded && (
        <div class="tool-call-details">
          {projectedToolCall.remoteDetail?.available === false && (
            <div class="tool-call-remote-detail tool-warning" role="status">
              This tool detail is unavailable in this AgentLink version. Update
              AgentLink to view it.
            </div>
          )}
          {remoteDetail.loading && (
            <div class="tool-call-remote-detail" role="status">
              Loading full tool detail…
            </div>
          )}
          {remoteDetail.error && (
            <div class="tool-call-remote-detail tool-error" role="alert">
              <span>{remoteDetail.error}</span>
              <button type="button" onClick={remoteDetail.retry}>
                Retry
              </button>
            </div>
          )}
          {toolCall.remoteDetail?.warning && (
            <div class="tool-call-remote-detail tool-warning" role="status">
              <span>{toolCall.remoteDetail.warning}</span>
              <button type="button" onClick={remoteDetail.retry}>
                Retry
              </button>
            </div>
          )}
          {toolCall.startedAt != null && (
            <div class="tool-call-section">
              <div class="tool-call-section-label">Timing</div>
              <div class="tool-call-meta">
                Started {fmtToolTimestamp(toolCall.startedAt)}
                {complete && toolCall.durationMs != null && (
                  <>
                    <br />
                    Completed{" "}
                    {fmtToolTimestamp(toolCall.startedAt + toolCall.durationMs)}
                  </>
                )}
              </div>
            </div>
          )}
          {mcpInteractions && mcpInteractions.length > 0 && (
            <McpInteractionDetails interactions={mcpInteractions} />
          )}
          <InlineDiff toolName={toolCall.name} input={input} />
          {composeScript ? (
            <details class="tool-call-section compose-technical-details">
              <summary>Script</summary>
              <pre class="tool-call-code">
                <code class="language-javascript">{composeScript}</code>
              </pre>
            </details>
          ) : (
            formattedInput && (
              <div class="tool-call-section">
                <div class="tool-call-section-label">Input</div>
                <JsonHighlight
                  json={formattedInput}
                  renderTokenText={(token) => (
                    <FilePathLinkedText
                      text={token.text}
                      onOpenFile={onOpenFile}
                    />
                  )}
                />
              </div>
            )
          )}
          {composeTrace && (
            <div class="tool-call-section compose-trace">
              <div class="tool-call-section-label">
                Child tools · {composeTrace.completedChildren}/
                {composeTrace.totalChildren} finished
              </div>
              {composeTrace.description && (
                <div class="compose-trace-description">
                  {composeTrace.description}
                </div>
              )}
              {composeCounts && (
                <div class="compose-trace-summary">{composeCounts}</div>
              )}
              <div class="compose-trace-children">
                {composeTrace.children.map((child) => (
                  <div
                    class={`compose-trace-child compose-trace-child--${child.status}`}
                    key={child.id}
                  >
                    <i
                      title={
                        child.status === "completed"
                          ? "Succeeded"
                          : child.status === "error"
                            ? "Failed"
                            : child.status === "cancelled"
                              ? "Cancelled"
                              : "Running"
                      }
                      class={`codicon ${
                        child.status === "running"
                          ? "codicon-loading codicon-modifier-spin"
                          : child.status === "completed"
                            ? "codicon-pass-filled"
                            : child.status === "cancelled"
                              ? "codicon-circle-slash"
                              : "codicon-error"
                      }`}
                    />
                    <span class="compose-trace-child-name">{child.name}</span>
                    <span
                      class="compose-trace-child-input"
                      title={child.inputSummary}
                    >
                      {child.inputSummary}
                    </span>
                    {child.durationMs != null && (
                      <span class="compose-trace-child-duration">
                        {fmtDuration(child.durationMs)}
                      </span>
                    )}
                    {child.errorSummary && (
                      <span
                        class="compose-trace-child-error"
                        title={child.errorSummary}
                      >
                        {child.status === "cancelled"
                          ? composeTrace.errorKind === "child_failed"
                            ? "Cancelled because another read failed"
                            : "Cancelled"
                          : child.errorSummary.replace(/^[a-z_]+: /u, "")}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {(displayedResult || resultMediaCount > 0) && (
            <div class="tool-call-section">
              <div class="tool-call-section-label">Result</div>
              {complete && toolCall.name === "generate_audio" && (
                <GeneratedAudioResult block={toolCall} />
              )}
              {composeError ? (
                <>
                  <div class="compose-result-error">
                    <FilePathLinkedText
                      text={composeError}
                      onOpenFile={onOpenFile}
                    />
                  </div>
                  {composeTrace?.errorKind === "child_failed" && (
                    <div class="compose-trace-description">
                      A read failed. Fail-fast batches stop the remaining reads;
                      independent reads can use toolAllSettled to keep usable
                      results.
                    </div>
                  )}
                  <details class="compose-technical-details">
                    <summary>Technical details</summary>
                    <JsonHighlight json={formatJson(displayedResult)} />
                  </details>
                </>
              ) : (
                displayedResult &&
                (isJson(displayedResult) ? (
                  <JsonHighlight
                    json={formatJson(displayedResult)}
                    renderTokenText={(token) => (
                      <FilePathLinkedText
                        text={token.text}
                        onOpenFile={onOpenFile}
                      />
                    )}
                  />
                ) : (
                  <pre class="tool-call-code">
                    <FilePathLinkedText
                      text={displayedResult}
                      onOpenFile={onOpenFile}
                    />
                  </pre>
                ))
              )}
              {resultImages.length > 0 && (
                <div class="tool-result-image-previews">
                  {resultImages.map((image, index) => {
                    const alt = `${toolCall.name} result image ${index + 1}`;
                    const preview = (
                      <ImagePreview
                        key={`${image.mimeType}-${index}`}
                        image={{
                          src: `data:${image.mimeType};base64,${image.data}`,
                          mimeType: image.mimeType,
                        }}
                        alt={image.attribution?.alt ?? alt}
                        className="tool-result-image-preview"
                        buttonClassName="tool-result-image-preview-button"
                        loading="lazy"
                        onOpenInEditor={onOpenImageInEditor}
                        showDownload
                      />
                    );
                    return image.attribution ? (
                      <div key={`${image.mimeType}-${index}`}>
                        {preview}
                        <ImageSourceCaption attribution={image.attribution} />
                      </div>
                    ) : (
                      preview
                    );
                  })}
                </div>
              )}
              {resultDocuments.length > 0 && (
                <div class="tool-result-documents">
                  {resultDocuments.map((document, index) => (
                    <div
                      class="tool-result-document"
                      key={`${document.name}-${document.mimeType}-${index}`}
                      title={document.mimeType}
                    >
                      <i
                        class={`codicon ${
                          document.mimeType === "application/pdf"
                            ? "codicon-file-pdf"
                            : "codicon-file"
                        }`}
                        aria-hidden="true"
                      />
                      <span>{document.name}</span>
                      <code>{document.mimeType}</code>
                      {document.data && (
                        <a
                          class="icon-button tool-result-document-download"
                          href={`data:${document.mimeType};base64,${document.data}`}
                          download={document.name}
                          rel="noopener"
                          title={`Download ${document.name}`}
                          aria-label={`Download ${document.name}`}
                        >
                          <i
                            class="codicon codicon-desktop-download"
                            aria-hidden="true"
                          />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
          {complete &&
            mcpApprovalPromotion &&
            onPromoteMcpToolApproval &&
            availablePromotionScopes.length > 0 && (
              <div class="tool-call-section">
                <div class="tool-call-section-label">Permissions</div>
                <div class="tool-call-permission-card">
                  <div class="tool-call-permission-copy">
                    <i
                      class="codicon codicon-shield tool-call-permission-icon"
                      aria-hidden="true"
                    />
                    <div>
                      <div class="tool-call-permission-title">
                        Remember this approval
                      </div>
                      <div class="tool-call-permission-hint">
                        Skip future prompts for this MCP tool in:
                      </div>
                    </div>
                  </div>
                  <div
                    class="tool-call-permission-actions"
                    role="group"
                    aria-label="Remember MCP tool approval"
                  >
                    {availablePromotionScopes.map((scope) => {
                      const presentation =
                        MCP_APPROVAL_SCOPE_PRESENTATION[scope];
                      return (
                        <button
                          key={scope}
                          type="button"
                          class="tool-call-permission-button"
                          title={presentation.title}
                          aria-label={presentation.title}
                          onClick={(e: MouseEvent) => {
                            e.stopPropagation();
                            onPromoteMcpToolApproval({
                              serverName: mcpApprovalPromotion.serverName,
                              bareToolName: mcpApprovalPromotion.bareToolName,
                              mutationTarget:
                                mcpApprovalPromotion.mutationTarget,
                              scope,
                            });
                            setPromotedScopes((prev) =>
                              new Set(prev).add(scope),
                            );
                          }}
                        >
                          <i
                            class={`codicon ${presentation.icon}`}
                            aria-hidden="true"
                          />
                          {presentation.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
        </div>
      )}
    </div>
  );
}
