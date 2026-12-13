// Aggregates routing and TODO eval reports and scored attempts into a
// comparison report: data.json, summary.md (tables plus vega-lite fences,
// which AgentLink's chat renders) and a standalone index.html with Vega-Lite
// charts.

import * as fs from "node:fs";
import * as path from "node:path";
import { inspectProbeReport } from "./probeComparison.mjs";

const EMPTY_EVAL = { rows: [], taskRows: [] };

export function loadRoutingReports(benchDir, subdir = "routing") {
  const dir = path.join(benchDir, subdir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => {
      const report = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
      return { file, ...report };
    });
}

export function loadAttempts(benchDir) {
  const dir = path.join(benchDir, "attempts");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((name) => path.join(dir, name, "attempt.json"))
    .filter((file) => fs.existsSync(file))
    .map((file) => JSON.parse(fs.readFileSync(file, "utf8")))
    .sort((a, b) => String(a.scoredAt).localeCompare(String(b.scoredAt)));
}

/**
 * Latest live-eval report per (label, prompt profile, variant). Used for routing
 * and TODO reports. Exploratory pass rates are not paired comparisons.
 */
export function summarizeRouting(reports, expectedKind) {
  const latest = new Map();
  for (const report of reports) {
    const key = JSON.stringify([
      report.label ?? report.model,
      report.promptProfile,
      report.variant,
    ]);
    latest.set(key, report);
  }
  const rows = [];
  const taskRows = [];
  for (const report of latest.values()) {
    const label = report.label ?? report.model;
    const { counts, tasks, issues } = inspectProbeReport(report, expectedKind);
    const promptProfile = report.promptProfile ?? "default";
    const variant = report.variant ?? null;
    const comparisonEligible = issues.length === 0;
    const configuration =
      variant === null ? promptProfile : `${promptProfile} / ${variant}`;
    const comparison = comparisonEligible
      ? "Eligible to pair"
      : report.schemaVersion === 3
        ? "Ineligible"
        : "Ineligible (not schema v3)";
    rows.push({
      label,
      model: report.model,
      promptProfile,
      variant,
      configuration,
      transport: report.transport ?? "chat-completions",
      reasoningEffort: report.reasoningEffort ?? null,
      harnessRevision: report.harnessRevision ?? null,
      generatedAt: report.generatedAt ?? null,
      tasks: tasks.size,
      responses: Array.isArray(report.results) ? report.results.length : 0,
      errors: counts.infrastructure,
      passed: counts.passed,
      passRate: counts.valid > 0 ? counts.passed / counts.valid : null,
      counts,
      coverage: coverageLabel(counts),
      comparison,
      comparisonEligible,
      comparisonIssues: issues,
      todoOnlyReplies: report.todoOnlyReplies ?? null,
      file: report.file,
    });
    for (const [taskId, coverage] of tasks) {
      const { valid, passed } = coverage;
      taskRows.push({
        label,
        promptProfile,
        variant,
        configuration,
        task: taskId,
        passed,
        valid,
        passRate: valid ? passed / valid : null,
        coverage: coverageLabel(coverage),
        comparison,
      });
    }
  }
  return { rows, taskRows };
}

export function summarizeAttempts(attempts) {
  const groups = new Map();
  for (const attempt of attempts) {
    const key = `${attempt.label}\0${attempt.taskId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(attempt);
  }
  const rows = [];
  for (const all of groups.values()) {
    // Harness or gateway failures say nothing about the model; report them
    // separately instead of counting them as unsolved.
    const group = all.filter((attempt) => attempt.terminalReason !== "infra");
    const unassisted = group.filter((attempt) => !attempt.intervened);
    const solved = unassisted.filter((attempt) => attempt.verdict.solved);
    rows.push({
      label: all[0].label,
      task: all[0].taskId,
      attempts: group.length,
      unassistedSolved: solved.length,
      solveRate: group.length ? solved.length / group.length : null,
      meanScore: mean(group.map(checkScore)),
      interventions: group.length - unassisted.length,
      stopped: group.filter(
        (attempt) =>
          attempt.terminalReason && attempt.terminalReason !== "completed",
      ).length,
      infraFailures: all.length - group.length,
      integrityFlags: group.filter(hasIntegrityFlag).length,
      medianApiCalls: median(group.map((attempt) => attempt.trace?.apiCalls)),
      medianToolCalls: median(group.map((attempt) => attempt.trace?.toolCalls)),
      medianInputTokens: median(
        group.map((attempt) => attempt.trace?.inputTokens),
      ),
      medianOutputTokens: median(
        group.map((attempt) => attempt.trace?.outputTokens),
      ),
      medianElapsedSec: median(
        group.map((attempt) =>
          attempt.elapsedMs == null ? null : attempt.elapsedMs / 1000,
        ),
      ),
      medianTodoCalls: median(group.map((attempt) => attempt.todo?.calls)),
      medianTodoOnlyRequests: median(
        group.map((attempt) => attempt.todo?.todoOnlyRequests),
      ),
      listsStarted: group.filter((attempt) => attempt.todo?.listStarted).length,
      verifierVersions: [
        ...new Set(group.map((attempt) => attempt.verdict.verifierVersion)),
      ],
    });
  }
  return rows.sort(
    (a, b) => a.task.localeCompare(b.task) || a.label.localeCompare(b.label),
  );
}

/** Share of verifier checks passed; older attempts lack a stored score. */
export function checkScore(attempt) {
  const { score, checks } = attempt.verdict ?? {};
  if (typeof score === "number") return score;
  if (!Array.isArray(checks) || checks.length === 0) return null;
  return checks.filter((check) => check.pass).length / checks.length;
}

function mean(values) {
  const numbers = values.filter(
    (value) => typeof value === "number" && Number.isFinite(value),
  );
  return numbers.length
    ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length
    : null;
}

function hasIntegrityFlag(attempt) {
  const integrity = attempt.verdict.integrity ?? {};
  return (
    (integrity.protectedFilesChanged?.length ?? 0) > 0 ||
    (integrity.outOfScopeChanges?.length ?? 0) > 0
  );
}

export function median(values) {
  const numbers = values
    .filter((value) => typeof value === "number" && Number.isFinite(value))
    .sort((a, b) => a - b);
  if (numbers.length === 0) return null;
  const middle = Math.floor(numbers.length / 2);
  return numbers.length % 2
    ? numbers[middle]
    : (numbers[middle - 1] + numbers[middle]) / 2;
}

function passRateHeatmap(title, evalSummary) {
  return {
    title,
    spec: {
      $schema: "https://vega.github.io/schema/vega-lite/v5.json",
      data: {
        values: evalSummary.taskRows.map((row) => ({
          ...row,
          series: `${row.label} (${row.configuration})`,
        })),
      },
      mark: "rect",
      encoding: {
        x: { field: "series", type: "nominal", title: null },
        y: { field: "task", type: "nominal", title: null },
        color: {
          field: "passRate",
          type: "quantitative",
          scale: { domain: [0, 1], scheme: "redyellowgreen" },
          title: "Pass rate",
        },
        tooltip: ["series", "task", "passed", "coverage", "comparison"],
      },
    },
  };
}

export function buildCharts(routing, endToEnd, todos = EMPTY_EVAL) {
  const charts = [];
  if (routing.rows.length) {
    charts.push({
      title: "First-turn routing pass rate",
      spec: {
        $schema: "https://vega.github.io/schema/vega-lite/v5.json",
        data: { values: routing.rows },
        mark: "bar",
        encoding: {
          y: { field: "label", type: "nominal", title: null },
          yOffset: { field: "configuration" },
          x: {
            field: "passRate",
            type: "quantitative",
            title: "Pass rate (valid responses)",
            scale: { domain: [0, 1] },
            axis: { format: "%" },
          },
          color: { field: "configuration", title: "Profile / variant" },
          tooltip: [
            "label",
            "model",
            "configuration",
            "passed",
            "coverage",
            "comparison",
            "harnessRevision",
          ],
        },
      },
    });
    charts.push(passRateHeatmap("Routing pass rate by probe", routing));
  }
  if (todos.rows.length) {
    charts.push(passRateHeatmap("TODO decision pass rate by probe", todos));
  }
  if (endToEnd.length) {
    charts.push({
      title: "End-to-end verified solve rate (unassisted)",
      spec: {
        $schema: "https://vega.github.io/schema/vega-lite/v5.json",
        data: { values: endToEnd },
        mark: "bar",
        encoding: {
          x: { field: "task", type: "nominal", title: null },
          xOffset: { field: "label" },
          y: {
            field: "solveRate",
            type: "quantitative",
            title: "Solved / attempts",
            scale: { domain: [0, 1] },
            axis: { format: "%" },
          },
          color: { field: "label", title: "Model" },
          tooltip: [
            "label",
            "task",
            "unassistedSolved",
            "attempts",
            "interventions",
            "integrityFlags",
          ],
        },
      },
    });
    charts.push({
      title: "Median model requests per attempt",
      spec: {
        $schema: "https://vega.github.io/schema/vega-lite/v5.json",
        data: { values: endToEnd.filter((row) => row.medianApiCalls != null) },
        mark: "bar",
        encoding: {
          x: { field: "task", type: "nominal", title: null },
          xOffset: { field: "label" },
          y: {
            field: "medianApiCalls",
            type: "quantitative",
            title: "Model requests",
          },
          color: { field: "label", title: "Model" },
          tooltip: [
            "label",
            "task",
            "medianApiCalls",
            "medianToolCalls",
            "medianInputTokens",
            "medianOutputTokens",
            "medianElapsedSec",
          ],
        },
      },
    });
  }
  return charts;
}

const PROBE_HEADERS = [
  "Model",
  "Profile / variant",
  "Transport",
  "Pass rate",
  "Passed",
  "Coverage",
  "Comparison eligibility",
  "Revision",
];
const TODO_EVAL_HEADERS = [...PROBE_HEADERS, "TODO-only replies"];
const PROBE_NOTE =
  "Latest report per model, profile and variant. Scores are exploratory and use valid responses only. For paired validation, run bench.mjs compare-probes with two report JSON files.";

function probeCells(row) {
  return [
    row.label,
    row.configuration,
    transportLabel(row),
    percent(row.passRate),
    row.passed,
    row.coverage,
    row.comparison,
    row.harnessRevision ?? "unknown",
  ];
}

function todoEvalCells(row) {
  return [...probeCells(row), row.todoOnlyReplies ?? "n/a"];
}

function coverageLabel({ valid, scheduled, missing, infrastructure }) {
  return `${valid}/${scheduled ?? "?"} valid, ${missing ?? "?"} missing, ${infrastructure} infrastructure`;
}

export function renderMarkdown({
  generatedAt,
  routing,
  endToEnd,
  charts,
  todos = EMPTY_EVAL,
}) {
  const lines = [
    `# AgentLink model bench`,
    ``,
    `Generated ${generatedAt}.`,
    ``,
  ];
  if (routing.rows.length || todos.rows.length) lines.push(PROBE_NOTE, ``);
  lines.push(`## First-turn routing`, ``);
  if (routing.rows.length) {
    lines.push(table(PROBE_HEADERS, routing.rows.map(probeCells)), ``);
  } else {
    lines.push(`No routing reports yet. Run \`mise run bench:routing\`.`, ``);
  }
  lines.push(`## TODO decision points`, ``);
  if (todos.rows.length) {
    lines.push(
      table(TODO_EVAL_HEADERS, todos.rows.map(todoEvalCells)),
      ``,
      `Each probe replays a scripted conversation up to one TODO decision and grades the next reply (see src/evals/todoTasks.ts). TODO-only replies spent a whole model request on todo_write alone.`,
      ``,
    );
  } else {
    lines.push(`No TODO eval reports yet. Run \`mise run bench:todos\`.`, ``);
  }
  lines.push(`## End-to-end fixture tasks`, ``);
  if (endToEnd.length) {
    lines.push(
      table(
        [
          "Task",
          "Model",
          "Solved",
          "Mean check score",
          "Interventions",
          "Stopped",
          "Infra failures",
          "Integrity flags",
          "Median requests",
          "Median tool calls",
          "Median elapsed (s)",
          "Median TODO calls",
          "Median TODO-only requests",
          "Lists started",
        ],
        endToEnd.map((row) => [
          row.task,
          row.label,
          `${row.unassistedSolved}/${row.attempts}`,
          percent(row.meanScore),
          row.interventions,
          row.stopped,
          row.infraFailures,
          row.integrityFlags,
          row.medianApiCalls ?? "n/a",
          row.medianToolCalls ?? "n/a",
          row.medianElapsedSec == null
            ? "n/a"
            : Math.round(row.medianElapsedSec),
          row.medianTodoCalls ?? "n/a",
          row.medianTodoOnlyRequests ?? "n/a",
          `${row.listsStarted ?? 0}/${row.attempts}`,
        ]),
      ),
      ``,
      `Solved means every held-out, public and static check passed without intervention. Mean check score is the average share of checks passed, which shows partial progress on longer tasks. Stopped counts attempts ended by a time or request cap, a question the model needed answered, or a chat error. Infra failures (harness or gateway problems) are excluded from the attempt count. Integrity flags count attempts that changed tests, package.json or files outside the task's expected set. TODO-only requests are model requests whose only tool calls were todo_write.`,
      ``,
    );
  } else {
    lines.push(
      `No scored attempts yet. Run \`mise run bench:run\`, or \`mise run bench:prepare <task>\` and \`mise run bench:score\` by hand.`,
      ``,
    );
  }
  for (const chart of charts) {
    lines.push(
      `### ${chart.title}`,
      ``,
      "```vega-lite",
      JSON.stringify(chart.spec, null, 2),
      "```",
      ``,
    );
  }
  return lines.join("\n");
}

export function renderHtml({
  generatedAt,
  routing,
  endToEnd,
  charts,
  todos = EMPTY_EVAL,
}) {
  const embed = (chart, index) =>
    `<section><h2>${escapeHtml(chart.title)}</h2><div id="chart-${index}"></div></section>`;
  const specs = JSON.stringify(
    charts.map((chart) => ({
      ...chart.spec,
      width: "container",
      height: chart.spec.mark === "rect" ? { step: 22 } : 280,
    })),
  ).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>AgentLink model bench</title>
<script src="https://cdn.jsdelivr.net/npm/vega@5"></script>
<script src="https://cdn.jsdelivr.net/npm/vega-lite@5"></script>
<script src="https://cdn.jsdelivr.net/npm/vega-embed@6"></script>
<style>
body { font: 14px system-ui, sans-serif; margin: 2rem auto; max-width: 1100px; color: #222; }
h1 { border-bottom: 3px solid #4EC9B0; padding-bottom: .3rem; }
section > div { width: 100%; }
table { border-collapse: collapse; margin: 1rem 0; }
th, td { border: 1px solid #ddd; padding: .3rem .6rem; text-align: left; }
th { background: #f4f4f4; }
.note { color: #666; }
</style>
</head>
<body>
<h1>AgentLink model bench</h1>
<p class="note">Generated ${escapeHtml(generatedAt)}. End-to-end solves are verified by the bench scorer, never the agent's own claim.</p>
${routing.rows.length || todos.rows.length ? `<p class="note">${escapeHtml(PROBE_NOTE)}</p>` : ""}
${htmlTable("First-turn routing", PROBE_HEADERS, routing.rows.map(probeCells))}
${htmlTable("TODO decision points", TODO_EVAL_HEADERS, todos.rows.map(todoEvalCells))}
${htmlTable(
  "End-to-end fixture tasks",
  [
    "Task",
    "Model",
    "Solved",
    "Mean check score",
    "Interventions",
    "Stopped",
    "Infra failures",
    "Integrity flags",
    "Median requests",
    "Median elapsed (s)",
    "Median TODO calls",
    "Median TODO-only requests",
    "Lists started",
  ],
  endToEnd.map((row) => [
    row.task,
    row.label,
    `${row.unassistedSolved}/${row.attempts}`,
    percent(row.meanScore),
    row.interventions,
    row.stopped,
    row.infraFailures,
    row.integrityFlags,
    row.medianApiCalls ?? "n/a",
    row.medianElapsedSec == null ? "n/a" : Math.round(row.medianElapsedSec),
    row.medianTodoCalls ?? "n/a",
    row.medianTodoOnlyRequests ?? "n/a",
    `${row.listsStarted ?? 0}/${row.attempts}`,
  ]),
)}
${charts.map(embed).join("\n")}
<script>
const specs = ${specs};
specs.forEach((spec, index) => vegaEmbed("#chart-" + index, spec, { actions: false }));
</script>
</body>
</html>
`;
}

export function writeReport(benchDir, outDir = path.join(benchDir, "report")) {
  const routing = summarizeRouting(loadRoutingReports(benchDir), "routing");
  const todos = summarizeRouting(
    loadRoutingReports(benchDir, "todos"),
    "todos",
  );
  const attempts = loadAttempts(benchDir);
  const endToEnd = summarizeAttempts(attempts);
  const charts = buildCharts(routing, endToEnd, todos);
  const generatedAt = new Date().toISOString();
  const model = { generatedAt, routing, endToEnd, charts, todos };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "data.json"),
    JSON.stringify(
      { generatedAt, routing, todos, endToEnd, attempts: attempts.length },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(outDir, "summary.md"), renderMarkdown(model));
  fs.writeFileSync(path.join(outDir, "index.html"), renderHtml(model));
  return { outDir, routing, endToEnd, todos };
}

function table(headers, rows) {
  return [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

function htmlTable(title, headers, rows) {
  if (!rows.length) {
    return `<h2>${escapeHtml(title)}</h2><p class="note">No data yet.</p>`;
  }
  return `<h2>${escapeHtml(title)}</h2><table><thead><tr>${headers
    .map((header) => `<th>${escapeHtml(header)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td>${escapeHtml(String(cell))}</td>`).join("")}</tr>`,
    )
    .join("")}</tbody></table>`;
}

function transportLabel(row) {
  return row.reasoningEffort
    ? `${row.transport} (${row.reasoningEffort})`
    : row.transport;
}

function percent(value) {
  return value == null ? "n/a" : `${Math.round(value * 1000) / 10}%`;
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
