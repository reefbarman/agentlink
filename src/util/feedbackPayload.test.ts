import { describe, expect, it } from "vitest";
import { feedbackPayload } from "./feedbackPayload";
import type { FeedbackRecord } from "./feedbackStore";

const ID = "1e33de59-f831-4df7-abda-0c1f69d8a537";
const FEEDBACK = "The queued message disappeared after reload.";

function record(overrides: Partial<FeedbackRecord> = {}): FeedbackRecord {
  return {
    id: ID,
    category: "bug",
    tool_name: "read_file",
    feedback: FEEDBACK,
    timestamp: "2026-12-01T00:00:00.000Z",
    extension_version: "1.0.0",
    global_index: 3,
    triaged: true,
    priority: "P2",
    content_status: "complete",
    ...overrides,
  };
}

function preview(
  truncated_fields: NonNullable<
    FeedbackRecord["content_capture"]
  >["truncated_fields"],
) {
  return record({
    content_status: "preview",
    content_capture: {
      version: 1,
      storage: "overflow",
      sha256: "unused",
      bytes: 5_000,
      truncated_fields,
    },
    observed_impact: "The user retried the request.",
  });
}

describe("feedbackPayload", () => {
  it("projects exactly the four outbound fields and keeps only safe feedback and impact", () => {
    const source = record({
      observed_impact: "  The user retried\n the request.  ",
      suspected_cause: "Private hypothesis",
      suggested_change: "Private plan",
      workaround: "Private workaround",
      observed_recurrence: "Private count",
      improvement_signal: "Private measurement",
      tool_params: "private parameters",
      tool_result_summary: "private output",
      workspace: "private-project",
      session_id: "private-session",
    });

    expect(feedbackPayload(source)).toEqual({
      id: ID,
      tool: "read_file",
      category: "bug",
      summary: `${FEEDBACK}\nThe user retried the request.`,
    });
    expect(source.tool_params).toBe("private parameters");
  });

  it.each(["bug", "improvement", "feature_request"] as const)(
    "accepts category %s",
    (category) => {
      expect(
        feedbackPayload(record({ category, tool_name: "vscode.read_file-2" })),
      ).toMatchObject({ category, tool: "vscode.read_file-2" });
    },
  );

  it.each([
    "legacy-deadbeef",
    "1e33de59-f831-1df7-abda-0c1f69d8a537",
    "1e33de59-f831-4df7-7bda-0c1f69d8a537",
    `${ID}\n`,
  ])("does not emit invalid id %j", (id) => {
    expect(feedbackPayload(record({ id }))).toBeUndefined();
  });

  it("maps a missing category to uncategorized", () => {
    expect(feedbackPayload(record({ category: undefined }))?.category).toBe(
      "uncategorized",
    );
  });

  it.each([null, "unknown", "uncategorized"])(
    "does not emit a record with explicitly invalid category %j",
    (category) => {
      expect(
        feedbackPayload(
          record({ category: category as FeedbackRecord["category"] }),
        ),
      ).toBeUndefined();
    },
  );

  it.each([
    "",
    "a".repeat(65),
    "read file",
    "read_file\n",
    "https://internal.example",
    "internal.example",
    "192.168.1.50",
    ".env",
    "sk-proj-testsecret",
    "mcp__vendor__ghp_fakecredential",
    "github_pat_example",
    "AKIA1234567890ABCDEF",
    "AbCdeF147fOoE58bAr1sT837",
    "eyJheader.payload.signature",
    ID,
    "private-session",
    "private-workspace",
  ])("replaces unsafe tool name %j with the fixed fallback", (tool_name) => {
    expect(
      feedbackPayload(
        record({
          tool_name,
          session_id: "private-session",
          workspace: "private-workspace",
        }),
      )?.tool,
    ).toBe("agentlink");
  });

  it.each([
    "The path is /Users/Example/Private Files/foo",
    "The path is C:\\Users\\Example\\Private Files\\foo",
    "The path is \\\\server\\share\\Private Files\\foo",
    "Try ./relative/file or ~/private/file",
    "Try a relative path src/engine or a bare filename private.env",
    "Open private.example in the browser",
    "Open https://example.test/?secret=hi or //example.test",
    "See the [details](private) in the output",
    "Send it to contact+dev@example.test",
    "The literal is ｃｏｎｔａｃｔ＠ｅｘａｍｐｌｅ．ｔｅｓｔ",
    "Open %68%74%74%70 somewhere",
    "Session 1e33de59-f831-7df7-abda-0c1f69d8a537 failed",
    "Session ID: ab12cd34",
    "Client secret is a private phrase",
    "Authorization: Basic ZXhhbXBsZQ==",
    "This was bearer short-token in the report.",
    "A secret-looking value was glpat-abc123",
    "gho_qwertyuiopasdfghjklzxcvbnm",
    "The SSH material was:\n-----BEGIN OPENSSH PRIVATE KEY-----\nprivate material\n-----END OPENSSH PRIVATE KEY-----",
    "```json\nsecret material here\n```",
    "~~~\nsecret material in unclosed fence",
    "<tool_result>raw output\nprivate material",
    '{"account":"unlabelled"}\nquoted continuation',
    "    indented code with private data",
    "Tool result: raw evidence",
    "Stack trace:\nframe with private content",
  ])(
    "omits a suspect line and any continuation from either text source: %j",
    (sensitive) => {
      expect(
        feedbackPayload(
          record({
            feedback: `${FEEDBACK}\n${sensitive}\nContinuation of private data.`,
            observed_impact: sensitive,
          }),
        )?.summary,
      ).toBe(FEEDBACK);
    },
  );

  it("omits echoed workspace names and session IDs even without a label", () => {
    expect(
      feedbackPayload(
        record({
          workspace: "/Users/user/Acme Assets",
          session_id: "9a8ba72c",
          feedback: `${FEEDBACK}\nIt happened in ACME ASSETS.`,
          observed_impact: "Could not resume 9a8ba72c.",
        }),
      )?.summary,
    ).toBe(FEEDBACK);
  });

  it.each([
    "",
    " \t\n ",
    "password: private",
    "The report concealed a ze\u200bro width token.",
    "Bad\u0000input",
    "Lone surrogate \uD800",
  ])("fails closed without safe feedback or impact: %j", (feedback) => {
    expect(
      feedbackPayload(record({ feedback, observed_impact: "secret: private" })),
    ).toBeUndefined();
    expect(
      feedbackPayload(
        record({ feedback, observed_impact: "Safe impact alone." }),
      )?.summary,
    ).toBe("Safe impact alone.");
  });

  it("does not reconstruct a redacted identifier when joining lines or fields", () => {
    const workspace = "Private Project";
    expect(
      feedbackPayload(
        record({ workspace, feedback: "Checked Private\nProject" }),
      ),
    ).toBeUndefined();
    expect(
      feedbackPayload(
        record({
          workspace,
          feedback: "Checked Private",
          observed_impact: "Project was blocked.",
        }),
      )?.summary,
    ).toBe("Checked Private");
  });

  it("withholds a pre-truncated source field even if its visible prefix looks safe", () => {
    expect(feedbackPayload(preview(["feedback"]))?.summary).toBe(
      "The user retried the request.",
    );
    expect(feedbackPayload(preview(["observed_impact"]))?.summary).toBe(
      FEEDBACK,
    );
    expect(feedbackPayload(preview(["tool_params"]))?.summary).toBe(
      `${FEEDBACK}\nThe user retried the request.`,
    );
    expect(
      feedbackPayload(record({ feedback: `${FEEDBACK} gh…(truncated)` })),
    ).toBeUndefined();
    expect(
      feedbackPayload(record({ content_status: "invalid_capture" })),
    ).toBeUndefined();
  });

  it("checks entire source lines before clipping, including redaction signals just past the cap", () => {
    const feedback = `${"The user retried. ".repeat(40)} https://private.example`;
    expect(feedbackPayload(record({ feedback }))).toBeUndefined();
    expect(
      feedbackPayload(record({ observed_impact: feedback }))?.summary,
    ).toBe(FEEDBACK);
  });

  it("does not scan unbounded input and handles long near matches", () => {
    expect(
      feedbackPayload(record({ feedback: "word ".repeat(30_000) })),
    ).toBeUndefined();
    const feedback = `${"token".repeat(25_000)}!`;
    expect(feedbackPayload(record({ feedback }))).toBeUndefined();
  });

  it("caps output at 500 UTF-16 units without splitting a surrogate pair", () => {
    const prefix = `${"a ".repeat(249)}a`;
    expect(
      feedbackPayload(record({ feedback: `${prefix}😀 and more.` }))?.summary,
    ).toBe(prefix);
    const feedback = "Please retry. ".repeat(50);
    expect(feedbackPayload(record({ feedback }))?.summary).toBe(
      feedback.slice(0, 500).trimEnd(),
    );
  });
});
