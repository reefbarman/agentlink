import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareProbeReports, inspectProbeReport } from "./probeComparison.mjs";
import { renderHtml, renderMarkdown, summarizeRouting } from "./report.mjs";

function probeReport(kind = "routing") {
  const tasks =
    kind === "routing"
      ? [
          ["known-file-read", "code"],
          ["unknown-location-search", "ask"],
        ]
      : [
          ["small-fix-no-list", "code"],
          ["question-no-list", "ask"],
        ];
  return {
    schemaVersion: 3,
    kind,
    label: "Example model",
    model: "example-model",
    family: "openai",
    transport: "codex",
    reasoningEffort: "medium",
    promptProfile: "reasoning",
    variant: "shipping",
    harnessRevision: "012abc",
    suiteHash: "0".repeat(64),
    taskIds: tasks.map(([id]) => id),
    taskModes: Object.fromEntries(tasks),
    runs: 2,
    counts: {
      scheduled: 4,
      valid: 4,
      passed: 2,
      failed: 2,
      missing: 0,
      infrastructure: 0,
    },
    results: tasks.flatMap(([taskId, mode]) =>
      [1, 2].map((run) => ({
        taskId,
        run,
        pass: run === 1,
        outcome: run === 1 ? "passed" : "failed",
        evidence: {
          mode,
          effectiveModel: "example-model",
          transport: "codex",
          reasoningEffort: "medium",
          profile: "reasoning",
          profileSource: "exact-model-override",
          systemHash: "a".repeat(64),
          modeHash: (mode === "code" ? "b" : "c").repeat(64),
          toolsHash: "d".repeat(64),
        },
        requestCount: 1,
        usage: [null],
      })),
    ),
  };
}

for (const kind of ["routing", "todos"]) {
  test(`${kind}: pairs complete reports by task/run, not order or grade`, () => {
    const before = probeReport(kind);
    const after = probeReport(kind);
    after.results.reverse();
    for (const result of after.results) {
      result.pass = false;
      result.outcome = "failed";
      result.usage = [
        {
          inputTokens: 10,
          outputTokens: 0,
          cacheReadTokens: null,
          cacheCreationTokens: null,
        },
      ];
    }
    Object.assign(after.counts, { passed: 0, failed: 4 });
    assert.deepEqual(compareProbeReports(before, after), {
      eligible: true,
      issues: [],
      before: before.counts,
      after: after.counts,
    });
  });
}

test("allows a declared prompt variant or profile change, but requires it to render", () => {
  const before = probeReport();
  const after = probeReport();
  after.variant = "shorter";
  assert.match(
    compareProbeReports(before, after).issues.join("\n"),
    /did not change the prompt hashes/,
  );
  for (const { evidence } of after.results)
    evidence.systemHash = "f".repeat(64);
  assert.equal(compareProbeReports(before, after).eligible, true);
  after.variant = before.variant;
  assert.match(
    compareProbeReports(before, after).issues.join("\n"),
    /differs without a variant or profile change/,
  );
  after.promptProfile = "compatibility";
  for (const { evidence } of after.results)
    evidence.profile = after.promptProfile;
  assert.equal(compareProbeReports(before, after).eligible, true);
});

const invalidCases = [
  [
    "a legacy report",
    (r) => {
      r.schemaVersion = 2;
    },
    /schemaVersion 3/,
  ],
  [
    "empty task selection",
    (r) => {
      r.taskIds = [];
      r.results = [];
    },
    /non-empty list/,
  ],
  [
    "unknown task ID",
    (r) => {
      r.taskIds[0] = "typo";
    },
    /Unknown task ID/,
  ],
  [
    "duplicate task ID",
    (r) => {
      r.taskIds[1] = r.taskIds[0];
    },
    /Duplicate task ID/,
  ],
  [
    "invalid profile",
    (r) => {
      r.promptProfile = "typo";
    },
    /Invalid promptProfile/,
  ],
  [
    "wrong mode",
    (r) => {
      r.results[0].evidence.mode = "ask";
    },
    /invalid mode/,
  ],
  [
    "wrong profile",
    (r) => {
      r.results[0].evidence.profile = "compatibility";
    },
    /invalid mode, profile/,
  ],
  [
    "missing hash",
    (r) => {
      delete r.results[0].evidence.modeHash;
    },
    /hashes/,
  ],
  [
    "unreported usage",
    (r) => {
      delete r.results[0].usage;
    },
    /requestCount or usage/,
  ],
  [
    "skipped provider",
    (r) => {
      r.skipped = true;
    },
    /Provider was skipped/,
  ],
  [
    "missing result",
    (r) => {
      r.results.pop();
    },
    /Incomplete coverage: 3\/4 valid, 1 missing/,
  ],
  [
    "duplicate result",
    (r) => {
      r.results[3] = r.results[2];
    },
    /Duplicate result/,
  ],
  [
    "invalid run number",
    (r) => {
      r.results[0].run = 0;
    },
    /Unscheduled result/,
  ],
  [
    "invalid outcome",
    (r) => {
      r.results[0].pass = false;
    },
    /Invalid outcome/,
  ],
  [
    "drift between repeats",
    (r) => {
      r.results[0].evidence.systemHash = "f".repeat(64);
    },
    /Evidence changed between repeats/,
  ],
  [
    "forged counts",
    (r) => {
      r.counts.valid++;
    },
    /counts do not match/,
  ],
  [
    "different suite revision",
    (r) => {
      r.suiteHash = "1".repeat(64);
    },
    /differ in suiteHash/,
  ],
  [
    "different task order",
    (r) => {
      r.taskIds.reverse();
    },
    /ordered taskIds/,
  ],
  [
    "different model",
    (r) => {
      r.model = "other";
    },
    /differ in model/,
  ],
  [
    "different effective model",
    (r) => {
      for (const { evidence } of r.results) evidence.effectiveModel = "other";
    },
    /Effective model differs/,
  ],
  [
    "different transport",
    (r) => {
      r.transport = "chat-completions";
      r.reasoningEffort = null;
      for (const { evidence } of r.results) {
        evidence.transport = r.transport;
        evidence.reasoningEffort = null;
      }
    },
    /differ in transport/,
  ],
  [
    "different effort",
    (r) => {
      r.reasoningEffort = "low";
      for (const { evidence } of r.results) evidence.reasoningEffort = "low";
    },
    /differ in reasoningEffort/,
  ],
  [
    "different tools",
    (r) => {
      for (const { evidence } of r.results) evidence.toolsHash = "e".repeat(64);
    },
    /Tool catalog differs/,
  ],
];

test("rejects invalid or mismatched pairs", () => {
  const before = probeReport();
  for (const [name, mutate, issue] of invalidCases) {
    const after = probeReport();
    mutate(after);
    const result = compareProbeReports(before, after);
    assert.equal(result.eligible, false, name);
    assert.match(result.issues.join("\n"), issue, name);
  }
  assert.match(
    compareProbeReports(before, probeReport("todos")).issues.join("\n"),
    /differ in kind/,
  );
});

test("keeps incomplete coverage visible without treating infrastructure as a model failure", () => {
  const complete = probeReport();
  const partial = probeReport();
  partial.variant = "candidate";
  const [{ taskId, run }] = partial.results;
  partial.results = [
    {
      taskId,
      run,
      outcome: "infrastructure",
      pass: false,
      error: "HTTP 500",
      requestCount: 1,
      usage: [null],
    },
  ];
  partial.counts = {
    scheduled: 4,
    valid: 0,
    passed: 0,
    failed: 0,
    missing: 3,
    infrastructure: 1,
  };
  const validation = inspectProbeReport(partial);
  assert.deepEqual(validation.counts, partial.counts);
  assert.equal(compareProbeReports(complete, partial).eligible, false);
  const routing = summarizeRouting([complete, partial], "routing");
  assert.equal(routing.rows.length, 2);
  assert.equal(routing.rows[0].comparisonEligible, true);
  assert.equal(routing.rows[1].comparisonEligible, false);
  assert.equal(routing.rows[1].passRate, null);
  assert.equal(
    routing.taskRows.at(-1).coverage,
    "0/2 valid, 2 missing, 0 infrastructure",
  );
  const report = { generatedAt: "now", routing, endToEnd: [], charts: [] };
  for (const render of [renderMarkdown, renderHtml]) {
    const output = render(report);
    assert.match(output, /Comparison eligibility/);
    assert.match(output, /Eligible to pair/);
    assert.match(output, /Ineligible/);
    assert.match(output, /0\/4 valid, 3 missing, 1 infrastructure/);
  }
});

test("compare-probes CLI returns validation and a nonzero code for ineligible pairs or missing inputs", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-probes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bench = fileURLToPath(new URL("./bench.mjs", import.meta.url));
  const compare = (...files) =>
    spawnSync(process.execPath, [bench, "compare-probes", ...files], {
      cwd: dir,
      encoding: "utf8",
    });
  const before = probeReport();
  fs.writeFileSync(path.join(dir, "before.json"), JSON.stringify(before));
  fs.writeFileSync(path.join(dir, "after.json"), JSON.stringify(before));
  let result = compare("before.json", "after.json");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).eligible, true);
  before.schemaVersion = 2;
  fs.writeFileSync(path.join(dir, "after.json"), JSON.stringify(before));
  result = compare("before.json", "after.json");
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stdout).eligible, false);
  assert.equal(compare("before.json", "missing.json").status, 1);
  assert.match(
    compare("before.json", "./before.json").stderr,
    /distinct probe report files/,
  );
  assert.equal(compare("before.json").status, 1);
});
