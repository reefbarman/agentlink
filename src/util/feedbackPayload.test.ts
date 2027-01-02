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

// Built here so that no scanner takes them for real ones.
const FAKE = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6";

describe("feedbackPayload", () => {
  it("sends the report's words, never raw tool data or where it came from", () => {
    const source = record({
      observed_impact: "  The user retried\n the request.  ",
      suspected_cause: "The queue is only in memory.",
      suggested_change: "Keep the queue across reloads.",
      workaround: "Sent it again.",
      observed_recurrence: "Twice today.",
      improvement_signal: "The message is still queued after a reload.",
      tool_params: "raw parameters",
      tool_result_summary: "raw output",
      workspace: "origin-project",
      session_id: "origin-session",
    });
    const payload = feedbackPayload(source);
    expect(payload).toEqual({
      id: ID,
      tool: "read_file",
      category: "bug",
      summary: `${FEEDBACK}\nThe user retried the request.`,
      detail: [
        FEEDBACK,
        "",
        "Impact: The user retried\n the request.",
        "Suspected cause (unverified): The queue is only in memory.",
        "Workaround: Sent it again.",
        "Seen: Twice today.",
        "Check after a fix: The message is still queued after a reload.",
      ].join("\n"),
      suggestion: "Keep the queue across reloads.",
      version: "1.0.0",
    });
    expect(JSON.stringify(payload)).not.toMatch(/raw|origin/);
  });

  it("keeps the paths, commands and settings a fix depends on", () => {
    const feedback =
      'On macOS, sandboxed commands have /Applications/Xcode.app/Contents/Developer/usr/bin as the FIRST PATH entry, so python3 resolves to Xcode\'s. With `[tools] python = "3.14"` in mise.toml, `mise run TASK` still gets 3.9.6.';
    const observed_impact =
      "A test task failed with SyntaxError. It nearly led to a misleading workaround in the project's AGENTS.md.";
    const suggested_change =
      "Put the Xcode folder after the user's PATH entries, but before /usr/bin.";
    expect(
      feedbackPayload(
        record({
          tool_name: "execute_command",
          feedback,
          observed_impact,
          suggested_change,
        }),
      ),
    ).toEqual({
      id: ID,
      tool: "execute_command",
      category: "bug",
      summary: `${feedback}\n${observed_impact}`,
      suggestion: suggested_change,
      version: "1.0.0",
    });
  });

  it.each([
    "See https://example.test/a?b=1 and mail me@example.test",
    "It failed with token: undefined and password is required",
    "Commit 0123456789abcdef0123456789abcdef01234567 broke it",
    '```json\n{ "path": "src/a.ts" }\n```\nand <b>markup</b>',
    "mysql -u root --user alice on db-prod:5432",
  ])("leaves %j as it is", (text) => {
    const payload = feedbackPayload(record({ feedback: text }));
    expect(payload?.detail ?? payload?.summary).toBe(text);
  });

  it.each([
    [`Ran curl with sk-proj-${FAKE} set`, "Ran curl with [removed] set"],
    [`GH_TOKEN=ghp_${FAKE} gh pr list`, "GH_TOKEN=[removed] gh pr list"],
    [`mcp__vendor__ghp_${FAKE}`, "mcp__vendor__[removed]"],
    [`Used github_pat_${FAKE}.`, "Used [removed]."],
    [`Used AKIA${"ABCD".repeat(4)} there`, "Used [removed] there"],
    [`Used eyJ${FAKE}.${FAKE}.${FAKE} there`, "Used [removed] there"],
    [`Authorization: Bearer ${FAKE}`, "Authorization: Bearer [removed]"],
    [
      "Cloned https://sam:hunter2@example.test/x",
      "Cloned https://sam:[removed]@example.test/x",
    ],
    [
      `It printed\n-----BEGIN OPENSSH ${"PRIVATE"} KEY-----\n${FAKE}\n-----END OPENSSH ${"PRIVATE"} KEY-----\nand stopped`,
      "It printed\n[removed]\nand stopped",
    ],
    [
      `It printed\n-----BEGIN ${"PRIVATE"} KEY-----\n${FAKE}`,
      "It printed\n[removed]",
    ],
  ])("takes only the credential out of every field of %j", (text, sent) => {
    const payload = feedbackPayload(
      record({
        feedback: text,
        observed_impact: text,
        suspected_cause: text,
        workaround: text,
        observed_recurrence: text,
        improvement_signal: text,
        suggested_change: text,
      }),
    )!;
    expect(payload.suggestion).toBe(sent);
    expect(payload.detail!.startsWith(`${sent}\n\nImpact: ${sent}\n`)).toBe(
      true,
    );
    expect(payload.summary.startsWith(sent.replace(/\s+/g, " "))).toBe(true);
    expect(JSON.stringify(payload)).not.toMatch(
      new RegExp(`${FAKE}|hunter2|ABCDABCD`),
    );
  });

  it("removes a credential before cutting, so that no part of it is left", () => {
    for (const length of [470, 480, 490, 3_980, 3_990]) {
      const payload = feedbackPayload(
        record({ feedback: `${"a ".repeat(length / 2)}ghp_${FAKE} and on` }),
      );
      expect(JSON.stringify(payload)).not.toContain("a1B2");
    }
  });

  it("keeps the impact when the feedback is too long to send whole", () => {
    const payload = feedbackPayload(
      record({
        feedback: "Please retry src/x again. ".repeat(400),
        observed_impact: "Work was lost.",
        suggested_change: "Try harder. ".repeat(400),
        extension_version: "dev build",
      }),
    )!;
    expect(payload.summary.length).toBeLessThanOrEqual(500);
    expect(payload.detail!.length).toBeLessThanOrEqual(4_000);
    expect(payload.detail!.length).toBeGreaterThan(3_900);
    expect(payload.detail).toMatch(
      /… \(shortened\)\n\nImpact: Work was lost\.$/,
    );
    expect(payload.suggestion!.length).toBeLessThanOrEqual(2_000);
    expect(payload).not.toHaveProperty("version");
  });

  it("does not split a surrogate pair where it cuts", () => {
    for (const pad of ["", "a"]) {
      const payload = feedbackPayload(
        record({ feedback: pad + "😀".repeat(3_000) }),
      )!;
      expect(`${payload.summary}${payload.detail}`).not.toMatch(/\p{Cs}/u);
    }
  });

  it("drops control and invisible characters", () => {
    expect(
      feedbackPayload(
        record({ feedback: "A ze\u200bro\u0000 width\ttab \uD800here" }),
      )?.detail,
    ).toBe("A zero width\ttab here");
  });

  it("handles long unusual text without slowing down", () => {
    const started = performance.now();
    for (const text of ["-eyJ", "//a:", "bearer ", "-----BEGIN ", "sk-"]) {
      feedbackPayload(record({ feedback: text.repeat(30_000) }));
    }
    // Quadratic work on these takes minutes.
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("sends the impact alone when that is all there is", () => {
    expect(
      feedbackPayload(record({ feedback: " ", observed_impact: "It hung." })),
    ).toMatchObject({ summary: "It hung." });
    expect(feedbackPayload(record({ feedback: " \t\n " }))).toBeUndefined();
  });

  it.each([
    "preview",
    "legacy_unverified",
    "invalid_capture",
    "unsupported_capture",
    undefined,
  ] as const)("does not send a report whose content is %s", (status) => {
    expect(
      feedbackPayload(
        record({ content_status: status as FeedbackRecord["content_status"] }),
      ),
    ).toBeUndefined();
  });

  it.each(["bug", "improvement", "feature_request"] as const)(
    "accepts category %s",
    (category) => {
      expect(
        feedbackPayload(record({ category, tool_name: "vscode.read_file-2" })),
      ).toMatchObject({ category, tool: "vscode.read_file-2" });
    },
  );

  it("maps a missing category to uncategorized and refuses an unknown one", () => {
    expect(feedbackPayload(record({ category: undefined }))?.category).toBe(
      "uncategorized",
    );
    for (const category of [null, "unknown", "uncategorized"]) {
      expect(
        feedbackPayload(
          record({ category: category as FeedbackRecord["category"] }),
        ),
      ).toBeUndefined();
    }
  });

  it.each([
    "legacy-deadbeef",
    "1e33de59-f831-1df7-abda-0c1f69d8a537",
    "1e33de59-f831-4df7-7bda-0c1f69d8a537",
    `${ID}\n`,
  ])("does not send invalid id %j", (id) => {
    expect(feedbackPayload(record({ id }))).toBeUndefined();
  });

  it.each([
    "",
    "a".repeat(65),
    "read file",
    "read_file\n",
    "https://internal.example",
    `ghp_${FAKE}`,
  ])("replaces tool name %j, which Assistant would refuse", (tool_name) => {
    expect(feedbackPayload(record({ tool_name }))?.tool).toBe("agentlink");
  });
});
