import type {
  CompleteRequest,
  ModelCapabilities,
  ModelInfo,
  ModelProvider,
  ProviderStreamEvent,
  StreamRequest,
} from "../agent/providers/types.js";
import {
  createNetworkApprovalReviewer,
  parseNetworkApprovalReviewResponse,
} from "./networkApprovalReview.js";
import { describe, expect, it, vi } from "vitest";

const capabilities: ModelCapabilities = {
  supportsThinking: false,
  supportsCaching: false,
  supportsImages: false,
  supportsToolUse: true,
  contextWindow: 100_000,
  maxOutputTokens: 4_096,
};

function makeProvider(response = '{"outcome":"allow"}') {
  const model = "guardian-model";
  const complete = vi.fn(async (_request: CompleteRequest) => ({
    text: response,
  }));
  const provider: ModelProvider = {
    id: "test",
    displayName: "Test",
    condenseModel: model,
    async isAuthenticated() {
      return true;
    },
    getCapabilities() {
      return capabilities;
    },
    listModels(): ModelInfo[] {
      return [
        {
          id: model,
          displayName: model,
          provider: "test",
          capabilities,
        },
      ];
    },
    listRoutableModelIds() {
      return [model];
    },
    // oxlint-disable-next-line require-yield
    async *stream(
      _request: StreamRequest,
    ): AsyncGenerator<ProviderStreamEvent> {
      return;
    },
    complete,
  };
  return { provider, model, complete };
}

function reviewInput(signal?: AbortSignal) {
  return {
    request: {
      requestId: "network-1",
      sessionId: "session-1",
      auditId: "audit-1",
      terminalId: "sandbox-1",
      commandId: "command-1",
      generation: 1,
      command: "npm view example version",
      cwd: "/workspace",
      reason: "Managed public network requested",
      host: "registry.npmjs.org",
      protocol: "https" as const,
      port: 443,
      address: "104.16.24.34",
      family: 4 as const,
      dnsAnswers: [
        { address: "104.16.24.34", family: 4 as const },
        { address: "104.16.25.34", family: 4 as const },
      ],
      destinationClass: "public" as const,
    },
    userObjective: "Check the package version",
    context: [{ role: "user" as const, content: "Check the package version" }],
    signal,
  };
}

describe("network approval response parser", () => {
  it("accepts compact allows with conservative defaults", () => {
    expect(parseNetworkApprovalReviewResponse('{"outcome":"allow"}')).toEqual({
      outcome: "allow",
      risk: "low",
      userAuthorization: "unknown",
      rationale: "Guardian allowed the destination",
      status: "reviewed",
    });
  });

  it.each([
    "not json",
    '{"outcome":"approve"}',
    '{"outcome":"allow","extra":true}',
    '{"outcome":"allow","risk_level":"severe"}',
  ])("fails closed for invalid output %s", (text) => {
    expect(parseNetworkApprovalReviewResponse(text)).toMatchObject({
      outcome: "deny",
      risk: "high",
      status: "invalid",
    });
  });

  it("shortens a long rationale without discarding the decision", () => {
    expect(
      parseNetworkApprovalReviewResponse(
        JSON.stringify({ outcome: "allow", rationale: "x".repeat(501) }),
      ),
    ).toMatchObject({
      outcome: "allow",
      status: "reviewed",
      rationale: `${"x".repeat(499)}…`,
    });
  });
});

describe("network approval reviewer", () => {
  it("forwards complete evidence to Jev before resolving a full Guardian provider", async () => {
    const input = reviewInput();
    const resolveContext = vi.fn(() => undefined);
    const firstPass = vi.fn(async () => ({
      outcome: "allow" as const,
      risk: "low" as const,
      userAuthorization: "high" as const,
      rationale: "Routine authorized public registry",
      model: "typesafe/jev-1.14.0",
      status: "reviewed" as const,
    }));
    const result = await createNetworkApprovalReviewer({
      resolveContext,
      firstPass,
    }).review(input);
    expect(firstPass).toHaveBeenCalledWith(
      expect.objectContaining({
        request: input.request,
        context: input.context,
        userObjective: input.userObjective,
        signal: expect.any(AbortSignal),
      }),
      expect.any(Function),
    );
    expect(resolveContext).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      outcome: "allow",
      model: "typesafe/jev-1.14.0",
      source: "first-pass",
    });
  });

  it.each(["uncertain", "failed", "risky"])(
    "uses full Guardian after a %s first pass",
    async (scenario) => {
      const { provider, model, complete } = makeProvider('{"outcome":"deny"}');
      const result = await createNetworkApprovalReviewer({
        resolveContext: () => ({ provider, sessionModel: model }),
        firstPass: async () => {
          if (scenario === "failed") throw new Error("offline");
          return scenario === "risky"
            ? {
                outcome: "allow",
                risk: "high",
                userAuthorization: "high",
                rationale: "Risky",
                model: "test",
                status: "reviewed",
              }
            : undefined;
        },
      }).review(reviewInput());
      expect(complete).toHaveBeenCalledOnce();
      expect(result).toMatchObject({
        outcome: "deny",
        model,
        source: "guardian",
      });
    },
  );

  it("reviews the exact retained destination and declares encrypted evidence limits", async () => {
    const { provider, model, complete } = makeProvider(
      '{"outcome":"allow","risk_level":"medium","user_authorization":"high","rationale":"Authorized package registry"}',
    );
    const reviewer = createNetworkApprovalReviewer({
      resolveContext: () => ({ provider, sessionModel: model }),
    });

    await expect(reviewer.review(reviewInput())).resolves.toEqual({
      outcome: "allow",
      risk: "medium",
      userAuthorization: "high",
      rationale: "Authorized package registry",
      model,
      status: "reviewed",
      source: "guardian",
    });
    const call = complete.mock.calls[0]?.[0];
    expect(call?.systemPrompt).toContain(
      "request paths, payloads, credentials, response bodies, and redirect targets are unknown",
    );
    expect(call?.systemPrompt).toContain(
      "Redirects and later sockets are reviewed independently",
    );
    expect(JSON.stringify(call?.messages)).toContain("registry.npmjs.org");
    expect(JSON.stringify(call?.messages)).toContain("104.16.25.34");
    expect(JSON.stringify(call?.messages)).not.toContain("audit-1");
  });

  it("retries malformed reviewer output before allowing", async () => {
    const { provider, model, complete } = makeProvider();
    complete
      .mockResolvedValueOnce({ text: "not json" })
      .mockResolvedValueOnce({ text: '{"outcome":"allow"}' });
    const reviewer = createNetworkApprovalReviewer({
      resolveContext: () => ({ provider, sessionModel: model }),
    });

    await expect(reviewer.review(reviewInput())).resolves.toMatchObject({
      outcome: "allow",
      status: "reviewed",
    });
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("retries a hung attempt before the shared deadline", async () => {
    vi.useFakeTimers();
    try {
      const { provider, model, complete } = makeProvider();
      complete.mockImplementation(() => new Promise(() => undefined));
      const reviewer = createNetworkApprovalReviewer({
        resolveContext: () => ({ provider, sessionModel: model }),
        timeoutMs: 1_000,
        attemptTimeoutMs: 400,
      });
      const pending = reviewer.review(reviewInput());

      await vi.advanceTimersByTimeAsync(500);
      expect(complete).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(500);

      await expect(pending).resolves.toMatchObject({
        outcome: "deny",
        status: "timed_out",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("denies when no routable reviewer is available", async () => {
    const { provider, model } = makeProvider();
    const reviewer = createNetworkApprovalReviewer({
      resolveContext: () => ({
        provider: { ...provider, listRoutableModelIds: () => [] },
        sessionModel: model,
      }),
    });

    await expect(reviewer.review(reviewInput())).resolves.toMatchObject({
      outcome: "deny",
      status: "unavailable",
    });
  });

  it("denies a cancelled live request without calling the provider", async () => {
    const { provider, model, complete } = makeProvider();
    const controller = new AbortController();
    controller.abort();
    const reviewer = createNetworkApprovalReviewer({
      resolveContext: () => ({ provider, sessionModel: model }),
    });

    await expect(
      reviewer.review(reviewInput(controller.signal)),
    ).resolves.toMatchObject({
      outcome: "deny",
      status: "cancelled",
    });
    expect(complete).not.toHaveBeenCalled();
  });
});
