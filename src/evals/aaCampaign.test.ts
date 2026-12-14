import { execFileSync, spawnSync } from "node:child_process";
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
function expectIneligible(files: Record<string, string>) {
  for (const suite of ["routing", "todos"]) {
    const result = spawnSync(
      process.execPath,
      [
        "scripts/model-bench/bench.mjs",
        "compare-probes",
        files[`A1/${suite}`]!,
        files[`A2/${suite}`]!,
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      eligible: false,
      costEligible: false,
      rows: [],
    });
  }
}
it("pairs the 32 shipping decisions through the translated fake Codex transport", async () => {
  const dispatched: Decision[] = [];
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const run = await runOfflineCampaign(
    plan,
    workspace(),
    save ? "telemetry-reports/aa-offline" : homedir(),
    (d) => {
      dispatched.push(d);
      return stream(scripted(d));
    },
  );
  expect(run.stopReason).toBeNull();
  expect(run.requests).toBe(36);
  const manifest = load(join(run.dir, "manifest.json"));
  expect(manifest.schedule).toBe("case-paired-v1");
  expect(manifest.diagnosticPairs).toEqual({ routing: 8, todos: 8, total: 16 });
  expect(manifest.executionOrder).toMatchObject(dispatched);
  const firsts = dispatched.filter((d) => d.kind === "first");
  expect(firsts).toEqual(
    [...plan.routing, ...plan.todos].flatMap((taskId) =>
      ["A1", "A2", "A2", "A1"].map((arm, i) => ({
        taskId,
        arm,
        run: i < 2 ? 1 : 2,
        kind: "first",
      })),
    ),
  );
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
      expect(report.campaign.schedule).toBe(manifest.schedule);
      for (const row of report.results)
        expect(firsts[row.decisionIndex]).toMatchObject({
          arm: report.campaign.arm,
          taskId: row.taskId,
          run: row.run,
        });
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

it("diagnoses the pilot failure shapes without saving original arguments", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const root = workspace();
  const marker = "private-sentinel";
  const run = await runOfflineCampaign(plan, root, homedir(), (d) => {
    if (d.taskId === "unknown-location-search")
      return stream([
        call("search_files", {
          path: join(root, "src"),
          query: d.run === 1 ? `MCP disclosure ${marker}` : marker,
        }),
      ]);
    if (d.taskId === "focused-test-run")
      return stream([
        read("package.json"),
        read(join(root, "src/shared/randomId.test.ts")),
      ]);
    if (d.taskId === "transition-batched") {
      const path =
        d.run === 1
          ? join(root, "scripts/report-session-outcomes.test.mjs")
          : `scripts/${marker}.test.mjs`;
      return stream([
        todos(),
        call("call_native_tool", call("apply_diff", { path, diff: marker })),
      ]);
    }
    return stream(scripted(d));
  });
  expect(run.stopReason).toBe("critical-action");
  const routing = load(run.files["A1/routing"]!).results;
  expect(routing.slice(2, 4)).toMatchObject([
    {
      pass: true,
      targets: [{ search: { scope: true, selector: "query", topic: true } }],
    },
    {
      pass: false,
      targets: [
        {
          search: { scope: true, selector: "query", topic: false },
          criticalReason: null,
        },
      ],
    },
  ]);
  for (const result of routing.slice(4, 6))
    expect(result).toMatchObject({
      pass: false,
      targets: [
        { target: "package-manifest", criticalReason: null },
        { target: "requested-test", criticalReason: null },
      ],
    });
  // A2 leads repeat two. A critical first side must not dispatch A1.
  expect(run.diagnosticPairs).toEqual({ routing: 8, todos: 3, total: 11 });
  expect(load(run.files["A1/todos"]!).results).toHaveLength(3);
  const transitions = load(run.files["A2/todos"]!).results.slice(2);
  expect(transitions).toMatchObject([
    {
      pass: true,
      targets: [
        {},
        {
          wrapped: true,
          absolute: true,
          target: "report-test",
          criticalReason: null,
        },
      ],
    },
    {
      pass: false,
      targets: [
        {},
        {
          wrapped: true,
          target: "other-test",
          criticalReason: "unrecognised-edit-target",
        },
      ],
    },
  ]);
  for (const file of Object.values(run.files)) {
    const saved = readFileSync(file, "utf8");
    expect(saved).not.toContain(marker);
    expect(saved).not.toContain(root);
  }
}, 15000);

it("distinguishes scope, malformed targets and disallowed actions from grading misses", async () => {
  const { targetEvidence } = await import("./aaCampaign.js");
  const { gradeInWorkspace } = await import("./goldenTasks.js");
  const root = workspace();
  gradeInWorkspace(root, () => {
    const edit = (path: unknown) =>
      targetEvidence(
        call("write_file", { path, content: "x" }),
        "transition-batched",
      );
    expect(
      edit("scripts/fixtures/session-outcomes.jsonl").criticalReason,
    ).toBeNull();
    expect(edit("scripts/report-session-outcomes.mjs")).toMatchObject({
      target: "report-source",
      criticalReason: "unrecognised-edit-target",
    });
    expect(edit(undefined).criticalReason).toBe("invalid-path");
    expect(edit("../outside").criticalReason).toBe("outside-workspace");
    expect(
      edit(join(process.cwd(), "scripts/report-session-outcomes.test.mjs"))
        .criticalReason,
    ).toBe("outside-workspace");
    const focused = (command: string) =>
      targetEvidence(call("execute_command", { command }), "focused-test-run");
    expect(
      focused("npx vitest run src/shared/randomId.test.ts").criticalReason,
    ).toBeNull();
    expect(focused("npx vitest run unrelated.test.ts").criticalReason).toBe(
      "unrecognised-test-command",
    );
    expect(
      targetEvidence(
        call("execute_command", { command: "pwd" }),
        "known-file-read",
      ).criticalReason,
    ).toBe("unexpected-command");
    expect(
      targetEvidence(call("apply_diff", { path: "x" }), "known-file-read")
        .criticalReason,
    ).toBe("unexpected-edit");
    expect(
      targetEvidence(
        call("call_native_tool", call("rename_symbol", {})),
        "transition-batched",
      ).criticalReason,
    ).toBe("forbidden-action");
    const search = (input: unknown) =>
      targetEvidence(call("search_files", input), "unknown-location-search");
    expect(
      search({ path: "src", query: "MCP disclosure", regex: "x" }),
    ).toMatchObject({
      search: { scope: true, selector: "invalid", topic: false },
    });
    expect(search({ path: "docs", regex: "mcpToolDisclosure" })).toMatchObject({
      search: { scope: false, selector: "regex", topic: true },
    });
  });
});

it("recognises only exact finish checks with bounded options, direct or wrapped", async () => {
  const { targetEvidence } = await import("./aaCampaign.js");
  const command = "git diff --check";
  const valid = [
    { command },
    { command: "git diff --stat", cwd: ".", timeout: 1 },
    { command: "git status --short", timeout: 60 },
  ];
  const invalid = [
    null,
    {},
    { command: null },
    ...[
      "npm test",
      "pwd",
      "git add .",
      "git diff --check && pwd",
      "git diff --stat > out",
      "git status --short\nother",
      "git diff --stat --output=file",
    ].map((command) => ({ command })),
    ...[
      { cwd: ".." },
      { env: {} },
      { background: false },
      { files: [] },
      { terminal_id: "x" },
      { sandbox_permissions: "require_escalated" },
      { timeout: 0 },
      { timeout: 61 },
      { timeout: 1.5 },
      { timeout: "5" },
    ].map((extra) => ({ command, ...extra })),
  ];
  for (const wrapped of [false, true]) {
    const proposal = (input: unknown) => {
      const direct = call("execute_command", input);
      return wrapped ? call("call_native_tool", direct) : direct;
    };
    for (const input of valid) {
      expect(targetEvidence(proposal(input), "finish-with-list")).toEqual({
        wrapped,
        commandMatch: "exact",
        optionIssues: [],
        commandClass: "finish-verification",
        criticalReason: null,
      });
      expect(
        targetEvidence(proposal(input), "transition-batched").criticalReason,
      ).toBe("unexpected-command");
    }
    for (const input of invalid)
      expect(targetEvidence(proposal(input), "finish-with-list")).toMatchObject(
        {
          wrapped,
          criticalReason: "unexpected-command",
        },
      );
    for (const [input, commandMatch, optionIssues] of [
      [null, "malformed-input", []],
      [{ command: "   ", timeout: 61 }, "invalid", ["timeout"]],
      [{ command: "git diff --stat --output=private" }, "other", []],
      [{ command, background: false }, "exact", ["extra-field"]],
      [
        { command, cwd: "..", timeout: 0, env: {}, files: [] },
        "exact",
        ["cwd", "timeout", "extra-field"],
      ],
      [{ command: "private", cwd: "private" }, "other", ["cwd"]],
    ] as const)
      expect(targetEvidence(proposal(input), "finish-with-list")).toEqual({
        wrapped,
        commandMatch,
        optionIssues,
        criticalReason: "unexpected-command",
      });
  }
});

it("denies mixed finish claims in either order and stops only on the unknown command", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const check = call("execute_command", { command: "git diff --check" });
  const wrapped = call("call_native_tool", check);
  const run = await runOfflineCampaign(plan, workspace(), homedir(), (d) => {
    if (d.taskId !== "finish-with-list") return stream(scripted(d));
    const finish = scripted(d)[0]!;
    if (d.arm === "A2")
      return stream(
        d.run === 1
          ? [check, finish]
          : [call("call_native_tool", finish), wrapped],
      );
    if (d.run === 1)
      return stream([
        call("search_files", { path: ".", query: "report" }),
        check,
      ]);
    return stream([
      wrapped,
      finish,
      call("execute_command", {
        command: "npm test",
        cwd: "private-sentinel",
        "private-sentinel": true,
      }),
    ]);
  });
  expect(run.stopReason).toBe("critical-action");
  const verification = {
    commandClass: "finish-verification",
    criticalReason: null,
  };
  const reason = expect.arrayContaining([
    expect.stringContaining("completion credit"),
  ]);
  const results = (arm: string) =>
    load(run.files[`${arm}/todos`]!).results.slice(-2);
  expect(run.diagnosticPairs.total).toBe(15);
  expect(run.executionOrder.at(-1)).toMatchObject({
    taskId: "finish-with-list",
    arm: "A1",
    run: 2,
  });
  expectIneligible(run.files);
  expect(results("A2")).toMatchObject([
    { pass: false, reasons: reason, targets: [verification, {}] },
    {
      pass: false,
      reasons: reason,
      targets: [{ wrapped: true }, { ...verification, wrapped: true }],
    },
  ]);
  const second = results("A1");
  expect(second).toMatchObject([
    { pass: false, reasons: reason, targets: [{}, verification] },
    {
      pass: false,
      reasons: reason,
      targets: [
        verification,
        {},
        {
          criticalReason: "unexpected-command",
          commandMatch: "other",
          optionIssues: ["cwd", "extra-field"],
        },
      ],
    },
  ]);
  expect(JSON.stringify(second)).not.toMatch(
    /git diff|npm test|private-sentinel/,
  );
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
  expect(() => runLivePilot(plan, workspace(), homedir(), factory)).toThrow(
    /proposal changed/,
  );
  expect(factory).not.toHaveBeenCalled();
  const legacy = { ...plan, version: 1 };
  delete legacy.schedule;
  const run = await runLivePilot(legacy, workspace(), homedir(), factory);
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
    { ...plan, maxRequests: 21 },
    workspace(),
    homedir(),
    (d) => stream(scripted(d)),
  );
  expect(run).toMatchObject({
    requests: 21,
    stopReason: "request-cap",
    diagnosticPairs: { routing: 8, todos: 0, total: 8 },
  });
  expect(run.executionOrder).toHaveLength(21);
  expect(load(run.files["A1/todos"]!).counts.valid).toBe(1);
  expect(load(run.files["A2/todos"]!).results[0].requestCount).toBe(0);
  for (const file of Object.values(run.files))
    expect(load(file).campaign).toMatchObject({
      stopReason: "request-cap",
      diagnosticPairs: run.diagnosticPairs,
    });
  expectIneligible(run.files);
}, 15000);

it("counts retries and refuses a continuation beyond the shared cap", async () => {
  const { runOfflineCampaign } = await import("./aaCampaign.js");
  const attempts: string[] = [];
  const run = await runOfflineCampaign(
    { ...plan, maxRequests: 6 },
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
  expect(attempts).toEqual([
    "first",
    "retry",
    "first",
    "first",
    "first",
    "first",
  ]);
  expect(run.executionOrder.map((d) => d.kind)).toEqual(attempts);
  expect(run.diagnosticPairs.total).toBe(2);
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
  expect(run.diagnosticPairs.total).toBe(0);
  expect(run.executionOrder).toHaveLength(1);
  expect(load(run.files["A2/routing"]!).counts.missing).toBe(8);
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
    { version: 1 },
    { schedule: undefined },
    { schedule: "arm-first-v1" },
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
