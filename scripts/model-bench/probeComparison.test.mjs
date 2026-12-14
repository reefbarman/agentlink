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
    const comparison = compareProbeReports(before, after);
    assert.equal(comparison.eligible, true);
    assert.deepEqual(comparison.issues, []);
    assert.deepEqual(comparison.before, before.counts);
    assert.deepEqual(comparison.after, after.counts);
    assert.deepEqual(
      comparison.rows.map(({ taskId, run, passFlip }) => [
        taskId,
        run,
        passFlip,
      ]),
      before.taskIds.flatMap((taskId) => [
        [taskId, 1, "pass-to-fail"],
        [taskId, 2, null],
      ]),
    );
    assert.deepEqual(comparison.rows[0].usage.delta.first, tokenUsage(null));
    assert.equal(comparison.costEligible, false);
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

function tokenUsage(
  inputTokens,
  outputTokens = inputTokens,
  cacheReadTokens = inputTokens,
  cacheCreationTokens = inputTokens,
) {
  return { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens };
}

function setRequests(
  result,
  requestKinds,
  usage = requestKinds.map(() => tokenUsage(0)),
) {
  Object.assign(result, { requestKinds, usage, requestCount: usage.length });
}

function campaignReport(arm) {
  const report = probeReport();
  report.campaign = {
    id: "08a5902f-22ae-48e1-a1a5-97a2396a0906",
    arm,
    manifestHash: "f".repeat(64),
    dryRun: true,
    stopReason: null,
  };
  for (const result of report.results) {
    result.evidence.requestHash = (
      result.evidence.mode === "code" ? "1" : "2"
    ).repeat(64);
    result.tools = [];
    result.followUp = false;
    setRequests(result, ["first"]);
  }
  return report;
}

test("reports campaign pass flips, tool use and per-request-kind usage deltas", () => {
  const before = campaignReport("A1");
  const after = campaignReport("A2");
  Object.assign(before.results[0], { tools: ["read_file"] });
  Object.assign(after.results[0], {
    pass: false,
    outcome: "failed",
    tools: ["todo_write", "list_files"],
    followUp: true,
  });
  Object.assign(after.results[1], { pass: true, outcome: "passed" });
  setRequests(
    before.results[0],
    ["first", "retry"],
    [tokenUsage(20, 4, 10, 0), tokenUsage(9, 0, 0, 0)],
  );
  setRequests(
    after.results[0],
    ["first", "continuation", "continuation-retry", "continuation"],
    [
      tokenUsage(18, 5, 6, 2),
      tokenUsage(7, 1, 0, 0),
      tokenUsage(3, 0, 0, 0),
      tokenUsage(1, 1, 0, 0),
    ],
  );
  after.results.reverse();

  const comparison = compareProbeReports(before, after);
  assert.equal(comparison.eligible, true);
  assert.equal(comparison.costEligible, true);
  assert.equal(comparison.rows[1].passFlip, "fail-to-pass");
  assert.equal(comparison.rows[2].passFlip, null);
  assert.deepEqual(comparison.rows[0], {
    taskId: before.taskIds[0],
    run: 1,
    pass: { before: true, after: false },
    passFlip: "pass-to-fail",
    tools: { before: ["read_file"], after: ["todo_write", "list_files"] },
    followUp: { before: false, after: true },
    requests: { before: 2, after: 4, delta: 2 },
    usage: {
      before: {
        total: tokenUsage(29, 4, 10, 0),
        first: tokenUsage(20, 4, 10, 0),
        retries: tokenUsage(9, 0, 0, 0),
        continuations: tokenUsage(0),
        unclassified: tokenUsage(0),
      },
      after: {
        total: tokenUsage(29, 7, 6, 2),
        first: tokenUsage(18, 5, 6, 2),
        retries: tokenUsage(0),
        continuations: tokenUsage(11, 2, 0, 0),
        unclassified: tokenUsage(0),
      },
      delta: {
        total: tokenUsage(0, 3, -4, 2),
        first: tokenUsage(-2, 1, -4, 2),
        retries: tokenUsage(-9, 0, 0, 0),
        continuations: tokenUsage(11, 2, 0, 0),
        unclassified: tokenUsage(0),
      },
    },
  });
  assert.deepEqual(comparison.usageCoverage, {
    before: { requests: 5, completeRequests: 5, known: tokenUsage(5) },
    after: { requests: 7, completeRequests: 7, known: tokenUsage(7) },
  });
});

test("missing usage stays unknown without disqualifying campaign behaviour", () => {
  const before = campaignReport("A1");
  const after = campaignReport("A2");
  setRequests(
    after.results[0],
    ["first", "retry", "continuation"],
    [tokenUsage(9, 0, null, 0), null, tokenUsage(3, 1, 0, 0)],
  );
  const comparison = compareProbeReports(before, after);
  assert.equal(comparison.eligible, true);
  assert.equal(comparison.costEligible, false);
  assert.deepEqual(
    comparison.rows[0].usage.delta.first,
    tokenUsage(9, 0, null, 0),
  );
  assert.deepEqual(comparison.rows[0].usage.delta.retries, tokenUsage(null));
  assert.deepEqual(
    comparison.rows[0].usage.delta.continuations,
    tokenUsage(3, 1, 0, 0),
  );
  assert.deepEqual(comparison.rows[0].usage.delta.total, tokenUsage(null));
  assert.deepEqual(comparison.usageCoverage.after, {
    requests: 6,
    completeRequests: 4,
    known: tokenUsage(5, 5, 4, 5),
  });
});

test("v3 without requestKinds does not guess whether later requests were continuations", () => {
  const before = probeReport();
  const after = probeReport();
  Object.assign(after.results[0], {
    requestCount: 2,
    usage: [tokenUsage(0), tokenUsage(2)],
  });
  const comparison = compareProbeReports(before, after);
  assert.equal(comparison.eligible, true);
  assert.deepEqual(comparison.rows[0].usage.after, {
    total: tokenUsage(2),
    first: tokenUsage(0),
    retries: tokenUsage(null),
    continuations: tokenUsage(null),
    unclassified: tokenUsage(2),
  });
});

test("campaign comparisons reject incomplete schedules, metadata drift and invalid request evidence", () => {
  const before = campaignReport("A1");
  for (const [name, mutate, issue] of [
    ["missing campaign", (r) => delete r.campaign, /Both compared reports/],
    [
      "null campaign",
      (r) => {
        r.campaign = null;
      },
      /campaign must be an object/,
    ],
    [
      "invalid ID",
      (r) => {
        r.campaign.id = "campaign";
      },
      /expected UUID/,
    ],
    [
      "different ID",
      (r) => {
        r.campaign.id = "08a5902f-22ae-48e1-a1a5-97a2396a0907";
      },
      /differ in id/,
    ],
    [
      "wrong arm",
      (r) => {
        r.campaign.arm = "A1";
      },
      /A1 then A2 order/,
    ],
    [
      "different manifest",
      (r) => {
        r.campaign.manifestHash = "0".repeat(64);
      },
      /differ in manifestHash/,
    ],
    [
      "wrong manifest format",
      (r) => {
        r.campaign.manifestHash = "f";
      },
      /Invalid campaign manifestHash/,
    ],
    [
      "not dry run",
      (r) => {
        r.campaign.dryRun = false;
      },
      /dryRun/,
    ],
    [
      "stopped",
      (r) => {
        r.campaign.stopReason = "budget";
      },
      /stopReason/,
    ],
    [
      "different harness",
      (r) => {
        r.harnessRevision = "0def";
      },
      /differ in harnessRevision/,
    ],
    [
      "not shipping",
      (r) => {
        r.variant = "lighter";
      },
      /variant must be shipping/,
    ],
    [
      "different profile",
      (r) => {
        r.promptProfile = "compatibility";
        for (const { evidence } of r.results)
          evidence.profile = r.promptProfile;
      },
      /differ in promptProfile/,
    ],
    [
      "bad first request hash",
      (r) => {
        r.results[0].evidence.requestHash = "not-sha256";
      },
      /invalid requestHash/,
    ],
    [
      "repeat drift",
      (r) => {
        r.results[0].evidence.requestHash = "3".repeat(64);
      },
      /requestHash changed between repeats/,
    ],
    [
      "arm drift",
      (r) => {
        for (const result of r.results.slice(0, 2))
          result.evidence.requestHash = "3".repeat(64);
      },
      /requestHash differs between arms/,
    ],
    [
      "missing case",
      (r) => {
        r.results.pop();
        Object.assign(r.counts, { valid: 3, failed: 1, missing: 1 });
      },
      /Incomplete coverage: 3\/4 valid, 1 missing/,
    ],
  ]) {
    const after = campaignReport("A2");
    mutate(after);
    const comparison = compareProbeReports(before, after);
    assert.match(comparison.issues.join("\n"), issue, name);
    assert.equal(comparison.eligible, false, name);
    assert.deepEqual(comparison.rows, [], name);
    assert.equal(comparison.costEligible, false, name);
  }
  assert.match(
    compareProbeReports(campaignReport("A2"), before).issues.join("\n"),
    /A1 then A2 order/,
  );
});

test("campaign requestKinds must be parallel and distinguish retries from continuations", () => {
  const before = campaignReport("A1");
  for (const requestKinds of [
    undefined,
    [],
    ["retry"],
    ["first", "first"],
    ["first", "unknown"],
    ["first", "continuation-retry"],
    ["first", "continuation", "retry"],
  ]) {
    const after = campaignReport("A2");
    if (requestKinds?.length) setRequests(after.results[0], requestKinds);
    else after.results[0].requestKinds = requestKinds;
    const comparison = compareProbeReports(before, after);
    assert.equal(comparison.eligible, false, JSON.stringify(requestKinds));
    assert.match(comparison.issues.join("\n"), /Invalid requestKinds sequence/);
  }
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
