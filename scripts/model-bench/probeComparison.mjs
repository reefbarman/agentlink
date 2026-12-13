const kinds = ["routing", "todos"];
const profiles = ["compatibility", "reasoning"];
const evidenceKeys = ["profileSource", "systemHash", "modeHash", "toolsHash"];
const usageKeys = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
];

const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) =>
  typeof value === "string" && value.trim() !== "" && value.trim() === value;
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const hash = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const emptyCounts = () => ({
  scheduled: null,
  valid: 0,
  passed: 0,
  failed: 0,
  missing: null,
  infrastructure: 0,
});

function tally(counts, outcome) {
  counts[outcome]++;
  if (outcome !== "infrastructure") counts.valid++;
}

function validProfileSource({ profile, profileSource }) {
  return (
    profileSource === "exact-model-override" ||
    profileSource === "configured-model" ||
    (profile === "compatibility" &&
      profileSource === "compatibility-default") ||
    (profile === "reasoning" &&
      ["automatic-model", "evaluated-model"].includes(profileSource))
  );
}

/** Recompute coverage; a report cannot make itself eligible by claiming its counts. */
export function inspectProbeReport(report, expectedKind) {
  const issues = [];
  const counts = emptyCounts();
  const tasks = new Map();
  const cases = new Map();
  const results = Array.isArray(report?.results) ? report.results : [];
  if (report?.schemaVersion !== 3) {
    issues.push(
      "Only schemaVersion 3 is eligible; this report is exploratory only",
    );
    for (const result of results) {
      if (!text(result?.taskId)) continue;
      if (!tasks.has(result.taskId)) tasks.set(result.taskId, emptyCounts());
      const outcome = result.error
        ? "infrastructure"
        : result.pass
          ? "passed"
          : "failed";
      tally(counts, outcome);
      tally(tasks.get(result.taskId), outcome);
    }
    return { issues, counts, tasks, cases };
  }

  if (!kinds.includes(report.kind))
    issues.push("kind must be routing or todos");
  else if (expectedKind !== undefined && report.kind !== expectedKind)
    issues.push(`Expected ${expectedKind} report, got ${report.kind}`);
  if (!hash(report.suiteHash)) issues.push("Missing or invalid suiteHash");
  for (const key of ["label", "model", "variant", "harnessRevision"]) {
    if (!text(report[key])) issues.push(`Missing or invalid ${key}`);
  }
  if (!["codex", "chat-completions"].includes(report.transport))
    issues.push("Invalid transport");
  if (!["openai", "anthropic"].includes(report.family))
    issues.push("Invalid family");
  if (report.reasoningEffort !== null && !text(report.reasoningEffort))
    issues.push("Missing or invalid effective reasoningEffort");

  if (!profiles.includes(report.promptProfile))
    issues.push("Invalid promptProfile");
  if (report.skipped || report.configured === false)
    issues.push("Provider was skipped or not configured");

  const taskIds = Array.isArray(report.taskIds) ? report.taskIds : [];
  const modes = new Map(
    record(report.taskModes) ? Object.entries(report.taskModes) : [],
  );
  const validRuns = count(report.runs) && report.runs > 0;
  if (!validRuns) issues.push("runs must be a positive integer");
  if (!taskIds.length) issues.push("taskIds must be a non-empty list");
  const scheduledIds = new Set();
  for (const id of taskIds) {
    if (!text(id) || !modes.has(id))
      issues.push(`Unknown task ID in taskModes: ${String(id)}`);
    else if (!text(modes.get(id)))
      issues.push(`Invalid declared mode for task: ${id}`);
    if (!text(id)) continue;
    if (scheduledIds.has(id)) issues.push(`Duplicate task ID: ${id}`);
    scheduledIds.add(id);
    tasks.set(id, {
      ...emptyCounts(),
      scheduled: validRuns ? report.runs : null,
    });
  }
  for (const id of modes.keys()) {
    if (!scheduledIds.has(id))
      issues.push(`Unscheduled task ID in taskModes: ${id}`);
  }
  if (validRuns && count(tasks.size * report.runs))
    counts.scheduled = tasks.size * report.runs;
  if (counts.scheduled === null) issues.push("Invalid schedule size");
  if (!Array.isArray(report.results)) issues.push("Missing results array");

  const fingerprints = new Map();
  for (const result of results) {
    const { taskId, run, outcome, pass, error, evidence, requestCount, usage } =
      result ?? {};
    if (
      !scheduledIds.has(taskId) ||
      !validRuns ||
      !count(run) ||
      run < 1 ||
      run > report.runs
    ) {
      issues.push(`Unscheduled result: ${String(taskId)} run ${String(run)}`);
      continue;
    }
    const key = JSON.stringify([taskId, run]);
    const name = `${taskId} run ${run}`;
    if (cases.has(key)) {
      issues.push(`Duplicate result: ${name}`);
      continue;
    }
    cases.set(key, result);
    if (
      !["passed", "failed", "infrastructure"].includes(outcome) ||
      pass !== (outcome === "passed") ||
      (error !== undefined && (!text(error) || outcome !== "infrastructure"))
    ) {
      issues.push(`Invalid outcome, pass or error: ${name}`);
      continue;
    }
    tally(counts, outcome);
    tally(tasks.get(taskId), outcome);
    if (
      !count(requestCount) ||
      (outcome !== "infrastructure" && requestCount < 1) ||
      !Array.isArray(usage) ||
      usage.length !== requestCount ||
      usage.some(
        (entry) =>
          entry !== null &&
          (!record(entry) ||
            !usageKeys.every(
              (field) => entry[field] === null || count(entry[field]),
            )),
      )
    ) {
      issues.push(`Invalid requestCount or usage: ${name}`);
    }
    if (outcome === "infrastructure") continue;
    if (
      !record(evidence) ||
      evidence.mode !== modes.get(taskId) ||
      evidence.profile !== report.promptProfile ||
      !validProfileSource(evidence) ||
      !["systemHash", "modeHash", "toolsHash"].every((field) =>
        hash(evidence[field]),
      ) ||
      evidence.transport !== report.transport ||
      evidence.reasoningEffort !== report.reasoningEffort ||
      !text(evidence.effectiveModel)
    ) {
      issues.push(
        `Missing or invalid mode, profile, model settings or hashes: ${name}`,
      );
      continue;
    }
    const fingerprint = JSON.stringify([
      evidence.effectiveModel,
      ...evidenceKeys.map((field) => evidence[field]),
    ]);
    if (fingerprints.has(taskId) && fingerprints.get(taskId) !== fingerprint)
      issues.push(`Evidence changed between repeats: ${name}`);
    fingerprints.set(taskId, fingerprint);
  }
  for (const coverage of [counts, ...tasks.values()]) {
    coverage.missing =
      coverage.scheduled === null
        ? null
        : coverage.scheduled - coverage.valid - coverage.infrastructure;
  }
  if (
    !record(report.counts) ||
    Object.entries(counts).some(
      ([field, value]) => !count(value) || value !== report.counts[field],
    )
  )
    issues.push("Reported counts do not match the schedule and outcomes");
  if (!counts.valid || counts.missing || counts.infrastructure)
    issues.push(
      `Incomplete coverage: ${counts.valid}/${counts.scheduled ?? "unknown"} valid, ${counts.missing ?? "unknown"} missing, ${counts.infrastructure} infrastructure`,
    );
  return { issues, counts, tasks, cases };
}

/** Validate the pair, not its scores. A model failure is still a valid sample. */
export function compareProbeReports(before, after) {
  const baseline = inspectProbeReport(before);
  const candidate = inspectProbeReport(after);
  const issues = [
    ...baseline.issues.map((issue) => `Before: ${issue}`),
    ...candidate.issues.map((issue) => `After: ${issue}`),
  ];
  if (!issues.length) {
    for (const key of [
      "kind",
      "model",
      "transport",
      "family",
      "reasoningEffort",
      "runs",
      "suiteHash",
    ]) {
      if (before[key] !== after[key])
        issues.push(`Compared reports differ in ${key}`);
    }
    if (
      before.taskIds.length !== after.taskIds.length ||
      before.taskIds.some((id, index) => id !== after.taskIds[index])
    )
      issues.push("Compared reports must have the same ordered taskIds");
  }
  if (!issues.length) {
    const sameTreatment =
      before.variant === after.variant &&
      before.promptProfile === after.promptProfile;
    let promptChanged = false;
    for (const [key, { taskId, run, evidence: left }] of baseline.cases) {
      const { evidence: right } = candidate.cases.get(key);
      const name = `${taskId} run ${run}`;
      if (left.effectiveModel !== right.effectiveModel)
        issues.push(`Effective model differs: ${name}`);
      if (left.mode !== right.mode) issues.push(`Task mode differs: ${name}`);
      if (left.toolsHash !== right.toolsHash)
        issues.push(`Tool catalog differs: ${name}`);
      const changed =
        left.systemHash !== right.systemHash ||
        left.modeHash !== right.modeHash;
      if (
        sameTreatment &&
        (changed || left.profileSource !== right.profileSource)
      )
        issues.push(
          `Prompt evidence differs without a variant or profile change: ${name}`,
        );
      promptChanged ||= changed;
    }
    if (!sameTreatment && !promptChanged)
      issues.push(
        "Declared variant or profile change did not change the prompt hashes",
      );
  }
  return {
    eligible: issues.length === 0,
    issues,
    before: baseline.counts,
    after: candidate.counts,
  };
}
