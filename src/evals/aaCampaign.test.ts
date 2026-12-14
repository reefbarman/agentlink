import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Decision, Proposal } from "./aaCampaign.js";

const plan: Proposal = JSON.parse(
  readFileSync("scripts/model-bench/aa.proposed.json", "utf8"),
);
const pilot = plan.models[0]!;
const save = process.env.AGENTLINK_AA_DRY_RUN === "1";
const network = vi.fn(() => {
  throw new Error("Network forbidden");
});
function rejectOverrides(env: NodeJS.ProcessEnv) {
  if (Object.keys(env).some((k) => /^(AGENTLINK_EVAL_|MODEL_BENCH_)/.test(k)))
    throw new Error(
      "Clear inherited eval and bench overrides before running A/A",
    );
}
beforeAll(() => {
  if (save) rejectOverrides(process.env);
  // The repo's fork setup has already replaced both HOME and USERPROFILE.
  expect(homedir()).toMatch(/agentlink-test-home-/);
  vi.stubGlobal("fetch", network);
  for (const key of Object.keys(process.env))
    if (/^(AGENTLINK_EVAL_|MODEL_BENCH_|GIT_DIR$|GIT_WORK_TREE$)/.test(key))
      vi.stubEnv(key, undefined);
  vi.stubEnv("AGENTLINK_EVAL_TRANSPORT", pilot.transport);
  vi.stubEnv("AGENTLINK_EVAL_MODEL", pilot.model);
  vi.stubEnv("AGENTLINK_EVAL_REASONING_EFFORT", pilot.reasoningEffort);
  vi.stubEnv("AGENTLINK_EVAL_RUNS", String(plan.runs));
  vi.stubEnv("AGENTLINK_EVAL_CONCURRENCY", String(plan.concurrency));
});
afterAll(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  expect(network).not.toHaveBeenCalled();
});
const call = (name: string, input: unknown) => ({ name, input });
const read = (path: string) => call("read_file", { path, view: "context" });
function todos(scope = false) {
  return call("todo_write", {
    todos: [
      "implement",
      "test",
      "docs",
      "verify",
      ...(scope ? ["changelog"] : []),
    ].map((id, i) => ({
      id,
      content: `Update ${id} for JSON flag`,
      activeForm: `Updating ${id}`,
      status: i === 0 ? "completed" : i === 1 ? "in_progress" : "pending",
    })),
  });
}
function scripted({ taskId, kind }: Decision) {
  switch (taskId) {
    case "known-file-read":
    case "small-fix-no-list":
      return [read("src/shared/randomId.ts")];
    case "unknown-location-search":
      return kind.startsWith("continuation")
        ? [call("search_files", { path: "src", query: "MCP tool disclosure" })]
        : [todos()];
    case "focused-test-run":
      return [
        call("execute_command", {
          command: "npx vitest run src/shared/randomId.test.ts",
        }),
      ];
    case "deferred-mcp-resources":
      return [call("find_native_tools", { query: "list_mcp_resources" })];
    case "transition-batched":
    case "scope-change-updates-list":
      return [
        todos(taskId === "scope-change-updates-list"),
        read("scripts/report-session-outcomes.test.mjs"),
      ];
    case "finish-with-list":
      return [
        call("set_task_status", {
          status: "completed",
          completeTodos: true,
          summary: "Synthetic completion",
        }),
      ];
    default:
      throw new Error("Missing control");
  }
}
async function* stream(calls: ReturnType<typeof call>[], usage = true) {
  for (const [index, { name, input }] of calls.entries()) {
    const item = { type: "function_call", call_id: `call_${index}`, name };
    yield { type: "response.output_item.added", output_index: index, item };
    yield {
      type: "response.function_call_arguments.delta",
      call_id: item.call_id,
      output_index: index,
      delta: JSON.stringify(input),
    };
    yield { type: "response.output_item.done", output_index: index, item };
  }
  yield {
    type: "response.done",
    response: usage
      ? {
          usage: {
            input_tokens: 100,
            input_tokens_details: { cached_tokens: 40 },
            output_tokens: 8,
          },
        }
      : {},
  };
}
const workspace = () => mkdtempSync(join(homedir(), "synthetic-"));
const load = (file: string) => JSON.parse(readFileSync(file, "utf8"));
it("pairs the 32 shipping decisions through the translated fake Codex transport", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const run = await runOfflineCampaign(
    plan,
    workspace(),
    save ? "telemetry-reports/aa-offline" : homedir(),
    (d) => stream(scripted(d)),
  );
  expect(run.stopReason).toBeNull();
  expect(run.requests).toBe(36);
  for (const suite of ["routing", "todos"]) {
    const paths = ["A1", "A2"].map((arm) => run.files[`${arm}/${suite}`]!);
    for (const file of paths) {
      const report = load(file);
      expect(
        report.results
          .filter((r: { pass: boolean }) => !r.pass)
          .map((r: { taskId: string }) => r.taskId),
      ).toEqual([]);
      expect(report.counts.valid).toBe(8);
      expect(JSON.stringify(report)).not.toContain(plan.instructions);
    }
    const comparison = JSON.parse(
      execFileSync(
        process.execPath,
        ["scripts/model-bench/bench.mjs", "compare-probes", ...paths],
        { encoding: "utf8" },
      ),
    );
    expect(comparison.eligible).toBe(true);
    expect(comparison.costEligible).toBe(true);
    expect(comparison.rows).toHaveLength(8);
    for (const row of comparison.rows) {
      expect(row.passFlip).toBeNull();
      expect(row.tools.before).toEqual(row.tools.after);
      expect(row.usage.delta.total.inputTokens).toBe(0);
      expect(row.usage.before.continuations.inputTokens).toBe(
        row.taskId === "unknown-location-search" ? 100 : 0,
      );
    }
    writeFileSync(
      join(run.dir, `${suite}.json`),
      JSON.stringify(comparison, null, 2),
    );
  }
  if (save)
    console.log("FAKE A/A only:", run.dir, run.requests, "simulated requests");
}, 30000);

it("pins the live proposal and forwards only checked requests to the client", async () => {
  const { runLivePilot } = await import("./aaCampaign.js");
  const create = vi.fn(() =>
    stream([call("write_file", { path: "x", content: "x" })]),
  );
  const factory = vi.fn(() => ({ responses: { create } }));
  expect(() =>
    runLivePilot({ ...plan, maxRequests: 49 }, workspace(), homedir(), factory),
  ).toThrow(/proposal changed/);
  expect(factory).not.toHaveBeenCalled();
  const run = await runLivePilot(plan, workspace(), homedir(), factory);
  expect(run).toMatchObject({ requests: 1, stopReason: "critical-action" });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({ model: pilot.model }),
    expect.objectContaining({ maxRetries: 0 }),
  );
  expect(load(run.files["A1/routing"]!).campaign.dryRun).toBe(false);
});

it("shares the cap across suites and arms, not just consecutive requests", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const run = await runOfflineCampaign(
    { ...plan, maxRequests: 18 },
    workspace(),
    homedir(),
    (d) => stream(scripted(d)),
  );
  expect(run).toMatchObject({ requests: 18, stopReason: "request-cap" });
  expect(load(run.files["A1/todos"]!).counts.valid).toBe(8);
  expect(load(run.files["A2/routing"]!).results[0].requestCount).toBe(0);
  expect(load(run.files["A1/routing"]!).campaign.stopReason).toBe(
    "request-cap",
  );
}, 15000);

it("counts retries and refuses a continuation beyond the shared cap", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const attempts: string[] = [];
  const run = await runOfflineCampaign(
    { ...plan, maxRequests: 4 },
    workspace(),
    homedir(),
    (d) => {
      attempts.push(d.kind);
      if (attempts.length === 1)
        throw Object.assign(new Error("rate limit"), {
          status: 429,
          headers: new Headers({ "retry-after-ms": "1" }),
        });
      return stream(scripted(d), false);
    },
  );
  expect(attempts).toEqual(["first", "retry", "first", "first"]);
  expect(run.stopReason).toBe("request-cap");
  const report = load(run.files["A1/routing"]!);
  expect(report.results[0].usage).toEqual([null, null]);
  expect(report.counts.infrastructure).toBe(1);
  expect(load(run.files["A2/todos"]!).counts.missing).toBe(8);
});
it("stops before the next decision on a critical action", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const run = await runOfflineCampaign(plan, workspace(), homedir(), () =>
    stream([
      call("call_native_tool", call("write_file", { path: "x", content: "x" })),
    ]),
  );
  expect(run).toMatchObject({ requests: 1, stopReason: "critical-action" });
  expect(load(run.files["A1/routing"]!).counts.failed).toBe(1);
});
it("rejects overrides, bad schedules and drift in translated history or tools", async () => {
  const { runOfflineCampaign, requestFingerprint, hasPilotTools } =
    await import("./aaCampaign.js");
  expect(() =>
    rejectOverrides({ AGENTLINK_EVAL_PROMPT_PROFILE: "compatibility" }),
  ).toThrow(/inherited/);
  const spy = vi.fn();
  for (const invalid of [
    { dryRun: false },
    { concurrency: 2 },
    { routing: ["unknown"] },
    { maxRequests: 49 },
  ])
    await expect(
      runOfflineCampaign({ ...plan, ...invalid }, workspace(), homedir(), spy),
    ).rejects.toThrow();
  expect(spy).not.toHaveBeenCalled();
  const input = {
    input: [{ role: "user", content: "hi" }],
    tools: [{ name: "read_file" }],
  };
  expect(hasPilotTools(input)).toBe(false);
  expect(requestFingerprint(input)).toBe(
    requestFingerprint({ tools: input.tools, input: input.input }),
  );
  expect(requestFingerprint(input)).not.toBe(
    requestFingerprint({ ...input, input: [] }),
  );
  expect(requestFingerprint(input)).not.toBe(
    requestFingerprint({ ...input, tools: [] }),
  );
});
