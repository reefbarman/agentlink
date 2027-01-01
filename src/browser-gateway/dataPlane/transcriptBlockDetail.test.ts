import { describe, expect, it, vi } from "vitest";
import {
  encodeTranscriptBlockDetail,
  encodeFinalResultDetail,
  finalResultContentRevision,
  parseTranscriptBlockDetailResponse,
  transcriptBlockContentRevision,
  transcriptBlockDetailSummary,
  type TranscriptDisplayBlock,
  type TranscriptBlockDetailRequest,
} from "./transcriptBlockDetail.js";
import { BROWSER_GATEWAY_DATA_PLANE_LIMITS } from "@agentlink/protocol/browser-gateway-data-plane-limits";
import { BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID } from "@agentlink/protocol/browser-gateway-transcript-message";
import type { FleetResultEnvelope } from "@agentlink/protocol/fleet-result";
import type { ChatMessage } from "@agentlink/protocol/chat-transcript";

const block: TranscriptDisplayBlock = {
  type: "tool_call",
  id: "tool-1",
  name: "read_file",
  inputJson: '{"path":"README.md"}',
  result: '{"content":"distinctive result"}',
  complete: true,
  durationMs: 17,
  resultImages: [{ mimeType: "image/png", data: "aW1hZ2U=" }],
  resultDocuments: [
    { name: "result.pdf", mimeType: "application/pdf", data: "cGRm" },
  ],
};
const request: TranscriptBlockDetailRequest = {
  kind: "transcript.block-detail",
  sessionId: "session-1",
  messageId: "message-1",
  blockId: block.id,
  contentRevision: transcriptBlockContentRevision(block),
};

function response(
  source: TranscriptDisplayBlock | undefined = block,
  selection = request,
) {
  return parseTranscriptBlockDetailResponse(
    encodeTranscriptBlockDetail(selection, source),
    selection,
  );
}

describe("transcript block detail", () => {
  it("reuses summaries while detecting in-place streamed field updates", () => {
    const source = { ...block };
    const summary = transcriptBlockDetailSummary(source);
    expect(transcriptBlockDetailSummary(source)).toBe(summary);
    source.inputJson += " ";
    const updated = transcriptBlockDetailSummary(source);
    expect(updated).not.toBe(summary);
    expect(updated.contentRevision).not.toBe(summary.contentRevision);
    expect(transcriptBlockContentRevision(source)).toBe(
      updated.contentRevision,
    );
    expect(transcriptBlockDetailSummary(source)).toBe(updated);
  });

  it("returns display fields without embedding result media", () => {
    const detail = response();
    expect(detail).toMatchObject({
      state: "ready",
      block: {
        inputJson: block.inputJson,
        result: block.result,
        durationMs: 17,
      },
      images: [{ mimeType: "image/png" }],
      documents: [{ name: "result.pdf", mimeType: "application/pdf" }],
    });
    if (detail.state !== "ready") throw new Error("expected ready detail");
    expect(detail.block).not.toHaveProperty("resultImages");
    expect(detail.block).not.toHaveProperty("resultDocuments");
  });

  it("retrieves individual images/documents with the same identity and revision", () => {
    expect(
      response(block, { ...request, resource: { kind: "image", index: 0 } }),
    ).toMatchObject({
      state: "media",
      data: "aW1hZ2U=",
      mimeType: "image/png",
    });
    expect(
      response(block, { ...request, resource: { kind: "document", index: 0 } }),
    ).toMatchObject({ state: "media", data: "cGRm", name: "result.pdf" });
    expect(
      response(block, { ...request, resource: { kind: "image", index: 1 } }),
    ).toMatchObject({ state: "not_found" });
  });

  it("preserves skill content and changes revision when only the result changes", () => {
    const skill: TranscriptDisplayBlock = {
      type: "skill_load",
      id: "skill-1",
      inputJson: '{"path":"SKILL.md"}',
      result: "loaded",
      content: "skill contents",
      path: "SKILL.md",
      skillName: "example",
      complete: true,
    };
    expect(
      response(skill, {
        ...request,
        blockId: skill.id,
        contentRevision: transcriptBlockContentRevision(skill),
      }),
    ).toMatchObject({ state: "ready", block: skill });
    expect(
      transcriptBlockContentRevision({ ...block, result: "new result" }),
    ).not.toBe(request.contentRevision);
    expect(response({ ...block, result: "new result" })).toMatchObject({
      state: "stale_revision",
    });
  });

  it("returns per-item size and missing states without throwing", () => {
    expect(response(undefined)).toMatchObject({ state: "ready" });
    expect(
      parseTranscriptBlockDetailResponse(
        encodeTranscriptBlockDetail(request, undefined),
        request,
      ),
    ).toMatchObject({ state: "not_found" });
    const large = {
      ...block,
      result: "x".repeat(
        BROWSER_GATEWAY_DATA_PLANE_LIMITS.authenticatedDetailResponseBytes,
      ),
    };
    expect(
      response(large, {
        ...request,
        contentRevision: transcriptBlockContentRevision(large),
      }),
    ).toMatchObject({ state: "too_large" });
  });

  it("checks revision before rejecting an image without encoding it", () => {
    const limit =
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.authenticatedDetailResponseBytes;
    const source = {
      ...block,
      resultImages: [{ mimeType: "image/png", data: "A".repeat(limit + 4) }],
    };
    const selection = {
      ...request,
      resource: { kind: "image" as const, index: 0 },
      contentRevision: transcriptBlockContentRevision(source),
    };
    const stale = {
      ...selection,
      contentRevision: selection.contentRevision + 1,
    };
    expect(response(source, stale).state).toBe("stale_revision");
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      const result = response(source, selection);
      expect(encode.mock.calls).toEqual([[JSON.stringify(result)]]);
      expect(result.state).toBe("too_large");
    } finally {
      encode.mockRestore();
    }
  });

  it("counts the response envelope when the image alone fits", () => {
    const limit =
      BROWSER_GATEWAY_DATA_PLANE_LIMITS.authenticatedDetailResponseBytes;
    const source = {
      ...block,
      resultImages: [{ mimeType: "image/png", data: "A".repeat(limit - 4) }],
    };
    expect(
      response(source, {
        ...request,
        resource: { kind: "image", index: 0 },
        contentRevision: transcriptBlockContentRevision(source),
      }).state,
    ).toBe("too_large");
  });

  it("rejects mismatched identity and malformed display data", () => {
    const content = encodeTranscriptBlockDetail(request, block);
    expect(() =>
      parseTranscriptBlockDetailResponse(content, {
        ...request,
        sessionId: "another-session",
      }),
    ).toThrow("identity_mismatch");
    expect(() =>
      parseTranscriptBlockDetailResponse(
        new TextEncoder().encode(
          JSON.stringify({
            request,
            state: "ready",
            block: { ...block, inputJson: 123 },
            images: [],
            documents: [],
          }),
        ),
        request,
      ),
    ).toThrow("payload_invalid");
  });

  it("projects payload-free error and media indicators", () => {
    expect(
      transcriptBlockDetailSummary({
        ...block,
        result: '{"error":"private failure"}',
      }),
    ).toMatchObject({ status: "error", imageCount: 1, documentCount: 1 });
    expect(
      transcriptBlockDetailSummary({
        ...block,
        result: '{"status":"cancelled"}',
      }),
    ).toMatchObject({ status: "interrupted" });
    expect(JSON.stringify(transcriptBlockDetailSummary(block))).not.toContain(
      "README.md",
    );
  });

  it.each<FleetResultEnvelope>([
    { type: "text", text: "complete answer" },
    {
      type: "review_findings",
      findings: [
        { severity: "high", message: "Fix this", path: "src/a.ts", line: 3 },
      ],
      emptyDiff: false,
      reviewedScope: "HEAD~1..HEAD",
    },
    {
      type: "patch",
      summary: "fixed",
      files: ["src/a.ts"],
      verification: "passed",
    },
    {
      type: "verification",
      passed: false,
      summary: "failed",
      screenshots: ["out/a.png"],
      logs: ["failure log"],
    },
  ])("round trips the full $type final result", (result) => {
    const selection: TranscriptBlockDetailRequest = {
      ...request,
      blockId: BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
      contentRevision: finalResultContentRevision(result),
      resource: { kind: "final-result", index: 0 },
    };
    const message: ChatMessage = {
      id: "message-1",
      role: "assistant",
      content: "",
      blocks: [],
      timestamp: 1,
      finalMarker: { status: "completed", source: "tool", result },
    };
    const decode = (
      selected = selection,
      source: ChatMessage | undefined = message,
    ) =>
      parseTranscriptBlockDetailResponse(
        encodeFinalResultDetail(selected, source),
        selected,
      );
    expect(decode()).toEqual({
      request: selection,
      state: "final_result",
      result,
    });
    expect(
      decode({ ...selection, contentRevision: selection.contentRevision + 1 })
        .state,
    ).toBe("stale_revision");
    expect(
      decode({ ...selection, resource: { kind: "final-result", index: 1 } })
        .state,
    ).toBe("not_found");
    expect(decode({ ...selection, blockId: "wrong" }).state).toBe("not_found");
    expect(
      parseTranscriptBlockDetailResponse(
        encodeFinalResultDetail(selection, undefined),
        selection,
      ).state,
    ).toBe("not_found");
  });

  it("bounds large final results and changes revisions with content", () => {
    const result: FleetResultEnvelope = {
      type: "text",
      text: "x".repeat(
        BROWSER_GATEWAY_DATA_PLANE_LIMITS.authenticatedDetailResponseBytes,
      ),
    };
    const selection: TranscriptBlockDetailRequest = {
      ...request,
      blockId: BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
      contentRevision: finalResultContentRevision(result),
      resource: { kind: "final-result", index: 0 },
    };
    expect(finalResultContentRevision(result)).toBe(selection.contentRevision);
    expect(
      finalResultContentRevision({ type: "text", text: "changed" }),
    ).not.toBe(selection.contentRevision);
    expect(
      parseTranscriptBlockDetailResponse(
        encodeFinalResultDetail(selection, {
          id: "message-1",
          role: "assistant",
          content: "",
          blocks: [],
          timestamp: 1,
          finalMarker: { status: "completed", source: "tool", result },
        }),
        selection,
      ).state,
    ).toBe("too_large");
  });

  it.each([
    { type: "text", text: 1 },
    { type: "review_findings", findings: {} },
    {
      type: "review_findings",
      findings: [{ severity: "urgent", message: "a" }],
    },
    {
      type: "review_findings",
      findings: [{ severity: "high", message: "a", line: 0 }],
    },
    { type: "review_findings", findings: [], emptyDiff: "true" },
    { type: "patch", summary: "ok", files: ["../secret"] },
    { type: "patch", summary: "ok", files: [], verification: 1 },
    { type: "verification", summary: "ok", passed: "yes" },
    { type: "verification", summary: "ok", passed: true, logs: [1] },
    {
      type: "verification",
      summary: "ok",
      passed: true,
      screenshots: ["/secret"],
    },
    { type: "other" },
  ])("rejects malformed final results before rendering: %j", (result) => {
    const selection: TranscriptBlockDetailRequest = {
      ...request,
      blockId: BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
      resource: { kind: "final-result", index: 0 },
    };
    const content = new TextEncoder().encode(
      JSON.stringify({ request: selection, state: "final_result", result }),
    );
    expect(() =>
      parseTranscriptBlockDetailResponse(content, selection),
    ).toThrow("payload_invalid");
  });

  it("rejects final results returned for other resources and mismatched identities", () => {
    const selection: TranscriptBlockDetailRequest = {
      ...request,
      blockId: BROWSER_GATEWAY_FINAL_RESULT_BLOCK_ID,
      resource: { kind: "final-result", index: 0 },
    };
    const content = (
      request: TranscriptBlockDetailRequest,
      state = "final_result",
    ) =>
      new TextEncoder().encode(
        JSON.stringify({
          request,
          state,
          result: { type: "text", text: "answer" },
          data: "a",
          mimeType: "image/png",
        }),
      );
    expect(() =>
      parseTranscriptBlockDetailResponse(content(request), request),
    ).toThrow("payload_invalid");
    expect(() =>
      parseTranscriptBlockDetailResponse(content(selection), {
        ...selection,
        messageId: "wrong",
      }),
    ).toThrow("identity_mismatch");
    expect(() =>
      parseTranscriptBlockDetailResponse(
        content(selection, "media"),
        selection,
      ),
    ).toThrow("payload_invalid");
  });

  it("rejects malformed work summaries before they reach the UI", () => {
    const summaryRequest: TranscriptBlockDetailRequest = {
      ...request,
      blockId: "work-summary",
      resource: { kind: "work-summary", index: 0 },
    };
    const payload = (hunks: unknown) =>
      new TextEncoder().encode(
        JSON.stringify({
          request: summaryRequest,
          state: "work_summary",
          summary: {
            version: 1,
            id: "s",
            capturedAt: 1,
            sinceSummary: {
              coverageNotes: [],
              files: [
                {
                  path: "a.ts",
                  absolutePath: "/repo/a.ts",
                  operation: "modified",
                  editCount: 1,
                  diskCheck: "matches",
                  segments: [{ added: 1, removed: 0, hunks }],
                },
              ],
            },
          },
        }),
      );
    expect(
      parseTranscriptBlockDetailResponse(
        payload([
          { oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ["+a"] },
        ]),
        summaryRequest,
      ).state,
    ).toBe("work_summary");
    expect(() =>
      parseTranscriptBlockDetailResponse(payload({}), summaryRequest),
    ).toThrow("relay_block_detail_payload_invalid");
    expect(() =>
      parseTranscriptBlockDetailResponse(
        payload([{ oldStart: 1, lines: [1] }]),
        summaryRequest,
      ),
    ).toThrow("relay_block_detail_payload_invalid");
  });
});
