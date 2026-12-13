import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentSession } from "../agent/AgentSession.js";
import type { EvalTrace } from "./evalModelClient.js";

let root: string;
const model = "synthetic-eval-model";
const messages = [{ role: "user" as const, content: "Test question" }];
const request = vi.fn<typeof fetch>();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "eval-client-"));
  writeFileSync(
    join(root, "AGENTS.md"),
    "Synthetic instruction, never log this.",
  );
  vi.stubGlobal("fetch", request.mockReset());
  vi.stubEnv("AGENTLINK_EVAL_TRANSPORT", "chat-completions");
  vi.stubEnv("AGENTLINK_EVAL_FAMILY", "anthropic");
  vi.stubEnv("AGENTLINK_EVAL_BASE_URL", "https://example.invalid/v1");
  vi.stubEnv("AGENTLINK_EVAL_API_KEY", "synthetic-secret");
  vi.stubEnv("AGENTLINK_EVAL_MODEL", model);
  vi.stubEnv("AGENTLINK_EVAL_RUNS", "2");
  vi.stubEnv("AGENTLINK_EVAL_PROMPT_PROFILE", "reasoning");
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

it.each(["compatibility", "reasoning"] as const)(
  "sends foreground %s instructions for Code, Ask and gated Architect",
  async (profile) => {
    vi.stubEnv("AGENTLINK_EVAL_PROMPT_PROFILE", profile);
    const { startEvalConversation } = await import("./evalModelClient.js");
    for (const mode of ["code", "ask", "architect"]) {
      const session = await AgentSession.createForLegacyCwd({
        cwd: root,
        mode,
        approveForMe: true,
        providerId: "anthropic",
        config: {
          model,
          maxTokens: 4096,
          thinkingBudget: 0,
          showThinking: false,
          autoCondense: true,
          autoCondenseThreshold: 0.9,
          composeEnabled: true,
          promptProfileOverrides: { [model]: profile },
        },
      });
      const anchor = session.modeInstructionAnchors.at(-1)!.blockText;
      if (mode === "architect")
        expect(anchor).toContain("Required Initial Plan Approval");
      if (mode === "code")
        expect(anchor.includes("Take the fastest safe path")).toBe(
          profile === "reasoning",
        );
      request.mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content: "ok" } }] }),
      );
      const trace: EvalTrace = { usage: [] };
      await startEvalConversation(mode, messages, trace, root);
      const body = JSON.parse(String(request.mock.calls.at(-1)![1]!.body));
      expect(body.messages[0]).toEqual({
        role: "system",
        content: session.systemPrompt,
      });
      expect(body.messages[1].content).toBe(`${anchor}\n\nTest question`);
      expect(trace.evidence).toMatchObject({
        mode,
        profile,
        profileSource: "exact-model-override",
        systemHash: digest(session.systemPrompt),
        modeHash: digest(anchor),
        toolsHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
      expect(trace.usage).toEqual([null]);
      expect(JSON.stringify(trace)).not.toMatch(
        /Synthetic instruction|synthetic-secret/,
      );
    }
  },
);

it("records each dispatch including a failed follow-up and keeps missing usage unknown", async () => {
  const { startEvalConversation, summarizeTrials } =
    await import("./evalModelClient.js");
  request.mockResolvedValueOnce(
    Response.json({
      choices: [
        {
          message: {
            tool_calls: [
              { id: "call", function: { name: "todo_write", arguments: "{}" } },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 20,
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: 10 },
      },
    }),
  );
  request.mockResolvedValueOnce(
    new Response("sensitive response body", { status: 503 }),
  );
  const trace: EvalTrace = { usage: [] };
  const turn = await startEvalConversation("code", messages, trace, root);
  await expect(turn.answer(["stub result"])).rejects.toThrow(/^HTTP 503$/);
  const summary = summarizeTrials(
    [{ id: "test", mode: "code" }],
    [{ ...trace, taskId: "test", run: 1, pass: false, error: "HTTP 503" }],
  );
  expect(summary.results[0]).toMatchObject({
    requestCount: 2,
    outcome: "infrastructure",
    usage: [
      {
        inputTokens: 20,
        outputTokens: 3,
        cacheReadTokens: 10,
        cacheCreationTokens: null,
      },
      null,
    ],
  });
  expect(summary.counts).toEqual({
    scheduled: 2,
    valid: 0,
    failed: 0,
    passed: 0,
    infrastructure: 1,
    missing: 1,
  });
  expect(summary.passRate).toBeNull();
});

it("captures the resolved Codex request and total input without double counting cache reads", async () => {
  vi.stubEnv("AGENTLINK_EVAL_TRANSPORT", "codex");
  vi.stubEnv("AGENTLINK_EVAL_MODEL", "gpt-6.3-astra");
  vi.stubEnv("AGENTLINK_EVAL_REASONING_EFFORT", "medium");
  const create = vi.fn(async function* (_body: unknown) {
    yield { type: "response.output_text.delta", delta: "ok" };
    yield {
      type: "response.done",
      response: {
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 75 },
          output_tokens: 8,
        },
      },
    };
  });
  vi.doMock("@agentlink/core/codex", async (original) => ({
    ...(await original<typeof import("@agentlink/core/codex")>()),
    createOpenAiResponsesClient: () => ({ responses: { create } }),
  }));
  try {
    const { startEvalConversation } = await import("./evalModelClient.js");
    const trace: EvalTrace = { usage: [] };
    await startEvalConversation("code", messages, trace, root);
    expect(request).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    const body = create.mock.calls[0]![0] as {
      instructions?: string;
      input: { type: string; role: string; content: { text: string }[] }[];
    };
    const instructions =
      body.instructions ??
      body.input.find(
        (item) => item.type === "message" && item.role === "developer",
      )!.content[0]!.text;
    expect(trace.evidence).toMatchObject({
      systemHash: digest(instructions),
      transport: "codex",
      reasoningEffort: "medium",
    });
    expect(JSON.stringify(body.input)).toContain("Take the fastest safe path");
    expect(trace.usage).toMatchObject([
      { inputTokens: 100, cacheReadTokens: 75, outputTokens: 8 },
    ]);
  } finally {
    vi.doUnmock("@agentlink/core/codex");
  }
});

it("pairs real probe reports offline, including valid model failures", async () => {
  vi.stubEnv("AGENTLINK_EVAL_REPORT_DIR", root);
  vi.stubEnv("AGENTLINK_EVAL_RUNS", "1");
  const { startEvalConversation, summarizeTrials, writeEvalReport } =
    await import("./evalModelClient.js");
  const task = { id: "known-file-read", mode: "code" };
  const paths: string[] = [];
  for (const pass of [true, false]) {
    request.mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: "ok" } }] }),
    );
    const trace: EvalTrace = { usage: [] };
    await startEvalConversation(task.mode, messages, trace, root);
    const summary = summarizeTrials(
      [task],
      [{ ...trace, taskId: task.id, run: 1, pass }],
    );
    paths.push(await writeEvalReport("routing", summary));
  }
  const pair = execFileSync(
    process.execPath,
    ["scripts/model-bench/bench.mjs", "compare-probes", ...paths],
    { encoding: "utf8" },
  );
  expect(JSON.parse(pair)).toMatchObject({
    eligible: true,
    before: { passed: 1 },
    after: { failed: 1 },
  });
});

it("rejects invalid configuration before dispatch", async () => {
  const { startEvalConversation, selectEvalTasks } =
    await import("./evalModelClient.js");
  for (const ids of [[], ["a", "missing"], ["a", "a"]])
    expect(() => selectEvalTasks([{ id: "a" }], ids)).toThrow();
  await expect(
    startEvalConversation("unknown", messages, { usage: [] }, root),
  ).rejects.toThrow("Unknown eval mode");
  vi.stubEnv("AGENTLINK_EVAL_PROMPT_PROFILE", "typo");
  vi.resetModules();
  await expect(import("./evalModelClient.js")).rejects.toThrow(
    "Invalid AGENTLINK_EVAL_PROMPT_PROFILE",
  );
  vi.stubEnv("AGENTLINK_EVAL_PROMPT_PROFILE", "reasoning");
  vi.stubEnv("AGENTLINK_EVAL_TRANSPORT", "typo");
  vi.resetModules();
  await expect(import("./evalModelClient.js")).rejects.toThrow(
    "Invalid AGENTLINK_EVAL_TRANSPORT",
  );
  expect(request).not.toHaveBeenCalled();
});
