import type {
  ChatMessage,
  ContentBlock,
} from "@agentlink/protocol/chat-transcript";

import { BROWSER_GATEWAY_DATA_PLANE_LIMITS } from "@agentlink/protocol/browser-gateway-data-plane-limits";
import { BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID } from "@agentlink/protocol/browser-gateway-transcript-message";
import type { BrowserGatewayOwnerCommandBody } from "@agentlink/protocol/browser-gateway-owner-command-body";
import type { BrowserGatewayTranscriptBlockDetailSummary } from "@agentlink/protocol/browser-gateway-transcript-block";
import type { FleetResultEnvelope } from "@agentlink/protocol/fleet-result";
import type { WorkSummary } from "@agentlink/protocol/final-status";
import { validateFleetResult } from "../../shared/fleetResultSchema.js";

export type TranscriptDisplayBlock = Extract<
  ContentBlock,
  { type: "tool_call" | "skill_load" }
>;
export type TranscriptBlockDetailRequest = Extract<
  BrowserGatewayOwnerCommandBody,
  { kind: "transcript.block-detail" }
>;

interface ResultImageDescriptor {
  mimeType: string;
}
interface ResultDocumentDescriptor extends ResultImageDescriptor {
  name: string;
}

export type TranscriptBlockDetailResponse = {
  request: TranscriptBlockDetailRequest;
} & (
  | {
      state: "ready";
      block: TranscriptDisplayBlock;
      images: ResultImageDescriptor[];
      documents: ResultDocumentDescriptor[];
    }
  | { state: "media"; data: string; mimeType: string; name?: string }
  | { state: "work_summary"; summary: WorkSummary }
  | { state: "final_result"; result: FleetResultEnvelope }
  | { state: "not_found" | "stale_revision" | "too_large" }
);

const detailSummaries = new WeakMap<
  TranscriptDisplayBlock,
  {
    snapshot: TranscriptDisplayBlock;
    summary: BrowserGatewayTranscriptBlockDetailSummary;
  }
>();

export function transcriptBlockContentRevision(
  block: TranscriptDisplayBlock,
): number {
  return transcriptBlockDetailSummary(block).contentRevision;
}

const MAX_HASHED_MEDIA_CHARS = 64 * 1024;
const MEDIA_SAMPLE_CHARS = 1024;

/**
 * Stand-in for large base64 media in revision hashes. Hashing every byte means
 * copying the whole image history for each snapshot, so sample it instead.
 */
function mediaFingerprint(data: string): string {
  if (data.length <= MAX_HASHED_MEDIA_CHARS) return data;
  const middle = Math.floor(data.length / 2);
  return [
    data.length,
    data.slice(0, MEDIA_SAMPLE_CHARS),
    data.slice(middle, middle + MEDIA_SAMPLE_CHARS),
    data.slice(-MEDIA_SAMPLE_CHARS),
  ].join(":");
}

function hashBlock(block: TranscriptDisplayBlock): number {
  const fingerprinted =
    block.type === "tool_call"
      ? {
          ...block,
          ...(block.resultImages
            ? {
                resultImages: block.resultImages.map((image) => ({
                  ...image,
                  data: mediaFingerprint(image.data),
                })),
              }
            : {}),
          ...(block.resultDocuments
            ? {
                resultDocuments: block.resultDocuments.map((document) => ({
                  ...document,
                  data: mediaFingerprint(document.data),
                })),
              }
            : {}),
        }
      : block;
  return hashString(JSON.stringify(fingerprinted));
}

function hashString(serialized: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < serialized.length; index += 1) {
    hash ^= serialized.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

export function transcriptBlockDetailSummary(
  block: TranscriptDisplayBlock,
): BrowserGatewayTranscriptBlockDetailSummary {
  const cached = detailSummaries.get(block);
  if (
    cached &&
    Object.keys(block).length === Object.keys(cached.snapshot).length &&
    Object.entries(block).every(([key, value]) =>
      Object.is(value, cached.snapshot[key as keyof TranscriptDisplayBlock]),
    )
  )
    return cached.summary;
  let status: "error" | "interrupted" | undefined;
  if (block.complete) {
    try {
      const result: unknown = JSON.parse(block.result);
      if (isRecord(result)) {
        if (
          (typeof result.error === "string" && result.error.trim()) ||
          result.status === "error" ||
          result.status === "failed"
        )
          status = "error";
        else if (
          [
            "cancelled",
            "rejected",
            "rejected_by_user",
            "timed_out",
            "force-completed",
            "stopped",
          ].includes(String(result.status)) ||
          result.partial === true ||
          (Array.isArray(result.failed_blocks) &&
            result.failed_blocks.length > 0) ||
          (typeof result.malformed_blocks === "number" &&
            result.malformed_blocks > 0) ||
          (block.type === "tool_call" &&
            block.name === "execute_command" &&
            typeof result.exit_code === "number" &&
            result.exit_code !== 0)
        )
          status = "interrupted";
      }
    } catch {
      // Plain-text results have no structured status.
    }
  }
  const summary: BrowserGatewayTranscriptBlockDetailSummary = {
    contentRevision: hashBlock(block),
    ...(status ? { status } : {}),
    ...(block.type === "tool_call" && block.resultImages?.length
      ? { imageCount: block.resultImages.length }
      : {}),
    ...(block.type === "tool_call" && block.resultDocuments?.length
      ? { documentCount: block.resultDocuments.length }
      : {}),
  };
  detailSummaries.set(block, { snapshot: { ...block }, summary });
  return summary;
}

type DisplayMedia = NonNullable<ChatMessage["displayMedia"]>;

const displayMediaRevisions = new WeakMap<DisplayMedia, number>();

/** Stable revision for a message's display media, cached per object identity. */
export function displayMediaContentRevision(
  displayMedia: DisplayMedia,
): number {
  const cached = displayMediaRevisions.get(displayMedia);
  if (cached !== undefined) return cached;
  const revision = hashString(
    JSON.stringify({
      images: displayMedia.images.map(
        ({ name, mimeType, src, attribution }) => ({
          name,
          mimeType,
          // Reading a large data URL built by concatenation would flatten a
          // copy of the image, so identify it by length instead.
          src:
            src.length <= MAX_HASHED_MEDIA_CHARS ? src : `length:${src.length}`,
          // Metadata-only changes must invalidate cached descriptors.
          ...(attribution ? { attribution } : {}),
        }),
      ),
      documents: displayMedia.documents,
    }),
  );
  displayMediaRevisions.set(displayMedia, revision);
  return revision;
}

const workSummaryRevisions = new WeakMap<WorkSummary, number>();

/** Stable revision for a frozen work summary, cached per object identity. */
export function workSummaryContentRevision(summary: WorkSummary): number {
  const cached = workSummaryRevisions.get(summary);
  if (cached !== undefined) return cached;
  const revision = hashString(JSON.stringify(summary));
  workSummaryRevisions.set(summary, revision);
  return revision;
}

const finalResultRevisions = new WeakMap<FleetResultEnvelope, number>();

/** Stable revision for a frozen final result, cached per object identity. */
export function finalResultContentRevision(
  result: FleetResultEnvelope,
): number {
  const cached = finalResultRevisions.get(result);
  if (cached !== undefined) return cached;
  const revision = hashString(JSON.stringify(result));
  finalResultRevisions.set(result, revision);
  return revision;
}

/** Encodes a final marker's result through the existing bounded detail route. */
export function encodeFinalResultDetail(
  request: TranscriptBlockDetailRequest,
  message: ChatMessage | undefined,
): Uint8Array {
  const result = message?.finalMarker?.result;
  let response: TranscriptBlockDetailResponse;
  if (
    !result ||
    request.blockId !== BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID ||
    request.resource?.kind !== "final-result" ||
    request.resource.index !== 0
  ) {
    response = { request, state: "not_found" };
  } else if (finalResultContentRevision(result) !== request.contentRevision) {
    response = { request, state: "stale_revision" };
  } else {
    response = { request, state: "final_result", result };
  }
  return encodeDetailResponse(request, response);
}

/** Encodes a final marker's work summary addressed by a `work-summary` request. */
export function encodeWorkSummaryDetail(
  request: TranscriptBlockDetailRequest,
  message: ChatMessage | undefined,
): Uint8Array {
  const summary = message?.finalMarker?.workSummary;
  let response: TranscriptBlockDetailResponse;
  if (!summary || request.resource?.kind !== "work-summary") {
    response = { request, state: "not_found" };
  } else if (workSummaryContentRevision(summary) !== request.contentRevision) {
    response = { request, state: "stale_revision" };
  } else {
    response = { request, state: "work_summary", summary };
  }
  return encodeDetailResponse(request, response);
}

/** Encodes one message display image addressed by a `display-image` request. */
export function encodeDisplayImageDetail(
  request: TranscriptBlockDetailRequest,
  message: ChatMessage | undefined,
): Uint8Array {
  let response: TranscriptBlockDetailResponse;
  const displayMedia = message?.displayMedia;
  const image =
    request.resource?.kind === "display-image"
      ? displayMedia?.images[request.resource.index]
      : undefined;
  const parsed = image ? parseDataUrl(image.src) : undefined;
  if (!displayMedia || !image || !parsed) {
    response = { request, state: "not_found" };
  } else if (
    displayMediaContentRevision(displayMedia) !== request.contentRevision
  ) {
    response = { request, state: "stale_revision" };
  } else {
    response = {
      request,
      state: "media",
      data: parsed.data,
      mimeType: parsed.mimeType || image.mimeType,
      ...(image.name ? { name: image.name } : {}),
    };
  }
  return encodeDetailResponse(request, response);
}

function parseDataUrl(
  src: string,
): { mimeType: string; data: string } | undefined {
  const match = /^data:([^;,]*)(?:;[^,]*)?;base64,/i.exec(src);
  if (!match) return undefined;
  return { mimeType: match[1] ?? "", data: src.slice(match[0].length) };
}

function encodeDetailResponse(
  request: TranscriptBlockDetailRequest,
  response: TranscriptBlockDetailResponse,
): Uint8Array {
  const encoder = new TextEncoder();
  const limit =
    BROWSER_GATEWAY_DATA_PLANE_LIMITS.authenticatedDetailResponseBytes;
  // Base64 alone is a lower bound on the UTF-8 size of the JSON response.
  if (response.state !== "media" || response.data.length <= limit) {
    const content = encoder.encode(JSON.stringify(response));
    if (content.byteLength <= limit) return content;
  }
  return encoder.encode(JSON.stringify({ request, state: "too_large" }));
}

export function encodeTranscriptBlockDetail(
  request: TranscriptBlockDetailRequest,
  block: TranscriptDisplayBlock | undefined,
): Uint8Array {
  let response: TranscriptBlockDetailResponse;
  if (!block) response = { request, state: "not_found" };
  else if (transcriptBlockContentRevision(block) !== request.contentRevision) {
    response = { request, state: "stale_revision" };
  } else if (request.resource) {
    const resource =
      block.type === "tool_call" &&
      (request.resource.kind === "image" ||
        request.resource.kind === "document")
        ? (request.resource.kind === "image"
            ? block.resultImages
            : block.resultDocuments
          )?.[request.resource.index]
        : undefined;
    response = resource
      ? {
          request,
          state: "media",
          data: resource.data,
          mimeType: resource.mimeType,
          ...("name" in resource && typeof resource.name === "string"
            ? { name: resource.name }
            : {}),
        }
      : { request, state: "not_found" };
  } else {
    const displayBlock: TranscriptDisplayBlock =
      block.type === "tool_call"
        ? {
            type: block.type,
            id: block.id,
            name: block.name,
            inputJson: block.inputJson,
            result: block.result,
            complete: block.complete,
            ...(block.durationMs !== undefined
              ? { durationMs: block.durationMs }
              : {}),
            ...(block.startedAt !== undefined
              ? { startedAt: block.startedAt }
              : {}),
            ...(block.composeTrace ? { composeTrace: block.composeTrace } : {}),
            ...(block.mcpInteractions?.length
              ? { mcpInteractions: block.mcpInteractions }
              : {}),
            ...(block.mcpApprovalPromotion
              ? { mcpApprovalPromotion: block.mcpApprovalPromotion }
              : {}),
          }
        : {
            type: block.type,
            id: block.id,
            inputJson: block.inputJson,
            result: block.result,
            complete: block.complete,
            ...(block.skillName !== undefined
              ? { skillName: block.skillName }
              : {}),
            ...(block.path !== undefined ? { path: block.path } : {}),
            ...(block.content !== undefined ? { content: block.content } : {}),
            ...(block.durationMs !== undefined
              ? { durationMs: block.durationMs }
              : {}),
          };
    response = {
      request,
      state: "ready",
      block: displayBlock,
      images:
        block.type === "tool_call"
          ? (block.resultImages ?? []).map(({ mimeType }) => ({ mimeType }))
          : [],
      documents:
        block.type === "tool_call"
          ? (block.resultDocuments ?? []).map(({ mimeType, name }) => ({
              mimeType,
              name,
            }))
          : [],
    };
  }
  return encodeDetailResponse(request, response);
}

/** Encodes any detail request against its already resolved message. */
export function encodeTranscriptMessageDetail(
  request: TranscriptBlockDetailRequest,
  message: ChatMessage | undefined,
): Uint8Array {
  switch (request.resource?.kind) {
    case "display-image":
      return encodeDisplayImageDetail(request, message);
    case "final-result":
      return encodeFinalResultDetail(request, message);
    case "work-summary":
      return encodeWorkSummaryDetail(request, message);
    default:
      return encodeTranscriptBlockDetail(
        request,
        message?.blocks.find(
          (block): block is TranscriptDisplayBlock =>
            (block.type === "tool_call" || block.type === "skill_load") &&
            block.id === request.blockId,
        ),
      );
  }
}

export function parseTranscriptBlockDetailResponse(
  content: Uint8Array,
  request: TranscriptBlockDetailRequest,
): TranscriptBlockDetailResponse {
  const value: unknown = JSON.parse(new TextDecoder().decode(content));
  if (
    !isRecord(value) ||
    !isRecord(value.request) ||
    value.request.kind !== request.kind ||
    value.request.sessionId !== request.sessionId ||
    value.request.messageId !== request.messageId ||
    value.request.blockId !== request.blockId ||
    value.request.contentRevision !== request.contentRevision ||
    JSON.stringify(value.request.resource) !== JSON.stringify(request.resource)
  ) {
    throw new Error("relay_block_detail_identity_mismatch");
  }
  if (
    value.state === "not_found" ||
    value.state === "stale_revision" ||
    value.state === "too_large"
  ) {
    return { request, state: value.state };
  }
  if (value.state === "final_result") {
    if (
      request.blockId !== BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID ||
      request.resource?.kind !== "final-result" ||
      request.resource.index !== 0 ||
      validateFleetResult(value.result).length > 0
    ) {
      throw new Error("relay_block_detail_payload_invalid");
    }
    return {
      request,
      state: "final_result",
      result: value.result as FleetResultEnvelope,
    };
  }
  if (value.state === "work_summary") {
    if (
      request.resource?.kind !== "work-summary" ||
      !isWorkSummary(value.summary)
    ) {
      throw new Error("relay_block_detail_payload_invalid");
    }
    return { request, state: "work_summary", summary: value.summary };
  }
  if (
    value.state === "media" &&
    request.resource &&
    ["image", "document", "display-image"].includes(request.resource.kind) &&
    typeof value.data === "string" &&
    typeof value.mimeType === "string" &&
    (value.name === undefined || typeof value.name === "string")
  ) {
    return {
      request,
      state: "media",
      data: value.data,
      mimeType: value.mimeType,
      ...(typeof value.name === "string" ? { name: value.name } : {}),
    };
  }
  if (
    value.state !== "ready" ||
    request.resource ||
    !isDisplayBlock(value.block) ||
    value.block.id !== request.blockId ||
    !Array.isArray(value.images) ||
    !Array.isArray(value.documents) ||
    !value.images.every(isImageDescriptor) ||
    !value.documents.every(isDocumentDescriptor)
  ) {
    throw new Error("relay_block_detail_payload_invalid");
  }
  return {
    request,
    state: "ready",
    block: value.block,
    images: value.images,
    documents: value.documents,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const WORK_SUMMARY_OPERATIONS = new Set(["created", "modified", "deleted"]);
const WORK_SUMMARY_DISK_CHECKS = new Set([
  "matches",
  "changed",
  "missing",
  "not_checked",
]);
const WORK_SUMMARY_NOTES = new Set([
  "shell_commands",
  "mcp_tools",
  "background_agents",
  "capture_restarted",
  "storage_limit",
]);
const WORK_SUMMARY_OMISSIONS = new Set([
  "too_large",
  "binary",
  "content_unavailable",
  "summary_budget",
]);
function isCount(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  );
}
function isWorkSummaryHunk(value: unknown): boolean {
  return (
    isRecord(value) &&
    ["oldStart", "oldLines", "newStart", "newLines"].every(
      (key) => isCount(value[key]) && value[key] !== undefined,
    ) &&
    Array.isArray(value.lines) &&
    value.lines.every((line) => typeof line === "string")
  );
}
function isWorkSummaryDiff(value: unknown): boolean {
  return (
    isRecord(value) &&
    isCount(value.added) &&
    isCount(value.removed) &&
    (value.formatted === undefined || typeof value.formatted === "boolean") &&
    (value.omitted === undefined ||
      WORK_SUMMARY_OMISSIONS.has(value.omitted as string)) &&
    (value.hunks === undefined ||
      (Array.isArray(value.hunks) && value.hunks.every(isWorkSummaryHunk)))
  );
}
function isWorkSummaryScope(value: unknown): boolean {
  return (
    isRecord(value) &&
    isCount(value.omittedFiles) &&
    Array.isArray(value.coverageNotes) &&
    value.coverageNotes.every((note) =>
      WORK_SUMMARY_NOTES.has(note as string),
    ) &&
    Array.isArray(value.files) &&
    value.files.every(
      (file) =>
        isRecord(file) &&
        typeof file.path === "string" &&
        typeof file.absolutePath === "string" &&
        WORK_SUMMARY_OPERATIONS.has(file.operation as string) &&
        WORK_SUMMARY_DISK_CHECKS.has(file.diskCheck as string) &&
        isCount(file.editCount) &&
        file.editCount !== undefined &&
        Array.isArray(file.segments) &&
        file.segments.every(isWorkSummaryDiff),
    )
  );
}
function isWorkSummary(value: unknown): value is WorkSummary {
  return (
    isRecord(value) &&
    value.version === 1 &&
    typeof value.id === "string" &&
    typeof value.capturedAt === "number" &&
    isWorkSummaryScope(value.sinceSummary) &&
    (value.session === undefined || isWorkSummaryScope(value.session)) &&
    (value.sessionSameAsSince === undefined ||
      typeof value.sessionSameAsSince === "boolean")
  );
}
function isImageDescriptor(value: unknown): value is ResultImageDescriptor {
  return isRecord(value) && typeof value.mimeType === "string";
}
function isDocumentDescriptor(
  value: unknown,
): value is ResultDocumentDescriptor {
  return (
    isImageDescriptor(value) &&
    "name" in value &&
    typeof value.name === "string"
  );
}
function isDisplayBlock(value: unknown): value is TranscriptDisplayBlock {
  return (
    isRecord(value) &&
    (value.type === "tool_call" || value.type === "skill_load") &&
    typeof value.id === "string" &&
    typeof value.inputJson === "string" &&
    typeof value.result === "string" &&
    typeof value.complete === "boolean" &&
    (value.type !== "tool_call" || typeof value.name === "string") &&
    (value.durationMs === undefined || typeof value.durationMs === "number") &&
    (value.startedAt === undefined || typeof value.startedAt === "number") &&
    (value.path === undefined || typeof value.path === "string") &&
    (value.skillName === undefined || typeof value.skillName === "string") &&
    (value.content === undefined || typeof value.content === "string") &&
    (value.composeTrace === undefined ||
      (isRecord(value.composeTrace) &&
        Array.isArray(value.composeTrace.children))) &&
    (value.mcpInteractions === undefined ||
      (Array.isArray(value.mcpInteractions) &&
        value.mcpInteractions.every(
          (entry) =>
            isRecord(entry) &&
            typeof entry.serverName === "string" &&
            typeof entry.message === "string" &&
            typeof entry.action === "string",
        ))) &&
    (value.mcpApprovalPromotion === undefined ||
      (isRecord(value.mcpApprovalPromotion) &&
        Array.isArray(value.mcpApprovalPromotion.scopes)))
  );
}
