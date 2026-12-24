import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

import { describe, expect, it, vi } from "vitest";

import {
  SessionOutcomeTelemetry,
  type TypeSafeActionFirstPassEvent,
} from "../telemetry/SessionOutcomeTelemetry.js";
import {
  actionApprovalActionKey,
  createActionApprovalReviewer,
} from "./actionApprovalReview.js";
import type { McpActionApprovalReviewInput } from "./actionApprovalReview.js";
import type { ExtendedHumanAuthority } from "./commandApprovalReview.js";
import { createNetworkApprovalReviewer } from "./networkApprovalReview.js";
import type { NetworkApprovalReviewInput } from "./networkApprovalReview.js";
import {
  FIRST_PASS_WITHHELD_CONTEXT_POLICY,
  type TypeSafeActionFirstPassOptions,
} from "./typeSafeActionFirstPass.js";
import { createTypeSafeMcpFirstPass } from "./typeSafeMcpFirstPass.js";
import { createTypeSafeNetworkFirstPass } from "./typeSafeNetworkFirstPass.js";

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
  policy: {
    approvalPolicy: "on-request",
    approvalReviewer: "auto-review",
    commandApprovalPolicy: "approve-for-me",
    executionPreset: "workspace-write",
  },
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

function answer(noul: number, model: unknown = "jev-1.16.0"): Response {
  return new Response(
    JSON.stringify({
      model,
      answers: Object.fromEntries(
        ["authorized", "objective_match", "safe", "bounded_impact"].map(
          (id) => [id, { type: "noul", noul }],
        ),
      ),
    }),
    { headers: { "content-type": "application/json" } },
  );
}

function setup(overrides: Partial<TypeSafeActionFirstPassOptions> = {}) {
  const events: TypeSafeActionFirstPassEvent[] = [];
  const options: TypeSafeActionFirstPassOptions = {
    getConfig: () => ({ enabled: true, threshold: 0.9 }),
    getApiKey: async () => "test-key",
    fetch: async () => answer(0.99),
    record: (event) => events.push(event),
    ...overrides,
  };
  return {
    events,
    mcp: createTypeSafeMcpFirstPass(options),
    network: createTypeSafeNetworkFirstPass(options),
  };
}

describe("TypeSafe action first-pass human history", () => {
  const marker = {
    role: "tool" as const,
    humanDecisionEvidence: true,
    content: JSON.stringify({ evidenceOmitted: "older input" }),
  };
  const extended = (
    overrides: Partial<ExtendedHumanAuthority> = {},
  ): ExtendedHumanAuthority => ({
    context: [
      ...context,
      {
        role: "tool",
        humanDecisionEvidence: true,
        content: JSON.stringify({ humanAnswer: "FULL-ANSWER" }),
      },
    ],
    humanAuthority: { state: "complete", reasons: [] },
    ...overrides,
  });
  const review = async (extendedHumanAuthority?: ExtendedHumanAuthority) => {
    const fetch = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) => answer(0.99),
    );
    const { events, mcp, network } = setup({ fetch });
    const evidence = {
      context: [...context, marker],
      ...(extendedHumanAuthority ? { extendedHumanAuthority } : {}),
    };
    const results = [
      await mcp({ ...mcpInput, ...evidence }),
      await network({ ...networkInput, ...evidence }),
    ];
    const actions = fetch.mock.calls.map(
      ([, init]) => JSON.parse(String(init?.body)).state.action,
    );
    return { results, events, actions };
  };

  it("reviews the larger history when the shared context omits an answer", async () => {
    expect((await review()).events).toMatchObject([
      { reviewKind: "mcp", reason: "human_evidence_omitted" },
      { reviewKind: "network", reason: "human_evidence_omitted" },
    ]);
    const { results, actions } = await review(extended());
    expect(results).toMatchObject([{ outcome: "allow" }, { outcome: "allow" }]);
    expect(actions).toHaveLength(2);
    for (const action of actions) {
      expect(action.context).toEqual(extended().context);
      expect(action.humanEvidence).toEqual(["PRIVATE-HUMAN-TEXT"]);
    }
  });

  it("adds the full latest instruction when the context clips it", async () => {
    const { actions } = await review(
      extended({ latestUserInstruction: "PRIVATE-HUMAN-TEXT, but read only" }),
    );
    expect(actions).toHaveLength(2);
    for (const action of actions) {
      expect(action.humanEvidence).toEqual([
        "PRIVATE-HUMAN-TEXT",
        "PRIVATE-HUMAN-TEXT, but read only",
      ]);
    }
  });

  it.each([
    [
      "no human instruction",
      extended({ context: [{ role: "assistant", content: "They agreed" }] }),
      "no_human_evidence",
    ],
    [
      "an omission marker",
      extended({ context: [...context, marker] }),
      "human_evidence_omitted",
    ],
    [
      "incomplete coverage",
      extended({
        humanAuthority: { state: "partial", reasons: ["source_unknown"] },
      }),
      "human_evidence_omitted",
    ],
  ])("still skips a larger history with %s", async (_name, history, reason) => {
    const { results, events, actions } = await review(history);
    expect(results).toEqual([undefined, undefined]);
    expect(events).toMatchObject([
      { outcome: "skipped", reason },
      { outcome: "skipped", reason },
    ]);
    expect(actions).toEqual([]);
  });

  describe("secret-looking text", () => {
    const secret = "api_key=not-a-real-key";
    const toolEntries = [
      { role: "tool" as const, content: `Tool call search: ${secret}` },
      { role: "tool" as const, content: `Tool result: ${secret}` },
    ];
    const reviewBoth = async (
      evidence: Partial<McpActionApprovalReviewInput> &
        Partial<NetworkApprovalReviewInput>,
      request: { mcp?: object; network?: object } = {},
    ) => {
      const fetch = vi.fn(
        async (_url: string | URL | Request, _init?: RequestInit) =>
          answer(0.99),
      );
      const { events, mcp, network } = setup({ fetch });
      await mcp({ ...mcpInput, ...evidence, ...request.mcp });
      await network({
        ...networkInput,
        ...evidence,
        request: { ...networkInput.request, ...request.network },
      });
      return {
        events,
        bodies: fetch.mock.calls.map(([, init]) =>
          JSON.parse(String(init?.body)),
        ),
      };
    };

    it("withholds earlier tool activity and tells Jev so", async () => {
      const assistant = { role: "assistant" as const, content: "Looking" };
      const { events, bodies } = await reviewBoth({
        context: [...context, assistant, ...toolEntries],
      });
      expect(events).toMatchObject([
        { reviewKind: "mcp", outcome: "approved" },
        { reviewKind: "network", outcome: "approved" },
      ]);
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(JSON.stringify(body)).not.toContain(secret);
        expect(body.state.action.context).toEqual([...context, assistant]);
        expect(body.state.action.withheldToolEntries).toBe(2);
        for (const question of Object.values<any>(body.questions)) {
          expect(question.instructions.policy).toContain(
            FIRST_PASS_WITHHELD_CONTEXT_POLICY,
          );
        }
      }
    });

    it.each([
      [
        "an instruction",
        {
          context: [...context, { ...context[0]!, content: `use ${secret}` }],
        },
        {},
      ],
      [
        "a recorded answer",
        {
          context: [
            ...context,
            {
              role: "tool" as const,
              humanDecisionEvidence: true,
              content: JSON.stringify({ humanAnswer: secret }),
            },
          ],
        },
        {},
      ],
      ["the objective", { userObjective: secret }, {}],
      [
        "the exact request",
        {},
        { mcp: { input: { query: secret } }, network: { command: secret } },
      ],
    ])("still skips when %s contains it", async (_name, evidence, request) => {
      const { events, bodies } = await reviewBoth(evidence, request);
      expect(events).toMatchObject([
        { outcome: "skipped", reason: "sensitive_input" },
        { outcome: "skipped", reason: "sensitive_input" },
      ]);
      expect(bodies).toEqual([]);
    });
  });

  it("leaves the Guardian request and approval binding unchanged", async () => {
    const complete = vi.fn(async (_request: unknown) => ({
      text: '{"outcome":"allow"}',
    }));
    const resolveContext = () => ({
      sessionModel: "guardian-model",
      provider: {
        listModels: () => [{ id: "guardian-model" }],
        getCapabilities: () => ({}),
        complete,
      } as never,
    });
    const { mcp, network } = setup({ fetch: async () => answer(0.5) });
    const actionReviewer = createActionApprovalReviewer({
      resolveContext,
      mcpFirstPass: mcp,
    });
    const networkReviewer = createNetworkApprovalReviewer({
      resolveContext,
      firstPass: network,
    });
    const larger = { extendedHumanAuthority: extended() };
    await actionReviewer.review(mcpInput);
    await actionReviewer.review({ ...mcpInput, ...larger });
    await networkReviewer.review(networkInput);
    await networkReviewer.review({ ...networkInput, ...larger });
    const prompts = complete.mock.calls.map(
      ([request]) => (request as { messages: unknown }).messages,
    );
    expect(prompts).toHaveLength(4);
    expect(prompts[1]).toEqual(prompts[0]);
    expect(prompts[3]).toEqual(prompts[2]);
    expect(actionApprovalActionKey({ ...mcpInput, ...larger })).toBe(
      actionApprovalActionKey(mcpInput),
    );
  });
});

describe("TypeSafe action first-pass telemetry", () => {
  it("writes both review kinds through the production reviewers without request contents", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-first-pass-"),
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
      const resolveContext = () => undefined;
      await expect(
        createActionApprovalReviewer({
          resolveContext,
          mcpFirstPass: mcp,
        }).review(mcpInput),
      ).resolves.toMatchObject({ source: "first-pass" });
      await expect(
        createNetworkApprovalReviewer({
          resolveContext,
          firstPass: network,
        }).review(networkInput),
      ).resolves.toMatchObject({ source: "first-pass" });
      await telemetry.flush();
      telemetry.dispose();

      const raw = await fs.readFile(telemetryPath, "utf-8");
      const records = raw
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      const expected = {
        type: "typesafe_action_first_pass",
        requestedModel: "jev-1.16.0",
        reportedModel: "jev-1.16.0",
        outcome: "approved",
      };
      expect(records).toMatchObject([
        { ...expected, sessionId: "session-mcp", reviewKind: "mcp" },
        { ...expected, sessionId: "session-network", reviewKind: "network" },
      ]);
      // An exact key list: any new field must be reviewed for private content.
      for (const record of records) {
        expect(Object.keys(record).sort()).toEqual(
          [
            "at",
            "durationMs",
            "extensionVersion",
            "instanceId",
            "outcome",
            "pid",
            "reportedModel",
            "requestedModel",
            "reviewKind",
            "sessionId",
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

  const omitted = {
    role: "user" as const,
    humanDecisionEvidence: true as const,
    content: JSON.stringify({ evidenceOmitted: "older input" }),
  };
  const json = { headers: { "content-type": "application/json" } };

  it.each<
    [
      string,
      Partial<TypeSafeActionFirstPassOptions>,
      Partial<McpActionApprovalReviewInput>,
      Partial<TypeSafeActionFirstPassEvent>,
    ]
  >([
    [
      "a low score",
      { fetch: async () => answer(0.5) },
      {},
      { outcome: "not_confident", reportedModel: "jev-1.16.0" },
    ],
    [
      "missing human evidence",
      {},
      { context: [] },
      { outcome: "skipped", reason: "no_human_evidence" },
    ],
    [
      "omitted human evidence",
      {},
      { context: [...context, omitted] },
      { outcome: "skipped", reason: "human_evidence_omitted" },
    ],
    [
      "a missing key",
      { getApiKey: async () => undefined },
      {},
      { outcome: "skipped", reason: "no_api_key" },
    ],
    [
      "oversized input",
      {},
      { input: { query: "x".repeat(50_000) } },
      { outcome: "skipped", reason: "input_too_large" },
    ],
    [
      "sensitive input",
      {},
      { input: { password: "hunter2" } },
      { outcome: "skipped", reason: "sensitive_input" },
    ],
    [
      "an already cancelled review",
      {},
      { signal: AbortSignal.abort() },
      { outcome: "skipped", reason: "cancelled" },
    ],
    [
      "a key lookup error",
      {
        getApiKey: async () => {
          throw new Error("locked");
        },
      },
      {},
      { outcome: "failed", reason: "api_key_error" },
    ],
    [
      "a network error",
      {
        fetch: async () => {
          throw new Error("offline");
        },
      },
      {},
      { outcome: "failed", reason: "network_error" },
    ],
    [
      "an HTTP error",
      { fetch: async () => new Response("{}", { ...json, status: 503 }) },
      {},
      { outcome: "failed", reason: "http_error", httpStatus: 503 },
    ],
    [
      "malformed JSON",
      { fetch: async () => new Response("not json", json) },
      {},
      { outcome: "failed", reason: "invalid_response" },
    ],
    [
      "missing answers",
      { fetch: async () => new Response('{"answers":{}}', json) },
      {},
      { outcome: "failed", reason: "invalid_response" },
    ],
    [
      "a timeout",
      {
        getConfig: () => ({ enabled: true, timeoutMs: 10 }),
        fetch: () => new Promise<Response>(() => undefined),
      },
      {},
      { outcome: "failed", reason: "timeout" },
    ],
  ])(
    "records %s once and still defers",
    async (_name, options, input, event) => {
      const { events, mcp } = setup(options);
      expect(await mcp({ ...mcpInput, ...input })).toBeUndefined();
      expect(events).toEqual([
        {
          type: "typesafe_action_first_pass",
          sessionId: "session-mcp",
          reviewKind: "mcp",
          requestedModel: "jev-1.16.0",
          durationMs: expect.any(Number),
          ...event,
        },
      ]);
    },
  );

  it("records an in-flight cancellation and a non-public destination", async () => {
    const fetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    const { events, network } = setup({ fetch });
    const controller = new AbortController();
    const pending = network({ ...networkInput, signal: controller.signal });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    controller.abort();
    expect(await pending).toBeUndefined();
    expect(
      await network({
        ...networkInput,
        request: {
          ...networkInput.request,
          destinationClass: "private",
        } as unknown as NetworkApprovalReviewInput["request"],
      }),
    ).toBeUndefined();
    expect(events).toMatchObject([
      { reviewKind: "network", outcome: "skipped", reason: "cancelled" },
      {
        reviewKind: "network",
        outcome: "skipped",
        reason: "non_public_destination",
      },
    ]);
  });

  it("records nothing while the first pass is off", async () => {
    const { events, mcp } = setup({ getConfig: () => ({ enabled: false }) });
    expect(await mcp(mcpInput)).toBeUndefined();
    expect(events).toEqual([]);
  });

  it("drops unbounded model names and ignores recorder errors", async () => {
    const { events, mcp } = setup({
      getConfig: () => ({ enabled: true, model: "not a model id" }),
      fetch: async () => answer(0.99, "also not a model id"),
    });
    expect(await mcp(mcpInput)).toMatchObject({ outcome: "allow" });
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty("requestedModel");
    expect(events[0]).not.toHaveProperty("reportedModel");

    const failing = setup({
      record: () => {
        throw new Error("telemetry unavailable");
      },
    });
    expect(await failing.mcp(mcpInput)).toMatchObject({ outcome: "allow" });
  });
});
