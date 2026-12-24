import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import { describe, expect, it, vi } from "vitest";

import {
  SessionOutcomeTelemetry,
  type SessionOutcomeEvent,
} from "../telemetry/SessionOutcomeTelemetry.js";
import type {
  McpActionApprovalReviewInput,
  OutsideReadActionApprovalReviewInput,
} from "./actionApprovalReview.js";
import { createMcpNetworkReviewers } from "./mcpNetworkReviewers.js";
import type { NetworkApprovalReviewInput } from "./networkApprovalReview.js";

const policy = {
  approvalPolicy: "on-request",
  approvalReviewer: "auto-review",
  commandApprovalPolicy: "approve-for-me",
  executionPreset: "workspace-write",
} as const;

const context = [
  {
    role: "user" as const,
    content: "PRIVATE-HUMAN-TEXT",
    directUserInstruction: true as const,
  },
];

const mcpInput: McpActionApprovalReviewInput = {
  kind: "mcp",
  sessionId: "session-mcp",
  policy,
  userObjective: "PRIVATE-OBJECTIVE",
  context,
  serverName: "PRIVATE-SERVER",
  toolName: "PRIVATE-TOOL",
  definition: { description: "PRIVATE-DEFINITION", input_schema: {} },
  input: { query: "PRIVATE-ARGUMENT" },
};

const networkInput: NetworkApprovalReviewInput = {
  request: {
    requestId: "request",
    sessionId: "session-network",
    auditId: "audit",
    terminalId: "terminal",
    commandId: "command",
    generation: 1,
    command: "PRIVATE-COMMAND",
    cwd: "/PRIVATE-CWD",
    reason: "PRIVATE-REASON",
    host: "private-host.example",
    protocol: "https",
    port: 443,
    address: "104.16.24.34",
    family: 4,
    dnsAnswers: [{ address: "104.16.24.34", family: 4 }],
    destinationClass: "public",
  },
  userObjective: "PRIVATE-OBJECTIVE",
  context,
};

function setup(
  options: {
    enabled?: boolean;
    noul?: number;
    model?: string;
    routable?: boolean;
    complete?: (request: { signal?: AbortSignal }) => Promise<{ text: string }>;
    record?: (event: SessionOutcomeEvent) => void;
  } = {},
) {
  const events: SessionOutcomeEvent[] = [];
  const model = options.model ?? "guardian-model";
  const complete = vi.fn(
    options.complete ??
      (async () => ({
        text: '{"outcome":"deny","rationale":"PRIVATE-RATIONALE"}',
      })),
  );
  const reviewers = createMcpNetworkReviewers({
    resolveContext: () => ({
      sessionModel: model,
      provider: {
        listModels: () => (options.routable === false ? [] : [{ id: model }]),
        getCapabilities: () => ({}),
        complete,
      } as never,
    }),
    firstPass: {
      getConfig: () => ({ enabled: options.enabled ?? true }),
      getApiKey: async () => "test-key",
      fetch: async () =>
        new Response(
          JSON.stringify({
            model: "jev-1.16.0",
            answers: Object.fromEntries(
              ["authorized", "objective_match", "safe", "bounded_impact"].map(
                (id) => [id, { type: "noul", noul: options.noul ?? 0.5 }],
              ),
            ),
          }),
          { headers: { "content-type": "application/json" } },
        ),
    },
    record: options.record ?? ((event) => events.push(event)),
  });
  return {
    events,
    complete,
    guardianEvents: () =>
      events.filter((event) => event.type === "action_guardian_review"),
    mcp: (input: Partial<McpActionApprovalReviewInput> = {}) =>
      reviewers.actionApprovalReviewer.review({ ...mcpInput, ...input }),
    network: (input: Partial<NetworkApprovalReviewInput> = {}) =>
      reviewers.networkApprovalReviewer.review({ ...networkInput, ...input }),
    review: reviewers.actionApprovalReviewer.review,
  };
}

describe("Guardian review timing for MCP and network approvals", () => {
  it("writes both kinds after the first pass without request contents", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-guardian-timing-"),
    );
    try {
      const telemetryPath = path.join(directory, "events.jsonl");
      const telemetry = new SessionOutcomeTelemetry({
        telemetryPath,
        flushIntervalMs: 0,
      });
      const { mcp, network } = setup({
        record: (event) => telemetry.record(event),
      });
      await mcp();
      await network();
      await telemetry.flush();
      telemetry.dispose();

      const raw = await fs.readFile(telemetryPath, "utf-8");
      const records = raw
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const guardian = {
        type: "action_guardian_review",
        model: "guardian-model",
        status: "reviewed",
        outcome: "deny",
        firstPass: "not_confident",
      };
      expect(records).toMatchObject([
        { type: "typesafe_action_first_pass", reviewKind: "mcp" },
        { ...guardian, sessionId: "session-mcp", reviewKind: "mcp" },
        { type: "typesafe_action_first_pass", reviewKind: "network" },
        { ...guardian, sessionId: "session-network", reviewKind: "network" },
      ]);
      // An exact key list: any new field must be reviewed for private content.
      for (const record of [records[1]!, records[3]!]) {
        expect(Object.keys(record).sort()).toEqual(
          [
            "at",
            "durationMs",
            "extensionVersion",
            "firstPass",
            "instanceId",
            "model",
            "outcome",
            "pid",
            "reviewKind",
            "sessionId",
            "status",
            "type",
            "version",
          ].sort(),
        );
      }
      expect(raw).not.toMatch(/private|104\.16|test-key/i);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("times only the Guardian, including its retries", async () => {
    vi.useFakeTimers();
    try {
      let attempts = 0;
      const { guardianEvents, mcp, network } = setup({
        complete: async () => {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          attempts += 1;
          return { text: attempts % 2 ? "not json" : '{"outcome":"allow"}' };
        },
      });
      const reviews = (async () => [await mcp(), await network()])();
      await vi.runAllTimersAsync();
      expect(await reviews).toMatchObject([
        { source: "guardian", result: { outcome: "allow" } },
        { source: "guardian", outcome: "allow" },
      ]);
      // Two one-second attempts and the 100ms retry delay between them.
      expect(guardianEvents()).toMatchObject([
        { reviewKind: "mcp", durationMs: 2_100 },
        { reviewKind: "network", durationMs: 2_100 },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("records no Guardian review when the first pass approves", async () => {
    const { events, complete, mcp, network } = setup({ noul: 0.99 });
    await mcp();
    await network();
    expect(complete).not.toHaveBeenCalled();
    expect(events).toMatchObject([
      { type: "typesafe_action_first_pass", outcome: "approved" },
      { type: "typesafe_action_first_pass", outcome: "approved" },
    ]);
  });

  it("separates a first pass that is off from one that was skipped", async () => {
    const off = setup({ enabled: false });
    await off.mcp();
    await off.network();
    expect(off.events).toMatchObject([
      { type: "action_guardian_review", firstPass: "not_run" },
      { type: "action_guardian_review", firstPass: "not_run" },
    ]);

    const skipped = setup();
    await skipped.mcp({ context: [] });
    await skipped.network({ context: [] });
    expect(skipped.guardianEvents()).toMatchObject([
      { firstPass: "skipped" },
      { firstPass: "skipped" },
    ]);
  });

  it("records an unfinished review without a decision", async () => {
    const unavailable = setup({ routable: false });
    await unavailable.mcp();
    await unavailable.network();

    const controller = new AbortController();
    const cancelled = setup({
      complete: async () => {
        controller.abort();
        return new Promise(() => undefined);
      },
    });
    await cancelled.network({ signal: controller.signal });

    const events = [
      ...unavailable.guardianEvents(),
      ...cancelled.guardianEvents(),
    ];
    expect(events).toMatchObject([
      { status: "unavailable" },
      { status: "unavailable" },
      { status: "cancelled" },
    ]);
    for (const event of events) expect(event).not.toHaveProperty("outcome");
  });

  it("ignores outside-path reviews", async () => {
    const { events, complete, review } = setup();
    await review({
      kind: "outside-read",
      sessionId: "session-read",
      policy,
      requestingTool: "read_file",
      target: { status: "resolved", canonicalPath: "/tmp/example.txt" },
      operation: {
        kind: "read-file",
        includeSymbols: false,
        autoFollowSuggestion: false,
      },
    } satisfies OutsideReadActionApprovalReviewInput);
    expect(complete).toHaveBeenCalledOnce();
    expect(events).toEqual([]);
  });

  it("drops unbounded model names and ignores recorder errors", async () => {
    const odd = setup({ model: "not a model id" });
    await odd.mcp();
    expect(odd.guardianEvents()).toHaveLength(1);
    expect(odd.guardianEvents()[0]).not.toHaveProperty("model");

    const failing = setup({
      record: () => {
        throw new Error("telemetry unavailable");
      },
    });
    expect(await failing.mcp()).toMatchObject({
      source: "guardian",
      result: { status: "reviewed", outcome: "deny" },
    });
    expect(await failing.network()).toMatchObject({
      source: "guardian",
      status: "reviewed",
      outcome: "deny",
    });
  });
});
