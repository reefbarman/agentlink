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
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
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

function inspectCampaign(report, issues) {
  const { campaign } = report;
  if (!record(campaign)) {
    issues.push("campaign must be an object");
    return;
  }
  if (!uuid(campaign.id)) issues.push("Invalid campaign id (expected UUID)");
  if (!hash(campaign.manifestHash))
    issues.push("Invalid campaign manifestHash");
  if (!["A1", "A2"].includes(campaign.arm)) issues.push("Invalid campaign arm");
  if (typeof campaign.dryRun !== "boolean")
    issues.push("Invalid campaign dryRun");
  if (campaign.stopReason !== null)
    issues.push("Campaign stopReason must be null to compare");
  if (report.variant !== "shipping")
    issues.push("Campaign variant must be shipping");
}

function validRequestKinds(requestKinds, requestCount) {
  if (!Array.isArray(requestKinds) || requestKinds.length !== requestCount)
    return false;
  if (!requestKinds.length) return true;
  if (requestKinds[0] !== "first") return false;
  let continuing = false;
  for (const kind of requestKinds.slice(1)) {
    if (kind === "continuation") continuing = true;
    else if (kind !== (continuing ? "continuation-retry" : "retry"))
      return false;
  }
  return true;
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
  const hasCampaign = report.campaign !== undefined;
  if (hasCampaign) inspectCampaign(report, issues);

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
    const {
      taskId,
      run,
      outcome,
      pass,
      error,
      evidence,
      requestCount,
      usage,
      requestKinds,
    } = result ?? {};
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
    if (hasCampaign && !validRequestKinds(requestKinds, requestCount))
      issues.push(`Invalid requestKinds sequence: ${name}`);
    if (outcome === "infrastructure") continue;
    if (hasCampaign && !hash(evidence?.requestHash))
      issues.push(`Missing or invalid requestHash: ${name}`);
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
    const previous = fingerprints.get(taskId);
    if (previous && previous.fingerprint !== fingerprint)
      issues.push(`Evidence changed between repeats: ${name}`);
    if (
      hasCampaign &&
      previous &&
      previous.requestHash !== evidence.requestHash
    )
      issues.push(`requestHash changed between repeats: ${name}`);
    fingerprints.set(taskId, {
      fingerprint,
      requestHash: evidence.requestHash,
    });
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

function usageValues(getValue) {
  return Object.fromEntries(usageKeys.map((key) => [key, getValue(key)]));
}

function sumUsage(entries) {
  return usageValues((field) => {
    if (entries === null) return null;
    let total = 0;
    for (const entry of entries) {
      if (entry?.[field] == null) return null;
      total += entry[field];
    }
    return count(total) ? total : null;
  });
}

function usageByRequestKind({ usage, requestCount, requestKinds }) {
  const groups = {
    total: usage,
    first: usage.slice(0, 1),
    retries: [],
    continuations: [],
    unclassified: [],
  };
  if (validRequestKinds(requestKinds, requestCount)) {
    for (let i = 1; i < usage.length; i++) {
      const group = requestKinds[i] === "retry" ? "retries" : "continuations";
      groups[group].push(usage[i]);
    }
  } else if (usage.length > 1) {
    // Legacy v3 reports can identify the first dispatch, but not whether later
    // dispatches were retries or continuations.
    groups.retries = null;
    groups.continuations = null;
    groups.unclassified = usage.slice(1);
  }
  return Object.fromEntries(
    Object.entries(groups).map(([group, entries]) => [
      group,
      sumUsage(entries),
    ]),
  );
}

function usageCoverage(cases) {
  const coverage = {
    requests: 0,
    completeRequests: 0,
    known: usageValues(() => 0),
  };
  for (const { usage } of cases.values()) {
    for (const entry of usage) {
      coverage.requests++;
      let complete = true;
      for (const field of usageKeys) {
        if (entry?.[field] == null) complete = false;
        else coverage.known[field]++;
      }
      if (complete) coverage.completeRequests++;
    }
  }
  return coverage;
}

const paired = (before, after) => ({ before, after });
const tools = (result) =>
  Array.isArray(result.tools) && Array.from(result.tools).every(text)
    ? [...result.tools]
    : null;
const followUp = (result) =>
  typeof result.followUp === "boolean" ? result.followUp : null;

function pairedRow(before, after) {
  const left = usageByRequestKind(before);
  const right = usageByRequestKind(after);
  const delta = Object.fromEntries(
    Object.keys(left).map((group) => [
      group,
      usageValues((field) => {
        const a = left[group][field];
        const b = right[group][field];
        return a === null || b === null ? null : b - a;
      }),
    ]),
  );
  return {
    taskId: before.taskId,
    run: before.run,
    pass: paired(before.pass, after.pass),
    passFlip:
      before.pass === after.pass
        ? null
        : before.pass
          ? "pass-to-fail"
          : "fail-to-pass",
    tools: paired(tools(before), tools(after)),
    followUp: paired(followUp(before), followUp(after)),
    requests: {
      ...paired(before.requestCount, after.requestCount),
      delta: after.requestCount - before.requestCount,
    },
    usage: { before: left, after: right, delta },
  };
}

/** Validate the pair, not its scores. A model failure is still a valid sample. */
export function compareProbeReports(before, after) {
  const baseline = inspectProbeReport(before);
  const candidate = inspectProbeReport(after);
  const issues = [
    ...baseline.issues.map((issue) => `Before: ${issue}`),
    ...candidate.issues.map((issue) => `After: ${issue}`),
  ];
  const hasCampaign = before?.campaign !== undefined;
  if (hasCampaign !== (after?.campaign !== undefined)) {
    issues.push("Both compared reports must declare a campaign");
  } else if (hasCampaign && !issues.length) {
    if (before.campaign.arm !== "A1" || after.campaign.arm !== "A2")
      issues.push("Campaign arms must be compared in A1 then A2 order");
    for (const key of ["id", "manifestHash", "dryRun"]) {
      if (before.campaign[key] !== after.campaign[key])
        issues.push(`Campaigns differ in ${key}`);
    }
    for (const key of ["harnessRevision", "promptProfile"]) {
      if (before[key] !== after[key])
        issues.push(`Campaign reports differ in ${key}`);
    }
  }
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
      if (hasCampaign && left.requestHash !== right.requestHash)
        issues.push(`requestHash differs between arms: ${name}`);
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
  const eligible = issues.length === 0;
  const rows = [];
  let coverage = null;
  if (eligible) {
    for (const taskId of before.taskIds) {
      for (let run = 1; run <= before.runs; run++) {
        const key = JSON.stringify([taskId, run]);
        rows.push(pairedRow(baseline.cases.get(key), candidate.cases.get(key)));
      }
    }
    coverage = paired(
      usageCoverage(baseline.cases),
      usageCoverage(candidate.cases),
    );
  }
  return {
    eligible,
    issues,
    before: baseline.counts,
    after: candidate.counts,
    rows,
    usageCoverage: coverage,
    // Complete token accounting is necessary to apply a price schedule. Grade
    // flips do not change usage coverage, and missing usage does not change grades.
    costEligible:
      coverage !== null &&
      Object.values(coverage).every(
        ({ requests, completeRequests }) => requests === completeRequests,
      ),
  };
}
