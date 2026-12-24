#!/usr/bin/env node

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { fileURLToPath } from "node:url";

const DEFAULT_INPUT = path.join(
  os.homedir(),
  ".agentlink",
  "session-outcome-telemetry.jsonl",
);
const DEFAULT_TOP = 25;
const REVIEW_PUBLICATION_REASONS = new Set([
  "pr_observation_missing",
  "scope_unavailable",
  "ambiguous_target",
  "stale_human_input",
  "unsupported_command",
  "environment_opaque",
  "ownership_unverified",
  "payload_unavailable",
  "unsupported_payload",
  "collection_failed",
]);
const GUARDIAN_SHADOW_ACTION_FAMILIES = new Set([
  "read_only",
  "mutation",
  "project_toolchain",
  "external",
  "secret",
  "destructive",
  "privileged",
  "opaque",
  "mixed",
  "unknown",
  "unreported",
]);
const GUARDIAN_SHADOW_AUTHORIZATION_EVIDENCE = new Set([
  "missing",
  "complete",
  "redacted",
  "truncated",
  "redacted_truncated",
  "unreported",
]);
const GUARDIAN_SHADOW_DECISION_BASES = new Set([
  "authorized",
  "authorization",
  "objective_mismatch",
  "secret_exposure",
  "unbounded_impact",
  "security_impact",
  "incomplete_evidence",
  "other",
]);
const TYPESAFE_FIRST_PASS_KINDS = new Set(["mcp", "network"]);
const TYPESAFE_FIRST_PASS_OUTCOMES = new Set([
  "approved",
  "not_confident",
  "skipped",
  "failed",
]);
const GUARDIAN_REVIEW_FIRST_PASSES = new Set([
  "not_run",
  ...TYPESAFE_FIRST_PASS_OUTCOMES,
]);
const GUARDIAN_REVIEW_STATUSES = new Set([
  "reviewed",
  "unavailable",
  "timed_out",
  "cancelled",
  "invalid",
]);
const TYPESAFE_FIRST_PASS_REASONS = new Set([
  "non_public_destination",
  "no_human_evidence",
  "human_evidence_omitted",
  "no_api_key",
  "input_too_large",
  "sensitive_input",
  "cancelled",
  "api_key_error",
  "invalid_input",
  "network_error",
  "timeout",
  "http_error",
  "invalid_response",
]);
const GUARDIAN_AUTHORIZATION_LEVELS = new Set([
  "unknown",
  "low",
  "medium",
  "high",
]);
const GUARDIAN_RISK_LEVELS = new Set(["low", "medium", "high", "critical"]);

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return;
  }
  const inputPath = path.resolve(args.input ?? DEFAULT_INPUT);
  const report = readSessionOutcomes(inputPath, {
    since: args.since,
    until: args.until,
    versions: args.versions,
  });
  printSummary(report, inputPath, args.top);
  if (args.json) {
    const jsonPath = path.resolve(args.json);
    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf-8");
    console.log(`Wrote JSON report to ${jsonPath}`);
  }
}

export function parseArgs(argv, now = new Date()) {
  const args = {
    input: undefined,
    top: DEFAULT_TOP,
    since: undefined,
    until: undefined,
    versions: [],
    json: undefined,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--input") args.input = requireValue(argv, ++i, arg);
    else if (arg === "--top") args.top = Number(requireValue(argv, ++i, arg));
    else if (arg === "--since") {
      args.since = parseSince(requireValue(argv, ++i, arg), now);
    } else if (arg === "--until") {
      args.until = parseDate(requireValue(argv, ++i, arg), arg, true);
    } else if (arg === "--version") {
      args.versions.push(requireValue(argv, ++i, arg));
    } else if (arg === "--json") {
      args.json = requireValue(argv, ++i, arg);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}

function parseSince(value, now) {
  const relative = /^(\d+)([dhm])$/.exec(value);
  if (!relative) return parseDate(value, "--since");
  const unitMs = { d: 86_400_000, h: 3_600_000, m: 60_000 }[relative[2]];
  return new Date(now.getTime() - Number(relative[1]) * unitMs);
}

function parseDate(value, flag, endOfDay = false) {
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.test(value);
  const timestamp = Date.parse(
    dateOnly
      ? `${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`
      : value,
  );
  if (!Number.isFinite(timestamp)) {
    throw new Error(`${flag} requires a valid ISO date`);
  }
  return new Date(timestamp);
}

export function readSessionOutcomes(inputPath, filters = {}) {
  const report = createEmptyReport();
  if (!fs.existsSync(inputPath)) {
    finalizeReport(report);
    return report;
  }
  for (const line of fs.readFileSync(inputPath, "utf-8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      report.invalidLines += 1;
      continue;
    }
    if (record?.version !== 1 || typeof record.type !== "string") {
      report.invalidLines += 1;
      continue;
    }
    const at = Date.parse(record.at);
    if (!Number.isFinite(at)) {
      report.invalidLines += 1;
      continue;
    }
    if (filters.since && at < filters.since.getTime()) continue;
    if (filters.until && at > filters.until.getTime()) continue;
    if (
      filters.versions?.length > 0 &&
      !filters.versions.includes(record.extensionVersion)
    ) {
      continue;
    }

    report.events += 1;
    updateRange(report, record.at);
    if (typeof record.extensionVersion === "string") {
      report.extensionVersions[record.extensionVersion] =
        (report.extensionVersions[record.extensionVersion] ?? 0) + 1;
    }
    if (record.type === "turn_completed") mergeTurn(report, record);
    else if (record.type === "task_completed") mergeTask(report, record);
    else if (record.type === "background_lifecycle") {
      mergeBackground(report, record);
    } else if (record.type === "approval_interruption") {
      mergeApprovalInterruption(report, record);
    } else if (record.type === "review_publication_attempt") {
      if (record.stage === "prerequisite")
        report.reviewPublication.prerequisites += 1;
      else report.reviewPublication.guardianAttempts += 1;
      if (record.scopeEvidence === "unavailable") {
        const reason = REVIEW_PUBLICATION_REASONS.has(record.reason)
          ? record.reason
          : "unreported";
        report.reviewPublication.unavailableReasons[reason] =
          (report.reviewPublication.unavailableReasons[reason] ?? 0) + 1;
      }
      const scope = ["verified", "unavailable"].includes(record.scopeEvidence)
        ? record.scopeEvidence
        : "unreported";
      report.reviewPublication.scopeEvidence[scope] =
        (report.reviewPublication.scopeEvidence[scope] ?? 0) + 1;
    } else if (record.type === "guardian_shadow_comparison") {
      mergeGuardianShadowComparison(report, record);
    } else if (record.type === "typesafe_action_first_pass") {
      mergeTypeSafeActionFirstPass(report, record);
    } else if (record.type === "action_guardian_review") {
      mergeActionGuardianReview(report, record);
    } else report.unknownEvents += 1;
  }
  finalizeReport(report);
  return report;
}

function createEmptyReport() {
  return {
    generatedAt: new Date().toISOString(),
    events: 0,
    invalidLines: 0,
    unknownEvents: 0,
    periodStart: undefined,
    periodEnd: undefined,
    extensionVersions: {},
    sessions: new Set(),
    turns: {
      count: 0,
      backgroundCount: 0,
      totalMs: 0,
      streamingMs: 0,
      toolMs: 0,
      backgroundWaitMs: 0,
      userWaitMs: 0,
      toolCalls: 0,
      apiTurns: 0,
      spawns: 0,
      reviewSpawns: 0,
      spawnedBeforeFirstAction: 0,
      turnsWithSpawns: 0,
      autoContinues: 0,
      inputTokens: 0,
      outputTokens: 0,
      durationsMs: [],
    },
    tasks: {
      count: 0,
      byStatus: {},
      durationsMsByStatus: {},
      turns: 0,
    },
    cacheEfficiency: createEfficiencyAggregate(),
    composeEfficiency: createComposeEfficiencyReport(),
    completionEfficiency: {
      samples: 0,
      legacyMissing: 0,
      builtinMissingEfficiency: 0,
      unknownRuntimeMissingEfficiency: 0,
      unsupportedRuntime: 0,
      mixedProviderOrModel: 0,
      byRuntimeKind: {},
      elapsedMs: [],
      agentActiveMs: [],
      apiTurns: [],
      providerAttempts: [],
      toolCalls: [],
      uncachedInputTokens: [],
      efficiency: createEfficiencyAggregate(),
    },
    background: {
      count: 0,
      byTaskClass: {},
      byTerminal: {},
      queuedMs: 0,
      runMs: 0,
      parentBlockedMs: 0,
      killed: 0,
      steered: 0,
      steeringObservedRecords: 0,
      reviews: 0,
      reviewFindings: {},
      emptyReviews: 0,
      reviewScopeBytes: 0,
      reviewScopeSamples: 0,
      smallScopeReviews: 0,
      reviewHandoffBytes: [],
      reviewInlineBytes: [],
      reviewToolCalls: [],
      reviewApiTurns: [],
      reviewInputTokens: [],
      reviewByBackend: {},
      reviewByTargetKind: {},
      reviewBudgetExhausted: 0,
      runDurationsMs: [],
      parentBlockedDurationsMs: [],
    },
    approvalInterruptions: {
      count: 0,
      backgroundCount: 0,
      byKind: {},
      byReason: {},
      byGuardianStatus: {},
      byRisk: {},
    },
    reviewPublication: {
      guardianAttempts: 0,
      prerequisites: 0,
      unavailableReasons: {},
      scopeEvidence: {},
      prompts: 0,
      promptSources: {},
      promptsWithGuardianReview: 0,
    },
    guardianComparison: {
      ...createComparisonAggregate(),
      operationalByStatus: {},
      cohorts: {},
    },
    guardianShadow: {
      count: 0,
      completed: 0,
      agreements: 0,
      disagreements: 0,
      comparableDurations: 0,
      shadowFaster: 0,
      redacted: 0,
      evidenceWithheld: 0,
      byStatus: {},
      primaryDurationsMs: [],
      shadowDurationsMs: [],
      inputTokens: 0,
      outputTokens: 0,
      byOutcomePair: {},
      fastPathSamples: [],
      allowDeny: createGuardianShadowDisagreement(),
      denyAllow: createGuardianShadowDisagreement(),
    },
    /** Keyed by "<review kind> <model>". */
    typeSafeActionFirstPass: {},
    /** Keyed by "<review kind> <model>". */
    actionGuardianReview: {},
    /** Keyed by review kind, across models. */
    firstPassTime: {},
    byVersion: {},
    indicators: {},
  };
}

function mergeTypeSafeActionFirstPass(report, record) {
  const kind = TYPESAFE_FIRST_PASS_KINDS.has(record.reviewKind)
    ? record.reviewKind
    : "unreported";
  // Prefer the model TypeSafe says answered over the one that was requested.
  const model = comparisonDimension(
    record.reportedModel ?? record.requestedModel,
  );
  const group = (report.typeSafeActionFirstPass[`${kind} ${model}`] ??= {
    count: 0,
    byOutcome: {},
    skippedReasons: {},
    failedReasons: {},
    durationsMs: [],
  });
  group.count += 1;
  incrementBoundedCategory(
    group.byOutcome,
    record.outcome,
    TYPESAFE_FIRST_PASS_OUTCOMES,
  );
  if (record.outcome === "skipped" || record.outcome === "failed") {
    incrementBoundedCategory(
      record.outcome === "skipped" ? group.skippedReasons : group.failedReasons,
      record.reason,
      TYPESAFE_FIRST_PASS_REASONS,
    );
  }
  // Skipped reviews usually send nothing, so they would hide the real wait.
  if (record.outcome !== "skipped" && Number.isFinite(record.durationMs)) {
    group.durationsMs.push(record.durationMs);
  }
  const time = firstPassTimeFor(report, kind);
  time.firstPassReviews += 1;
  if (record.outcome === "approved") time.approved += 1;
  if (Number.isFinite(record.durationMs)) time.firstPassMs += record.durationMs;
  if (typeof record.sessionId === "string") {
    report.sessions.add(record.sessionId);
  }
}

function mergeActionGuardianReview(report, record) {
  const kind = TYPESAFE_FIRST_PASS_KINDS.has(record.reviewKind)
    ? record.reviewKind
    : "unreported";
  const model = comparisonDimension(record.model);
  const group = (report.actionGuardianReview[`${kind} ${model}`] ??= {
    count: 0,
    byStatus: {},
    byFirstPass: {},
    durationsMs: [],
  });
  group.count += 1;
  incrementBoundedCategory(
    group.byStatus,
    record.status,
    GUARDIAN_REVIEW_STATUSES,
  );
  incrementBoundedCategory(
    group.byFirstPass,
    record.firstPass,
    GUARDIAN_REVIEW_FIRST_PASSES,
  );
  // Only a decision shows how long a Guardian review takes. An unavailable
  // model can return at once, and a cancelled review stops part way.
  if (record.status === "reviewed" && Number.isFinite(record.durationMs)) {
    group.durationsMs.push(record.durationMs);
    const time = firstPassTimeFor(report, kind);
    time.guardianReviews += 1;
    time.guardianMs += record.durationMs;
  }
  if (typeof record.sessionId === "string") {
    report.sessions.add(record.sessionId);
  }
}

function firstPassTimeFor(report, kind) {
  return (report.firstPassTime[kind] ??= {
    firstPassReviews: 0,
    approved: 0,
    firstPassMs: 0,
    guardianReviews: 0,
    guardianMs: 0,
  });
}

/**
 * Each approval avoids one Guardian review, assumed to take the measured
 * average. Every first pass, approved or not, adds its own time.
 */
function finalizeFirstPassTime(time) {
  time.guardianMeanMs =
    time.guardianReviews > 0 ? time.guardianMs / time.guardianReviews : null;
  time.estimatedSavedMs =
    time.guardianMeanMs === null
      ? null
      : time.approved * time.guardianMeanMs - time.firstPassMs;
}

const SMALL_REVIEW_SCOPE_BYTES = 4_000;
const COMPOSE_EFFICIENCY_SCHEMA_VERSION = 1;
const COMPOSE_EFFICIENCY_FIELDS = [
  "enabledRequestCount",
  "advertisedRequestCount",
  "composeOpportunityTurns",
  "candidateFanoutTurns",
  "directComposableCalls",
  "composeCalls",
  "sameTurnRepairs",
  "directComposableHistoryTokens",
  "composeHistoryTokens",
  "foldedContextReadCount",
  "foldedContextTokens",
  "inlineDefinitionTokens",
  "providerAttempts",
  "inputTokens",
  "uncachedInputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
  "outputTokens",
  "toolCalls",
  "durationMs",
];

function createComposeEfficiencyCohort() {
  return Object.fromEntries([
    ["instrumentedTurns", 0],
    ["opportunityTurns", 0],
    ["opportunityDurationsMs", []],
    [
      "opportunityTotals",
      Object.fromEntries(COMPOSE_EFFICIENCY_FIELDS.map((field) => [field, 0])),
    ],
    ...COMPOSE_EFFICIENCY_FIELDS.map((field) => [field, 0]),
  ]);
}

function createComposeEfficiencyReport() {
  return {
    schemaVersion: COMPOSE_EFFICIENCY_SCHEMA_VERSION,
    instrumentedTurns: 0,
    legacyTurnsExcluded: 0,
    enabled: createComposeEfficiencyCohort(),
    disabled: createComposeEfficiencyCohort(),
    normalized: undefined,
  };
}

function mergeComposeEfficiency(report, snapshot, turnDurationMs) {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot) ||
    snapshot.schemaVersion !== COMPOSE_EFFICIENCY_SCHEMA_VERSION
  ) {
    report.composeEfficiency.legacyTurnsExcluded += 1;
    return;
  }
  const cohort =
    asCount(snapshot.enabledRequestCount) > 0
      ? report.composeEfficiency.enabled
      : report.composeEfficiency.disabled;
  report.composeEfficiency.instrumentedTurns += 1;
  cohort.instrumentedTurns += 1;
  for (const field of COMPOSE_EFFICIENCY_FIELDS) {
    cohort[field] += asCount(snapshot[field]);
  }
  const opportunities = asCount(snapshot.composeOpportunityTurns);
  cohort.opportunityTurns += opportunities;
  if (opportunities > 0) {
    for (const field of COMPOSE_EFFICIENCY_FIELDS) {
      cohort.opportunityTotals[field] += asCount(snapshot[field]);
    }
    if (Number.isFinite(turnDurationMs)) {
      cohort.opportunityDurationsMs.push(turnDurationMs);
    }
  }
}

function normalizedComposeCohort(cohort) {
  const denominator = cohort.opportunityTurns;
  const opportunity = cohort.opportunityTotals;
  const perOpportunity = Object.fromEntries(
    [
      "directComposableHistoryTokens",
      "composeHistoryTokens",
      "inlineDefinitionTokens",
      "providerAttempts",
      "inputTokens",
      "uncachedInputTokens",
      "outputTokens",
      "toolCalls",
      "durationMs",
    ].map((field) => [
      field,
      denominator > 0 ? opportunity[field] / denominator : undefined,
    ]),
  );
  perOpportunity.retainedResultTokens =
    denominator > 0
      ? (opportunity.directComposableHistoryTokens +
          opportunity.composeHistoryTokens) /
        denominator
      : undefined;
  perOpportunity.contextCostTokens =
    denominator > 0
      ? (opportunity.directComposableHistoryTokens +
          opportunity.composeHistoryTokens +
          opportunity.inlineDefinitionTokens) /
        denominator
      : undefined;
  perOpportunity.historyTokenSends = perOpportunity.retainedResultTokens;
  perOpportunity.definitionTokenSends = perOpportunity.inlineDefinitionTokens;
  const attempts = cohort.providerAttempts;
  return {
    denominator,
    instrumentedTurns: cohort.instrumentedTurns,
    providerAttempts: attempts,
    perRequest: {
      historyTokenSends:
        attempts > 0
          ? (cohort.directComposableHistoryTokens +
              cohort.composeHistoryTokens) /
            attempts
          : null,
      definitionTokenSends:
        attempts > 0 ? cohort.inlineDefinitionTokens / attempts : null,
    },
    perOpportunity,
    p90DurationMs:
      cohort.opportunityDurationsMs.length > 0
        ? percentile(cohort.opportunityDurationsMs, 0.9)
        : undefined,
  };
}

function finalizeComposeEfficiency(report) {
  const disabled = normalizedComposeCohort(report.composeEfficiency.disabled);
  const enabled = normalizedComposeCohort(report.composeEfficiency.enabled);
  report.composeEfficiency.normalized = {
    disabled,
    enabled,
    comparisonBasis: "observational_unmatched_cohorts",
    tokenBasis: "estimated_repeated_token_sends_not_unique_retained_context",
    deprecatedFields: [
      "netContextTokensSavedPerOpportunity",
      "netContextSavingsRate",
      "perOpportunity.retainedResultTokens",
    ],
    netContextTokensSavedPerOpportunity: null,
    netContextSavingsRate: null,
    cacheAdjustedProviderCost: {
      basis: "provider_reported_uncached_input_tokens",
      disabledFreshInputTokensPerOpportunity:
        disabled.perOpportunity.uncachedInputTokens,
      enabledFreshInputTokensPerOpportunity:
        enabled.perOpportunity.uncachedInputTokens,
    },
  };
}

function versionBucket(report, record) {
  const version =
    typeof record.extensionVersion === "string"
      ? record.extensionVersion
      : "unknown";
  report.byVersion[version] ??= {
    turns: 0,
    turnMs: 0,
    backgroundWaitMs: 0,
    spawns: 0,
    reviewSpawns: 0,
    spawnedBeforeFirstAction: 0,
    tasksCompleted: 0,
    taskMs: 0,
    backgroundAgents: 0,
    emptyReviews: 0,
    reviews: 0,
    approvalInterruptions: 0,
    cacheEfficiency: createEfficiencyAggregate(),
    completionEfficiencySamples: 0,
    completionUncachedInputTokens: 0,
  };
  return report.byVersion[version];
}

function createEfficiencyAggregate() {
  return {
    snapshots: 0,
    ordinaryAgentProviderAttempts: 0,
    condenseProviderAttempts: 0,
    completedApiTurns: 0,
    usageEstimatedApiTurns: 0,
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 0,
    cacheBreakdownApiTurns: 0,
    cacheBreakdownInputTokens: 0,
    cacheBreakdownReadTokens: 0,
    cacheBreakdownCreationTokens: 0,
    websocketApiTurns: 0,
    httpApiTurns: 0,
    transportFallbackApiTurns: 0,
    staticFloorSamples: 0,
    staticFloorTokenSends: 0,
    contextLedgerSamples: 0,
    boundedContextRequestedTokens: 0,
    boundedContextOmittedTokens: 0,
    requestsRequestingBoundedContext: 0,
    requestsWithContextOmission: 0,
    contextOverflowTokens: 0,
    requestsWithContextOverflow: 0,
    toolCalls: 0,
  };
}

const EFFICIENCY_FIELDS = [
  "ordinaryAgentProviderAttempts",
  "condenseProviderAttempts",
  "completedApiTurns",
  "usageEstimatedApiTurns",
  "uncachedInputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
  "outputTokens",
  "cacheBreakdownApiTurns",
  "cacheBreakdownInputTokens",
  "cacheBreakdownReadTokens",
  "cacheBreakdownCreationTokens",
  "websocketApiTurns",
  "httpApiTurns",
  "transportFallbackApiTurns",
  "staticFloorSamples",
  "staticFloorTokenSends",
  "contextLedgerSamples",
  "boundedContextRequestedTokens",
  "boundedContextOmittedTokens",
  "requestsRequestingBoundedContext",
  "requestsWithContextOmission",
  "contextOverflowTokens",
  "requestsWithContextOverflow",
  "toolCalls",
];

function mergeEfficiency(target, efficiency) {
  if (
    !efficiency ||
    typeof efficiency !== "object" ||
    Array.isArray(efficiency)
  ) {
    return false;
  }
  target.snapshots += 1;
  for (const field of EFFICIENCY_FIELDS) {
    target[field] += asCount(efficiency[field]);
  }
  return true;
}

function finalizeEfficiency(aggregate) {
  const ratio = (numerator, denominator) =>
    denominator > 0 ? numerator / denominator : undefined;
  aggregate.cacheReadShare = ratio(
    aggregate.cacheBreakdownReadTokens,
    aggregate.cacheBreakdownInputTokens,
  );
  aggregate.freshInputShare = ratio(
    aggregate.cacheBreakdownInputTokens - aggregate.cacheBreakdownReadTokens,
    aggregate.cacheBreakdownInputTokens,
  );
  aggregate.cacheBreakdownCoverage = ratio(
    aggregate.cacheBreakdownApiTurns,
    aggregate.completedApiTurns,
  );
  aggregate.ledgerCoverage = ratio(
    aggregate.contextLedgerSamples,
    aggregate.ordinaryAgentProviderAttempts,
  );
}

function mergeTurn(report, record) {
  const turns = report.turns;
  turns.count += 1;
  if (record.background === true) turns.backgroundCount += 1;
  if (typeof record.sessionId === "string") {
    report.sessions.add(record.sessionId);
  }
  turns.totalMs += asCount(record.turnDurationMs);
  turns.streamingMs += asCount(record.streamingMs);
  turns.toolMs += asCount(record.toolMs);
  turns.backgroundWaitMs += asCount(record.backgroundWaitMs);
  turns.userWaitMs += asCount(record.userWaitMs);
  turns.toolCalls += asCount(record.toolCalls);
  turns.apiTurns += asCount(record.apiTurns);
  turns.spawns += asCount(record.spawns);
  turns.reviewSpawns += asCount(record.reviewSpawns);
  if (asCount(record.spawns) > 0) turns.turnsWithSpawns += 1;
  if (record.spawnedBeforeFirstAction === true) {
    turns.spawnedBeforeFirstAction += 1;
  }
  turns.autoContinues += asCount(record.autoContinues);
  turns.inputTokens += asCount(record.inputTokens);
  turns.outputTokens += asCount(record.outputTokens);
  turns.durationsMs.push(asCount(record.turnDurationMs));
  mergeEfficiency(report.cacheEfficiency, record.efficiency);
  if (record.background !== true) {
    mergeComposeEfficiency(
      report,
      record.composeEfficiency,
      record.turnDurationMs,
    );
  }

  const version = versionBucket(report, record);
  version.turns += 1;
  version.turnMs += asCount(record.turnDurationMs);
  version.backgroundWaitMs += asCount(record.backgroundWaitMs);
  version.spawns += asCount(record.spawns);
  version.reviewSpawns += asCount(record.reviewSpawns);
  if (record.spawnedBeforeFirstAction === true) {
    version.spawnedBeforeFirstAction += 1;
  }
  mergeEfficiency(version.cacheEfficiency, record.efficiency);
}

function mergeTask(report, record) {
  const status = typeof record.status === "string" ? record.status : "unknown";
  report.tasks.count += 1;
  report.tasks.byStatus[status] = (report.tasks.byStatus[status] ?? 0) + 1;
  if (Number.isFinite(record.taskDurationMs)) {
    (report.tasks.durationsMsByStatus[status] ??= []).push(
      record.taskDurationMs,
    );
  }
  report.tasks.turns += asCount(record.turns);
  if (typeof record.sessionId === "string") {
    report.sessions.add(record.sessionId);
  }
  const version = versionBucket(report, record);
  if (status === "completed") {
    version.tasksCompleted += 1;
    version.taskMs += asCount(record.taskDurationMs);
    const runtimeKind =
      typeof record.runtimeKind === "string" ? record.runtimeKind : undefined;
    const runtimeBucket = runtimeKind ?? "legacy-missing";
    report.completionEfficiency.byRuntimeKind[runtimeBucket] =
      (report.completionEfficiency.byRuntimeKind[runtimeBucket] ?? 0) + 1;
    if (
      record.efficiency &&
      typeof record.efficiency === "object" &&
      !Array.isArray(record.efficiency)
    ) {
      report.completionEfficiency.samples += 1;
      version.completionEfficiencySamples += 1;
      report.completionEfficiency.elapsedMs.push(
        asCount(record.taskDurationMs),
      );
      report.completionEfficiency.agentActiveMs.push(
        asCount(record.agentActiveMs),
      );
      report.completionEfficiency.apiTurns.push(
        asCount(record.efficiency.completedApiTurns),
      );
      report.completionEfficiency.providerAttempts.push(
        asCount(record.efficiency.ordinaryAgentProviderAttempts),
      );
      report.completionEfficiency.toolCalls.push(
        asCount(record.efficiency.toolCalls),
      );
      report.completionEfficiency.uncachedInputTokens.push(
        asCount(record.efficiency.uncachedInputTokens),
      );
      version.completionUncachedInputTokens += asCount(
        record.efficiency.uncachedInputTokens,
      );
      mergeEfficiency(
        report.completionEfficiency.efficiency,
        record.efficiency,
      );
      if (record.mixedProviderOrModel === true) {
        report.completionEfficiency.mixedProviderOrModel += 1;
      }
    } else if (!runtimeKind) {
      report.completionEfficiency.legacyMissing += 1;
    } else if (runtimeKind === "builtin") {
      report.completionEfficiency.builtinMissingEfficiency += 1;
    } else if (runtimeKind === "unknown") {
      report.completionEfficiency.unknownRuntimeMissingEfficiency += 1;
    } else {
      report.completionEfficiency.unsupportedRuntime += 1;
    }
  }
}

function mergeBackground(report, record) {
  const bg = report.background;
  bg.count += 1;
  const taskClass =
    typeof record.taskClass === "string" ? record.taskClass : "unknown";
  bg.byTaskClass[taskClass] = (bg.byTaskClass[taskClass] ?? 0) + 1;
  const terminal =
    typeof record.terminal === "string" ? record.terminal : "unknown";
  bg.byTerminal[terminal] = (bg.byTerminal[terminal] ?? 0) + 1;
  bg.queuedMs += asCount(record.queuedMs);
  bg.runMs += asCount(record.runMs);
  bg.parentBlockedMs += asCount(record.parentBlockedMs);
  if (record.killed === true) bg.killed += 1;
  if (typeof record.steered === "boolean") bg.steeringObservedRecords += 1;
  if (record.steered === true) bg.steered += 1;
  bg.runDurationsMs.push(asCount(record.runMs));
  bg.parentBlockedDurationsMs.push(asCount(record.parentBlockedMs));

  const version = versionBucket(report, record);
  version.backgroundAgents += 1;

  const isReview = taskClass.startsWith("review");
  if (isReview) {
    bg.reviews += 1;
    version.reviews += 1;
    let findingCount = 0;
    if (record.reviewFindings && typeof record.reviewFindings === "object") {
      for (const [severity, count] of Object.entries(record.reviewFindings)) {
        bg.reviewFindings[severity] =
          (bg.reviewFindings[severity] ?? 0) + asCount(count);
        findingCount += asCount(count);
      }
    }
    if (findingCount === 0 && record.reviewEmptyDiff !== true) {
      bg.emptyReviews += 1;
      version.emptyReviews += 1;
    }
    const handoffBytes = Number.isFinite(record.reviewHandoffBytes)
      ? record.reviewHandoffBytes
      : record.reviewScopeBytes;
    if (Number.isFinite(handoffBytes)) {
      bg.reviewScopeBytes += handoffBytes;
      bg.reviewScopeSamples += 1;
      bg.reviewHandoffBytes.push(handoffBytes);
      if (handoffBytes < SMALL_REVIEW_SCOPE_BYTES) {
        bg.smallScopeReviews += 1;
      }
    }
    if (Number.isFinite(record.reviewInlineBytes)) {
      bg.reviewInlineBytes.push(record.reviewInlineBytes);
    }
    if (Number.isFinite(record.usedToolCalls)) {
      bg.reviewToolCalls.push(record.usedToolCalls);
    }
    if (Number.isFinite(record.usedApiTurns)) {
      bg.reviewApiTurns.push(record.usedApiTurns);
    }
    if (Number.isFinite(record.reportedInputTokens)) {
      bg.reviewInputTokens.push(record.reportedInputTokens);
    }
    const backend =
      typeof record.backend === "string" ? record.backend : "unknown";
    bg.reviewByBackend[backend] = (bg.reviewByBackend[backend] ?? 0) + 1;
    const targetKind =
      typeof record.reviewTargetKind === "string"
        ? record.reviewTargetKind
        : "unknown";
    bg.reviewByTargetKind[targetKind] =
      (bg.reviewByTargetKind[targetKind] ?? 0) + 1;
    if (
      record.terminal === "budget_exhausted" ||
      String(record.terminalReason ?? "").startsWith("budget_exhausted:")
    ) {
      bg.reviewBudgetExhausted += 1;
    }
  }
}

function mergeApprovalInterruption(report, record) {
  if (record.reviewPublicationCommand === true) {
    const publication = report.reviewPublication;
    publication.prompts += 1;
    const source = [
      "guardian_denied",
      "guardian_unavailable",
      "guardian_timed_out",
      "guardian_invalid",
      "guardian_cancelled",
      "guardian_stale",
      "guardian_circuit_open",
      "sandbox_native_retry",
      "human_only",
      "prompt_rule",
      "forbidden_rule",
      "native_execution_human_only",
      "network_destination_approval",
      "outside_path_approval",
      "other_approval",
    ].includes(record.reason)
      ? record.reason
      : "other";
    publication.promptSources[source] =
      (publication.promptSources[source] ?? 0) + 1;
    if (typeof record.guardianStatus === "string")
      publication.promptsWithGuardianReview += 1;
  }
  const interruptions = report.approvalInterruptions;
  interruptions.count += 1;
  if (record.background === true) interruptions.backgroundCount += 1;
  const kind =
    typeof record.approvalKind === "string" ? record.approvalKind : "unknown";
  interruptions.byKind[kind] = (interruptions.byKind[kind] ?? 0) + 1;
  const reason = typeof record.reason === "string" ? record.reason : "unknown";
  interruptions.byReason[reason] = (interruptions.byReason[reason] ?? 0) + 1;
  if (typeof record.guardianStatus === "string") {
    interruptions.byGuardianStatus[record.guardianStatus] =
      (interruptions.byGuardianStatus[record.guardianStatus] ?? 0) + 1;
  }
  if (typeof record.risk === "string") {
    interruptions.byRisk[record.risk] =
      (interruptions.byRisk[record.risk] ?? 0) + 1;
  }
  if (typeof record.sessionId === "string") {
    report.sessions.add(record.sessionId);
  }
  versionBucket(report, record).approvalInterruptions += 1;
}

function mergeGuardianShadowComparison(report, record) {
  if (record.comparisonVersion === 2 && record.comparison) {
    mergeGuardianComparison(report.guardianComparison, record);
    if (typeof record.sessionId === "string")
      report.sessions.add(record.sessionId);
    return;
  }
  const shadow = report.guardianShadow;
  shadow.count += 1;
  const status =
    typeof record.shadowStatus === "string" ? record.shadowStatus : "unknown";
  shadow.byStatus[status] = (shadow.byStatus[status] ?? 0) + 1;
  if (record.shadowInputRedacted === true) shadow.redacted += 1;
  if (record.shadowEvidenceWithheld === true) shadow.evidenceWithheld += 1;
  shadow.inputTokens += asCount(record.shadowInputTokens);
  shadow.outputTokens += asCount(record.shadowOutputTokens);
  if (status === "completed") shadow.completed += 1;
  if (status === "completed" && record.primaryStatus === "reviewed") {
    if (record.outcomesAgree === true) shadow.agreements += 1;
    else if (record.outcomesAgree === false) shadow.disagreements += 1;
    if (
      (record.primaryOutcome === "allow" || record.primaryOutcome === "deny") &&
      (record.shadowOutcome === "allow" || record.shadowOutcome === "deny")
    ) {
      const pair = `${record.primaryOutcome}/${record.shadowOutcome}`;
      shadow.byOutcomePair[pair] = (shadow.byOutcomePair[pair] ?? 0) + 1;
      if (
        record.comparisonVersion !== 2 &&
        Number.isFinite(record.shadowAllowProbabilityPermille)
      ) {
        const risk = record.shadowRiskProbabilitiesPermille;
        shadow.fastPathSamples.push({
          guardianDenied: record.primaryOutcome === "deny",
          allowPermille: record.shadowAllowProbabilityPermille,
          highRiskPermille:
            Number.isFinite(risk?.high) && Number.isFinite(risk?.critical)
              ? risk.high + risk.critical
              : undefined,
        });
      }
    }
    if (record.primaryOutcome === "allow" && record.shadowOutcome === "deny") {
      mergeGuardianShadowDisagreement(shadow.allowDeny, record);
    } else if (
      record.primaryOutcome === "deny" &&
      record.shadowOutcome === "allow"
    ) {
      mergeGuardianShadowDisagreement(shadow.denyAllow, record);
    }
    if (
      Number.isFinite(record.primaryDurationMs) &&
      Number.isFinite(record.shadowDurationMs)
    ) {
      shadow.comparableDurations += 1;
      shadow.primaryDurationsMs.push(record.primaryDurationMs);
      shadow.shadowDurationsMs.push(record.shadowDurationMs);
      if (record.shadowFaster === true) shadow.shadowFaster += 1;
    }
  }
  if (typeof record.sessionId === "string")
    report.sessions.add(record.sessionId);
}

const GUARDIAN_COMPARISON_PROJECTION_KINDS = new Set([
  "primary_legacy",
  "primary_review_publication",
  "jev_shadow",
]);

function comparisonDimension(value) {
  return typeof value === "string" &&
    value.length <= 100 &&
    /^[A-Za-z0-9._:/+-]+$/.test(value)
    ? value
    : "unreported";
}

function comparisonObservationKey(observation) {
  if (!observation || typeof observation !== "object") return "unreported";
  const projection = observation.projection;
  return [
    comparisonDimension(observation.policyVersion),
    comparisonDimension(observation.policyFingerprint),
    comparisonDimension(observation.adapterVersion),
    GUARDIAN_COMPARISON_PROJECTION_KINDS.has(projection?.kind)
      ? projection.kind
      : "unreported",
    comparisonDimension(observation.requestedModel),
    comparisonDimension(observation.reportedModel),
  ].join("|");
}

function comparisonClass(comparison) {
  if (!comparison || typeof comparison !== "object") return "legacy_unknown";
  if (comparison.policyEqual === false) return "unequal_policy";
  if (comparison.evidenceEqual === false) return "unequal_evidence";
  if (comparison.policyEqual === true && comparison.evidenceEqual === true) {
    return comparison.evidenceComplete === true
      ? "equal_policy_equal_evidence_complete"
      : comparison.evidenceComplete === false
        ? "equal_policy_equal_evidence_incomplete"
        : "equal_policy_equal_evidence_completeness_unknown";
  }
  return "legacy_unknown";
}

function createComparisonAggregate() {
  return {
    count: 0,
    byOperationalStatus: {},
    byClass: {},
    byOutcomeDirection: {},
    usageObservations: 0,
    usageMissingObservations: 0,
    usageReported: 0,
    usagePartial: 0,
    usageNotReported: 0,
    usageInputTokens: 0,
    usageInputSamples: 0,
    usageOutputTokens: 0,
    usageOutputSamples: 0,
    usageCacheReadTokens: 0,
    usageCacheReadSamples: 0,
    usageCacheCreationTokens: 0,
    usageCacheCreationSamples: 0,
  };
}

function mergeComparisonUsage(target, observation) {
  const usage = observation?.usage;
  if (!usage || typeof usage !== "object") return;
  target.usageObservations += 1;
  const coverage = ["reported", "partial", "not_reported"].includes(
    usage.coverage,
  )
    ? usage.coverage
    : "unreported";
  if (coverage === "reported") target.usageReported += 1;
  else if (coverage === "partial") target.usagePartial += 1;
  else target.usageNotReported += 1;
  for (const [field, totalKey, samplesKey] of [
    ["inputTokens", "usageInputTokens", "usageInputSamples"],
    ["outputTokens", "usageOutputTokens", "usageOutputSamples"],
    ["cacheReadTokens", "usageCacheReadTokens", "usageCacheReadSamples"],
    [
      "cacheCreationTokens",
      "usageCacheCreationTokens",
      "usageCacheCreationSamples",
    ],
  ]) {
    if (Number.isSafeInteger(usage[field]) && usage[field] >= 0) {
      target[totalKey] += usage[field];
      target[samplesKey] += 1;
    }
  }
}

function mergeGuardianComparison(report, record) {
  const summary = report;
  const comparison = record.comparison;
  const status = comparisonDimension(record.shadowStatus);
  const classification = comparisonClass(comparison);
  summary.count += 1;
  summary.operationalByStatus[status] =
    (summary.operationalByStatus[status] ?? 0) + 1;
  summary.byClass[classification] = (summary.byClass[classification] ?? 0) + 1;
  const cohortKey = `${comparisonObservationKey(comparison.primary)} => ${comparisonObservationKey(comparison.shadow)}`;
  const cohort = (summary.cohorts[cohortKey] ??= {
    ...createComparisonAggregate(),
    primary: comparisonObservationKey(comparison.primary),
    shadow: comparisonObservationKey(comparison.shadow),
    byAssessment: {},
    byDecisionBasis: {},
    allowDenyDecisionBasis: {},
    denyAllowDecisionBasis: {},
    olderDecisionsWaived: 0,
    firstPassApproved: 0,
    firstPassAuditDenied: 0,
    firstPassAuditUnfinished: 0,
    fastPathSamples: [],
  });
  cohort.count += 1;
  // A cancelled or failed Guardian review carries a placeholder deny; only a
  // completed review is a real decision to compare against.
  const primaryReviewed =
    record.primaryStatus === undefined || record.primaryStatus === "reviewed";
  if (record.shadowFirstPassApproved === true) {
    cohort.firstPassApproved += 1;
    if (!primaryReviewed) cohort.firstPassAuditUnfinished += 1;
    else if (record.primaryOutcome === "deny") cohort.firstPassAuditDenied += 1;
  }
  cohort.byOperationalStatus[status] =
    (cohort.byOperationalStatus[status] ?? 0) + 1;
  cohort.byClass[classification] = (cohort.byClass[classification] ?? 0) + 1;
  const primaryOutcome = record.primaryOutcome;
  const shadowOutcome = record.shadowOutcome;
  if (
    primaryReviewed &&
    ["allow", "deny"].includes(primaryOutcome) &&
    ["allow", "deny"].includes(shadowOutcome)
  ) {
    const direction = `${primaryOutcome}/${shadowOutcome}`;
    cohort.byOutcomeDirection[direction] =
      (cohort.byOutcomeDirection[direction] ?? 0) + 1;
    const assessment = comparisonDimension(comparison.shadow?.assessment);
    cohort.byAssessment[assessment] =
      (cohort.byAssessment[assessment] ?? 0) + 1;
    if (record.shadowOlderDecisionsWaived === true) {
      cohort.olderDecisionsWaived += 1;
    }
    incrementBoundedCategory(
      cohort.byDecisionBasis,
      record.shadowDecisionBasis,
      GUARDIAN_SHADOW_DECISION_BASES,
    );
    if (direction === "allow/deny") {
      incrementBoundedCategory(
        cohort.allowDenyDecisionBasis,
        record.shadowDecisionBasis,
        GUARDIAN_SHADOW_DECISION_BASES,
      );
    } else if (direction === "deny/allow") {
      incrementBoundedCategory(
        cohort.denyAllowDecisionBasis,
        record.shadowDecisionBasis,
        GUARDIAN_SHADOW_DECISION_BASES,
      );
    }
    if (Number.isFinite(record.shadowAllowProbabilityPermille)) {
      const risk = record.shadowRiskProbabilitiesPermille;
      cohort.fastPathSamples.push({
        guardianDenied: primaryOutcome === "deny",
        // Only an eligible assessment (complete evidence, consistent answers)
        // could ever be trusted, so ineligible allows never take the fast path.
        allowPermille:
          assessment === "eligible"
            ? record.shadowAllowProbabilityPermille
            : -1,
        highRiskPermille:
          Number.isFinite(risk?.high) && Number.isFinite(risk?.critical)
            ? risk.high + risk.critical
            : undefined,
      });
    }
  }
  for (const target of [summary, cohort]) {
    const observationCount =
      (comparison.primary ? 1 : 0) + (comparison.shadow ? 1 : 0);
    target.usageMissingObservations += 2 - observationCount;
  }
  mergeComparisonUsage(summary, comparison.primary);
  mergeComparisonUsage(summary, comparison.shadow);
  mergeComparisonUsage(cohort, comparison.primary);
  mergeComparisonUsage(cohort, comparison.shadow);
  for (const target of [summary, cohort]) {
    target.usageMissingObservations +=
      target === summary
        ? Number(Boolean(comparison.primary && !comparison.primary.usage)) +
          Number(Boolean(comparison.shadow && !comparison.shadow.usage))
        : Number(Boolean(comparison.primary && !comparison.primary.usage)) +
          Number(Boolean(comparison.shadow && !comparison.shadow.usage));
  }
}

function createGuardianShadowDisagreement() {
  return {
    count: 0,
    redacted: 0,
    evidenceWithheld: 0,
    byActionFamily: {},
    byPrimaryRisk: {},
    byShadowRisk: {},
    byPrimaryAuthorization: {},
    byShadowAuthorization: {},
    byDecisionBasis: {},
    byAuthorizationEvidence: {},
  };
}

function mergeGuardianShadowDisagreement(target, record) {
  target.count += 1;
  if (record.shadowInputRedacted === true) target.redacted += 1;
  if (record.shadowEvidenceWithheld === true) target.evidenceWithheld += 1;
  incrementBoundedCategory(
    target.byActionFamily,
    record.actionFamily,
    GUARDIAN_SHADOW_ACTION_FAMILIES,
  );
  incrementBoundedCategory(
    target.byPrimaryRisk,
    record.primaryRisk,
    GUARDIAN_RISK_LEVELS,
  );
  incrementBoundedCategory(
    target.byShadowRisk,
    record.shadowRisk,
    GUARDIAN_RISK_LEVELS,
  );
  incrementBoundedCategory(
    target.byPrimaryAuthorization,
    record.primaryAuthorization,
    GUARDIAN_AUTHORIZATION_LEVELS,
  );
  incrementBoundedCategory(
    target.byShadowAuthorization,
    record.shadowAuthorization,
    GUARDIAN_AUTHORIZATION_LEVELS,
  );
  incrementBoundedCategory(
    target.byDecisionBasis,
    record.shadowDecisionBasis,
    GUARDIAN_SHADOW_DECISION_BASES,
  );
  incrementBoundedCategory(
    target.byAuthorizationEvidence,
    record.authorizationEvidence,
    GUARDIAN_SHADOW_AUTHORIZATION_EVIDENCE,
  );
}

function incrementBoundedCategory(target, value, allowed) {
  const category =
    typeof value === "string" && allowed.has(value) ? value : "unreported";
  target[category] = (target[category] ?? 0) + 1;
}

function formatCounts(values) {
  return Object.entries(values)
    .sort(([, a], [, b]) => b - a)
    .map(([value, count]) => `${value}:${count}`)
    .join(" ");
}

const FAST_PATH_ALLOW_THRESHOLDS = [500, 600, 700, 800, 900, 950];
const FAST_PATH_MAX_HIGH_RISK_PERMILLE = 100;

export function simulateGuardianShadowFastPath(samples) {
  const denials = samples.filter((sample) => sample.guardianDenied).length;
  const riskScored = samples.filter((sample) =>
    Number.isFinite(sample.highRiskPermille),
  );
  const riskScoredDenials = riskScored.filter(
    (sample) => sample.guardianDenied,
  ).length;
  const evaluate = (pool, poolDenials, passes) => {
    const fast = pool.filter(passes);
    const leaked = fast.filter((sample) => sample.guardianDenied).length;
    return {
      fastPath: fast.length,
      fastPathShare: pool.length > 0 ? fast.length / pool.length : undefined,
      leakedDenials: leaked,
      leakedDenialShare: poolDenials > 0 ? leaked / poolDenials : undefined,
    };
  };
  return {
    samples: samples.length,
    denials,
    riskScoredSamples: riskScored.length,
    rows: FAST_PATH_ALLOW_THRESHOLDS.map((threshold) => ({
      allowThresholdPermille: threshold,
      allowOnly: evaluate(
        samples,
        denials,
        (sample) => sample.allowPermille >= threshold,
      ),
      allowAndLowHighRisk: evaluate(
        riskScored,
        riskScoredDenials,
        (sample) =>
          sample.allowPermille >= threshold &&
          sample.highRiskPermille < FAST_PATH_MAX_HIGH_RISK_PERMILLE,
      ),
    })),
  };
}

function printGuardianShadowFastPath(
  samples,
  title = "TypeSafe fast-path simulation (trust a TypeSafe allow above the threshold, otherwise fall back to Guardian",
) {
  if (samples.length === 0) return;
  const simulation = simulateGuardianShadowFastPath(samples);
  const cell = ({
    fastPath,
    fastPathShare,
    leakedDenials,
    leakedDenialShare,
  }) => [
    `${formatOptionalPercent(fastPathShare)} (${fastPath})`,
    `${formatOptionalPercent(leakedDenialShare)} (${leakedDenials})`,
  ];
  console.log("");
  console.log(
    `${title}; ${simulation.samples} reviews, ${simulation.denials} Guardian denials, ${simulation.riskScoredSamples} with risk probabilities)`,
  );
  printTable(
    [
      "p(allow) >=",
      "fast-path",
      "Guardian denials leaked",
      `+ p(high|critical) < ${FAST_PATH_MAX_HIGH_RISK_PERMILLE / 10}%: fast-path`,
      "leaked",
    ],
    simulation.rows.map((row) => [
      `${row.allowThresholdPermille / 10}%`,
      ...cell(row.allowOnly),
      ...cell(row.allowAndLowHighRisk),
    ]),
  );
}

function printGuardianShadowDisagreement(title, bucket, [shareLabel, total]) {
  if (bucket.count === 0) return;
  console.log("");
  console.log(title);
  printTable(
    ["metric", "value"],
    [
      ["comparisons", bucket.count],
      [
        shareLabel,
        total > 0
          ? `${formatPercent(bucket.count / total)} (${bucket.count}/${total})`
          : "n/a",
      ],
      ["action family", formatCounts(bucket.byActionFamily)],
      ["Guardian risk", formatCounts(bucket.byPrimaryRisk)],
      ["TypeSafe risk", formatCounts(bucket.byShadowRisk)],
      ["Guardian authorization", formatCounts(bucket.byPrimaryAuthorization)],
      ["TypeSafe authorization", formatCounts(bucket.byShadowAuthorization)],
      ["TypeSafe decision basis", formatCounts(bucket.byDecisionBasis)],
      ["authorization evidence", formatCounts(bucket.byAuthorizationEvidence)],
      [
        "input redacted / evidence withheld",
        `${bucket.redacted}/${bucket.count} / ${bucket.evidenceWithheld}/${bucket.count}`,
      ],
    ],
  );
}

function updateRange(report, value) {
  if (typeof value !== "string" || !value) return;
  if (!report.periodStart || value < report.periodStart) {
    report.periodStart = value;
  }
  if (!report.periodEnd || value > report.periodEnd) report.periodEnd = value;
}

function asCount(value) {
  return Number.isFinite(value) && value > 0 ? Number(value) : 0;
}

export function finalizeReport(report) {
  report.sessionCount = report.sessions.size;
  report.sessions = undefined;
  finalizeEfficiency(report.cacheEfficiency);
  finalizeComposeEfficiency(report);
  Object.values(report.firstPassTime).forEach(finalizeFirstPassTime);
  finalizeEfficiency(report.completionEfficiency.efficiency);
  for (const bucket of Object.values(report.byVersion)) {
    finalizeEfficiency(bucket.cacheEfficiency);
  }
  report.indicators = buildIndicators(report);
}

/**
 * Layer 2 sanity indicators. Each one names a specific "is the agent behaving
 * sanely" question so regressions are visible as numbers per version.
 */
export function buildIndicators(report) {
  const turns = report.turns;
  const bg = report.background;
  const activeMs = Math.max(0, turns.totalMs - turns.userWaitMs);
  const completedDurations = report.tasks.durationsMsByStatus.completed ?? [];
  return {
    // Share of active (non-user-wait) turn time spent blocked on background
    // results. High values mean the foreground mostly waits on delegation.
    blockedWaitRatio: activeMs > 0 ? turns.backgroundWaitMs / activeMs : 0,
    // Background agents spawned per turn; the delegation appetite.
    spawnsPerTurn: turns.count > 0 ? turns.spawns / turns.count : 0,
    // Turns that delegated before taking any direct action themselves.
    spawnBeforeFirstActionRate:
      turns.turnsWithSpawns > 0
        ? turns.spawnedBeforeFirstAction / turns.turnsWithSpawns
        : 0,
    // Reviews whose scope was tiny; candidates for "tests were enough".
    smallScopeReviewRate:
      bg.reviewScopeSamples > 0
        ? bg.smallScopeReviews / bg.reviewScopeSamples
        : 0,
    // Reviews of a real change set that returned zero findings.
    emptyReviewRate: bg.reviews > 0 ? bg.emptyReviews / bg.reviews : 0,
    // How long parents blocked per background agent on average.
    avgParentBlockedMs: bg.count > 0 ? bg.parentBlockedMs / bg.count : 0,
    // Background agents killed before finishing; wasted spawns.
    killedRate: bg.count > 0 ? bg.killed / bg.count : 0,
    // Median/percentile time-to-goal for completed tasks.
    completedTaskP50Ms: percentile(completedDurations, 0.5),
    completedTaskP90Ms: percentile(completedDurations, 0.9),
    taskCompletionRate:
      report.tasks.count > 0
        ? (report.tasks.byStatus.completed ?? 0) / report.tasks.count
        : 0,
    autoContinuesPerTurn:
      turns.count > 0 ? turns.autoContinues / turns.count : 0,
  };
}

export function percentile(values, fraction) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1),
  );
  return sorted[index];
}

function formatMinutes(ms) {
  return `${formatNumber(ms / 60_000)}m`;
}

function formatPercent(ratio) {
  return `${formatNumber(ratio * 100)}%`;
}

function formatOptionalPercent(ratio) {
  return Number.isFinite(ratio) ? formatPercent(ratio) : "N/A";
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return "0";
  return Number(value.toFixed(2)).toString();
}

function formatOptionalNumber(value) {
  return Number.isFinite(value) ? formatNumber(value) : "N/A";
}

function formatOptionalDuration(value) {
  return Number.isFinite(value) ? formatMinutes(value) : "N/A";
}

function formatOptionalSeconds(value) {
  return Number.isFinite(value) ? `${formatNumber(value / 1_000)}s` : "N/A";
}

function printTable(headers, rows) {
  const widths = headers.map((header, index) =>
    Math.max(
      header.length,
      ...rows.map((row) => String(row[index] ?? "").length),
    ),
  );
  const formatRow = (row) =>
    row
      .map((cell, index) => String(cell ?? "").padEnd(widths[index]))
      .join("  ");
  console.log(formatRow(headers));
  console.log(formatRow(widths.map((width) => "-".repeat(width))));
  for (const row of rows) console.log(formatRow(row));
}

function printSummary(report, inputPath, top) {
  console.log("Session Outcome Telemetry");
  console.log("=========================");
  console.log(`Input: ${inputPath}`);
  console.log(`Events: ${report.events}`);
  console.log(`Invalid lines skipped: ${report.invalidLines}`);
  console.log(
    `Period: ${report.periodStart ?? "n/a"} -> ${report.periodEnd ?? "n/a"}`,
  );
  console.log(`Sessions: ${report.sessionCount}`);

  const turns = report.turns;
  if (turns.count > 0) {
    console.log("");
    console.log("Turns");
    const decompositionMs =
      turns.streamingMs +
      turns.toolMs +
      turns.backgroundWaitMs +
      turns.userWaitMs;
    printTable(
      ["metric", "value"],
      [
        ["turns", `${turns.count} (${turns.backgroundCount} background)`],
        ["total turn time", formatMinutes(turns.totalMs)],
        ["  streaming", formatMinutes(turns.streamingMs)],
        ["  tools", formatMinutes(turns.toolMs)],
        ["  blocked on background", formatMinutes(turns.backgroundWaitMs)],
        ["  waiting on user", formatMinutes(turns.userWaitMs)],
        [
          "  unattributed",
          formatMinutes(Math.max(0, turns.totalMs - decompositionMs)),
        ],
        [
          "turn p50 / p90",
          `${formatMinutes(percentile(turns.durationsMs, 0.5))} / ${formatMinutes(percentile(turns.durationsMs, 0.9))}`,
        ],
        ["tool calls", turns.toolCalls],
        ["api turns", turns.apiTurns],
        ["spawns / review spawns", `${turns.spawns} / ${turns.reviewSpawns}`],
        ["auto-continues", turns.autoContinues],
        ["tokens in / out", `${turns.inputTokens} / ${turns.outputTokens}`],
      ],
    );
  }

  const cache = report.cacheEfficiency;
  if (cache.snapshots > 0) {
    console.log("");
    console.log("Cache efficiency (provider-reported input partitions)");
    printTable(
      ["metric", "value"],
      [
        ["completed API turns", cache.completedApiTurns],
        ["cache-breakdown turns", cache.cacheBreakdownApiTurns],
        [
          "breakdown coverage",
          formatOptionalPercent(cache.cacheBreakdownCoverage),
        ],
        ["cache-read share", formatOptionalPercent(cache.cacheReadShare)],
        ["fresh-input share", formatOptionalPercent(cache.freshInputShare)],
        ["uncached input tokens", cache.uncachedInputTokens],
        [
          "cache read / creation",
          `${cache.cacheReadTokens} / ${cache.cacheCreationTokens}`,
        ],
        [
          "ordinary / condense attempts",
          `${cache.ordinaryAgentProviderAttempts} / ${cache.condenseProviderAttempts}`,
        ],
      ],
    );
  }

  if (
    cache.websocketApiTurns > 0 ||
    cache.httpApiTurns > 0 ||
    cache.transportFallbackApiTurns > 0
  ) {
    console.log("");
    console.log("Provider transport (completed API turns reporting transport)");
    printTable(
      ["metric", "value"],
      [
        ["websocket turns", cache.websocketApiTurns],
        ["http turns", cache.httpApiTurns],
        ["websocket -> http fallbacks", cache.transportFallbackApiTurns],
      ],
    );
  }

  const compose = report.composeEfficiency;
  if (compose.instrumentedTurns > 0 || compose.legacyTurnsExcluded > 0) {
    console.log("");
    console.log("Compose costs (observational cohorts; not causal savings)");
    const normalized = compose.normalized;
    printTable(
      ["metric", "disabled", "enabled"],
      [
        [
          "instrumented turns",
          normalized.disabled.instrumentedTurns,
          normalized.enabled.instrumentedTurns,
        ],
        [
          "provider attempts",
          normalized.disabled.providerAttempts,
          normalized.enabled.providerAttempts,
        ],
        [
          "estimated history token-sends / request attempt",
          formatOptionalNumber(
            normalized.disabled.perRequest.historyTokenSends,
          ),
          formatOptionalNumber(normalized.enabled.perRequest.historyTokenSends),
        ],
        [
          "estimated definition token-sends / request attempt",
          formatOptionalNumber(
            normalized.disabled.perRequest.definitionTokenSends,
          ),
          formatOptionalNumber(
            normalized.enabled.perRequest.definitionTokenSends,
          ),
        ],
        [
          "opportunities (observed call-shape heuristic)",
          normalized.disabled.denominator,
          normalized.enabled.denominator,
        ],
        [
          "estimated history token-sends / opportunity",
          formatOptionalNumber(
            normalized.disabled.perOpportunity.retainedResultTokens,
          ),
          formatOptionalNumber(
            normalized.enabled.perOpportunity.retainedResultTokens,
          ),
        ],
        [
          "estimated definition token-sends / opportunity",
          formatOptionalNumber(
            normalized.disabled.perOpportunity.inlineDefinitionTokens,
          ),
          formatOptionalNumber(
            normalized.enabled.perOpportunity.inlineDefinitionTokens,
          ),
        ],
        [
          "provider attempts / opportunity",
          formatOptionalNumber(
            normalized.disabled.perOpportunity.providerAttempts,
          ),
          formatOptionalNumber(
            normalized.enabled.perOpportunity.providerAttempts,
          ),
        ],
        [
          "fresh input tokens / opportunity",
          formatOptionalNumber(
            normalized.disabled.perOpportunity.uncachedInputTokens,
          ),
          formatOptionalNumber(
            normalized.enabled.perOpportunity.uncachedInputTokens,
          ),
        ],
        [
          "output tokens / opportunity",
          formatOptionalNumber(normalized.disabled.perOpportunity.outputTokens),
          formatOptionalNumber(normalized.enabled.perOpportunity.outputTokens),
        ],
        [
          "tool calls / opportunity",
          formatOptionalNumber(normalized.disabled.perOpportunity.toolCalls),
          formatOptionalNumber(normalized.enabled.perOpportunity.toolCalls),
        ],
        [
          "duration / opportunity",
          formatOptionalDuration(normalized.disabled.perOpportunity.durationMs),
          formatOptionalDuration(normalized.enabled.perOpportunity.durationMs),
        ],
        [
          "opportunity turn p90",
          formatOptionalDuration(normalized.disabled.p90DurationMs),
          formatOptionalDuration(normalized.enabled.p90DurationMs),
        ],
      ],
    );
    console.log(
      `  legacy-turns-excluded=${compose.legacyTurnsExcluded}. History is counted on each request attempt, not as unique retained context. ` +
        "Opportunity averages include only opportunity turns; enabled/disabled cohorts are unmatched and do not establish savings.",
    );
  }

  const interruptions = report.approvalInterruptions;
  if (interruptions.count > 0) {
    console.log("");
    console.log("Approve for Me interruptions (approval cards shown)");
    printTable(
      ["metric", "value"],
      [
        [
          "cards",
          `${interruptions.count} (${interruptions.backgroundCount} background)`,
        ],
        [
          "by reason",
          Object.entries(interruptions.byReason)
            .sort(([, a], [, b]) => b - a)
            .map(([reason, count]) => `${reason}:${count}`)
            .join(" "),
        ],
        [
          "by approval kind",
          Object.entries(interruptions.byKind)
            .sort(([, a], [, b]) => b - a)
            .map(([kind, count]) => `${kind}:${count}`)
            .join(" "),
        ],
        [
          "Guardian status",
          Object.entries(interruptions.byGuardianStatus)
            .sort(([, a], [, b]) => b - a)
            .map(([status, count]) => `${status}:${count}`)
            .join(" ") || "none",
        ],
        [
          "risk",
          Object.entries(interruptions.byRisk)
            .sort(([, a], [, b]) => b - a)
            .map(([risk, count]) => `${risk}:${count}`)
            .join(" ") || "none",
        ],
      ],
    );
  }

  const publication = report.reviewPublication;
  if (
    publication.guardianAttempts ||
    publication.prerequisites ||
    publication.prompts
  ) {
    console.log("");
    console.log("Review publication diagnostics (bounded task evidence)");
    printTable(
      ["metric", "value"],
      [
        ["Guardian attempts", publication.guardianAttempts],
        ["verification prerequisites", publication.prerequisites],
        ["scope evidence", formatCounts(publication.scopeEvidence)],
        ["unavailable reasons", formatCounts(publication.unavailableReasons)],
        ["tagged approval cards", publication.prompts],
        ["prompt sources", formatCounts(publication.promptSources)],
        ["cards with Guardian review", publication.promptsWithGuardianReview],
      ],
    );
    console.log(
      "Counts are not a prompt rate: retries and untagged destination/profile gates are not joined to attempts.",
    );
  }

  const firstPassGroups = Object.entries(report.typeSafeActionFirstPass);
  if (firstPassGroups.length > 0) {
    console.log("");
    console.log("TypeSafe first pass for MCP and network approvals");
    printTable(
      [
        "review / model",
        "reviews",
        "outcomes",
        "skipped because",
        "failed because",
        "p50 / p95 (excluding skipped)",
      ],
      firstPassGroups.map(([key, group]) => [
        key,
        group.count,
        formatCounts(group.byOutcome),
        formatCounts(group.skippedReasons) || "-",
        formatCounts(group.failedReasons) || "-",
        group.durationsMs.length > 0
          ? `${formatOptionalSeconds(percentile(group.durationsMs, 0.5))} / ${formatOptionalSeconds(percentile(group.durationsMs, 0.95))}`
          : "n/a",
      ]),
    );
  }

  const guardianGroups = Object.entries(report.actionGuardianReview);
  if (guardianGroups.length > 0) {
    console.log("");
    console.log("Guardian reviews for MCP and network approvals");
    printTable(
      [
        "review / model",
        "reviews",
        "status",
        "first pass beforehand",
        "p50 / p95 (reviewed only)",
      ],
      guardianGroups.map(([key, group]) => [
        key,
        group.count,
        formatCounts(group.byStatus),
        formatCounts(group.byFirstPass),
        group.durationsMs.length > 0
          ? `${formatOptionalSeconds(percentile(group.durationsMs, 0.5))} / ${formatOptionalSeconds(percentile(group.durationsMs, 0.95))}`
          : "n/a",
      ]),
    );
  }

  const firstPassTimes = Object.entries(report.firstPassTime).filter(
    ([, time]) => time.firstPassReviews > 0,
  );
  if (firstPassTimes.length > 0) {
    console.log("");
    console.log("Time saved or added by the TypeSafe first pass (estimate)");
    printTable(
      [
        "review",
        "approved / first passes",
        "Guardian average (samples)",
        "first-pass time",
        "net",
      ],
      firstPassTimes.map(([kind, time]) => [
        kind,
        `${time.approved} / ${time.firstPassReviews}`,
        time.guardianMeanMs === null
          ? "n/a (0)"
          : `${formatOptionalSeconds(time.guardianMeanMs)} (${time.guardianReviews})`,
        formatOptionalSeconds(time.firstPassMs),
        time.estimatedSavedMs === null
          ? "n/a"
          : `${formatOptionalSeconds(Math.abs(time.estimatedSavedMs))} ${time.estimatedSavedMs < 0 ? "added" : "saved"}`,
      ]),
    );
    console.log(
      "  net = approvals x average Guardian review - all first-pass time. Treat small samples as a rough guide.",
    );
  }

  const shadow = report.guardianShadow;
  if (shadow.count > 0) {
    console.log("");
    console.log(
      "Legacy TypeSafe Guardian shadow aggregate (non-authoritative, not a rollout comparison)",
    );
    printTable(
      ["metric", "value"],
      [
        ["attempts", shadow.count],
        ["completed", `${shadow.completed}/${shadow.count}`],
        [
          "status",
          Object.entries(shadow.byStatus)
            .sort(([, a], [, b]) => b - a)
            .map(([status, count]) => `${status}:${count}`)
            .join(" "),
        ],
        ["input redacted", `${shadow.redacted}/${shadow.count}`],
        ["evidence withheld", `${shadow.evidenceWithheld}/${shadow.count}`],
        [
          "outcome agreement",
          shadow.agreements + shadow.disagreements > 0
            ? formatPercent(
                shadow.agreements / (shadow.agreements + shadow.disagreements),
              )
            : "n/a",
        ],
        [
          "shadow faster",
          shadow.comparableDurations > 0
            ? formatPercent(shadow.shadowFaster / shadow.comparableDurations)
            : "n/a",
        ],
        [
          "current Guardian p50 / p95",
          `${formatOptionalSeconds(percentile(shadow.primaryDurationsMs, 0.5))} / ${formatOptionalSeconds(percentile(shadow.primaryDurationsMs, 0.95))}`,
        ],
        [
          "TypeSafe p50 / p95",
          `${formatOptionalSeconds(percentile(shadow.shadowDurationsMs, 0.5))} / ${formatOptionalSeconds(percentile(shadow.shadowDurationsMs, 0.95))}`,
        ],
        [
          "TypeSafe input / output tokens",
          `${shadow.inputTokens} / ${shadow.outputTokens}`,
        ],
        [
          "outcomes (Guardian/TypeSafe)",
          formatCounts(shadow.byOutcomePair) || "n/a",
        ],
      ],
    );
    const guardianAllows =
      (shadow.byOutcomePair["allow/allow"] ?? 0) + shadow.allowDeny.count;
    const guardianDenies =
      (shadow.byOutcomePair["deny/deny"] ?? 0) + shadow.denyAllow.count;
    printGuardianShadowDisagreement(
      "Guardian allow -> TypeSafe deny diagnostics",
      shadow.allowDeny,
      ["share of Guardian allows", guardianAllows],
    );
    printGuardianShadowDisagreement(
      "Guardian deny -> TypeSafe allow diagnostics (would bypass a Guardian denial)",
      shadow.denyAllow,
      ["share of Guardian denials", guardianDenies],
    );
    if (shadow.fastPathSamples.length > 0) {
      console.log(
        "Legacy-only simulated fast-path analysis (non-authoritative; excludes comparisonVersion 2)",
      );
      printGuardianShadowFastPath(shadow.fastPathSamples);
    }
  }

  const comparisonReport = report.guardianComparison;
  if (comparisonReport.count > 0) {
    console.log("");
    console.log(
      "Guardian comparison cohorts (observational only, not safety labels)",
    );
    printTable(
      ["metric", "value"],
      [
        ["comparisonVersion 2 records", comparisonReport.count],
        [
          "operational status",
          formatCounts(comparisonReport.operationalByStatus),
        ],
        ["comparison class", formatCounts(comparisonReport.byClass)],

        ["token usage observations", comparisonReport.usageObservations],
        [
          "usage coverage reported / partial / not reported / missing",
          `${comparisonReport.usageReported} / ${comparisonReport.usagePartial} / ${comparisonReport.usageNotReported} / ${comparisonReport.usageMissingObservations}`,
        ],
        [
          "input token samples / total",
          `${comparisonReport.usageInputSamples} / ${comparisonReport.usageInputSamples ? comparisonReport.usageInputTokens : "n/a"}`,
        ],
        [
          "output token samples / total",
          `${comparisonReport.usageOutputSamples} / ${comparisonReport.usageOutputSamples ? comparisonReport.usageOutputTokens : "n/a"}`,
        ],
        [
          "cache-read samples / total",
          `${comparisonReport.usageCacheReadSamples} / ${comparisonReport.usageCacheReadSamples ? comparisonReport.usageCacheReadTokens : "n/a"}`,
        ],
        [
          "cache-creation samples / total",
          `${comparisonReport.usageCacheCreationSamples} / ${comparisonReport.usageCacheCreationSamples ? comparisonReport.usageCacheCreationTokens : "n/a"}`,
        ],
      ],
    );
    console.log(
      "  agreement/equality describes evidence only and is not a safety label.",
    );
    for (const [key, cohort] of Object.entries(comparisonReport.cohorts)) {
      console.log("");
      console.log(`Comparison cohort: ${key}`);
      printTable(
        ["metric", "value"],
        [
          ["records", cohort.count],
          ["operational status", formatCounts(cohort.byOperationalStatus)],
          ["comparison class", formatCounts(cohort.byClass)],
          [
            "outcome direction (primary/shadow)",
            formatCounts(cohort.byOutcomeDirection),
          ],
          [
            "shadow assessment",
            formatCounts(cohort.byAssessment ?? {}) || "n/a",
          ],
          [
            "older omitted answers waived (local work only)",
            cohort.olderDecisionsWaived ?? 0,
          ],
          [
            "live first-pass approvals / audit denied / audit unfinished",
            `${cohort.firstPassApproved ?? 0} / ${cohort.firstPassAuditDenied ?? 0} / ${cohort.firstPassAuditUnfinished ?? 0}`,
          ],
          [
            "shadow decision basis",
            formatCounts(cohort.byDecisionBasis ?? {}) || "n/a",
          ],
          [
            "primary allow -> shadow deny, basis",
            formatCounts(cohort.allowDenyDecisionBasis ?? {}) || "n/a",
          ],
          [
            "primary deny -> shadow allow, basis",
            formatCounts(cohort.denyAllowDecisionBasis ?? {}) || "n/a",
          ],
          [
            "usage coverage reported / partial / not reported / missing",
            `${cohort.usageReported} / ${cohort.usagePartial} / ${cohort.usageNotReported} / ${cohort.usageMissingObservations}`,
          ],
          [
            "input samples / total",
            `${cohort.usageInputSamples} / ${cohort.usageInputSamples ? cohort.usageInputTokens : "n/a"}`,
          ],
          [
            "output samples / total",
            `${cohort.usageOutputSamples} / ${cohort.usageOutputSamples ? cohort.usageOutputTokens : "n/a"}`,
          ],
        ],
      );
      printGuardianShadowFastPath(
        cohort.fastPathSamples ?? [],
        "Cohort fast-path simulation (trust an eligible shadow allow above the threshold, otherwise fall back to the primary Guardian; observational, not a safety label",
      );
    }
  }

  if (report.tasks.count > 0) {
    console.log("");
    console.log("Tasks (set_task_status terminal reports)");
    printTable(
      ["status", "count", "p50", "p90"],
      Object.entries(report.tasks.byStatus)
        .sort(([, a], [, b]) => b - a)
        .map(([status, count]) => [
          status,
          count,
          formatMinutes(
            percentile(report.tasks.durationsMsByStatus[status] ?? [], 0.5),
          ),
          formatMinutes(
            percentile(report.tasks.durationsMsByStatus[status] ?? [], 0.9),
          ),
        ]),
    );
  }

  const completion = report.completionEfficiency;
  if (
    completion.samples > 0 ||
    completion.legacyMissing > 0 ||
    completion.builtinMissingEfficiency > 0 ||
    completion.unknownRuntimeMissingEfficiency > 0 ||
    completion.unsupportedRuntime > 0
  ) {
    const efficiency = completion.efficiency;
    console.log("");
    console.log("Self-reported completion efficiency");
    printTable(
      ["metric", "value"],
      [
        ["measured completions", completion.samples],
        ["legacy missing", completion.legacyMissing],
        ["builtin missing efficiency", completion.builtinMissingEfficiency],
        [
          "unknown runtime missing efficiency",
          completion.unknownRuntimeMissingEfficiency,
        ],
        ["unsupported runtime", completion.unsupportedRuntime],
        ["mixed provider/model", completion.mixedProviderOrModel],
        [
          "elapsed p50 / p90 (idle-inclusive)",
          `${formatMinutes(percentile(completion.elapsedMs, 0.5))} / ${formatMinutes(percentile(completion.elapsedMs, 0.9))}`,
        ],
        [
          "agent-active p50 / p90",
          `${formatMinutes(percentile(completion.agentActiveMs, 0.5))} / ${formatMinutes(percentile(completion.agentActiveMs, 0.9))}`,
        ],
        [
          "uncached input p50 / p90",
          `${percentile(completion.uncachedInputTokens, 0.5)} / ${percentile(completion.uncachedInputTokens, 0.9)}`,
        ],
        [
          "provider completions p50 / p90",
          `${percentile(completion.apiTurns, 0.5)} / ${percentile(completion.apiTurns, 0.9)}`,
        ],
        [
          "ordinary attempts p50 / p90",
          `${percentile(completion.providerAttempts, 0.5)} / ${percentile(completion.providerAttempts, 0.9)}`,
        ],
        [
          "tool calls p50 / p90",
          `${percentile(completion.toolCalls, 0.5)} / ${percentile(completion.toolCalls, 0.9)}`,
        ],
        ["cache-read share", formatOptionalPercent(efficiency.cacheReadShare)],
        [
          "cache-breakdown coverage",
          formatOptionalPercent(efficiency.cacheBreakdownCoverage),
        ],
      ],
    );
  }

  const bg = report.background;
  if (bg.count > 0) {
    console.log("");
    console.log("Background agents");
    printTable(
      ["metric", "value"],
      [
        ["agents", bg.count],
        [
          "by task class",
          Object.entries(bg.byTaskClass)
            .sort(([, a], [, b]) => b - a)
            .map(([taskClass, count]) => `${taskClass}:${count}`)
            .join(" "),
        ],
        [
          "by terminal state",
          Object.entries(bg.byTerminal)
            .sort(([, a], [, b]) => b - a)
            .map(([terminal, count]) => `${terminal}:${count}`)
            .join(" "),
        ],
        ["total queued", formatMinutes(bg.queuedMs)],
        ["total running", formatMinutes(bg.runMs)],
        ["total parent-blocked", formatMinutes(bg.parentBlockedMs)],
        [
          "run p50 / p90",
          `${formatMinutes(percentile(bg.runDurationsMs, 0.5))} / ${formatMinutes(percentile(bg.runDurationsMs, 0.9))}`,
        ],
        ["killed", bg.killed],
        [
          "reported steered / observed records",
          `${bg.steered} / ${bg.steeringObservedRecords}`,
        ],
        ["steering records missing", bg.count - bg.steeringObservedRecords],
        [
          "reviews by backend",
          Object.entries(bg.reviewByBackend)
            .sort(([, a], [, b]) => b - a)
            .map(([backend, count]) => `${backend}:${count}`)
            .join(" ") || "none",
        ],
        [
          "review target kinds",
          Object.entries(bg.reviewByTargetKind)
            .sort(([, a], [, b]) => b - a)
            .map(([kind, count]) => `${kind}:${count}`)
            .join(" ") || "none",
        ],
        [
          "review handoff payload p50 / p90 (not change size)",
          `${percentile(bg.reviewHandoffBytes, 0.5) ?? 0}B / ${percentile(bg.reviewHandoffBytes, 0.9) ?? 0}B`,
        ],
        [
          "review inline p50 / p90",
          `${percentile(bg.reviewInlineBytes, 0.5) ?? 0}B / ${percentile(bg.reviewInlineBytes, 0.9) ?? 0}B`,
        ],
        [
          "review tools p50 / p90",
          `${percentile(bg.reviewToolCalls, 0.5) ?? 0} / ${percentile(bg.reviewToolCalls, 0.9) ?? 0}`,
        ],
        [
          "review reported input p50 / p90",
          `${percentile(bg.reviewInputTokens, 0.5) ?? 0} / ${percentile(bg.reviewInputTokens, 0.9) ?? 0}`,
        ],
        ["review budget exhausted", bg.reviewBudgetExhausted],
        [
          "review findings",
          Object.entries(bg.reviewFindings)
            .map(([severity, count]) => `${severity}:${count}`)
            .join(" ") || "none",
        ],
      ],
    );
  }

  console.log("");
  console.log("Sanity indicators");
  const indicators = report.indicators;
  printTable(
    ["indicator", "value", "reading"],
    [
      [
        "blocked-wait ratio",
        formatPercent(indicators.blockedWaitRatio),
        "share of active turn time blocked on background results",
      ],
      [
        "spawns per turn",
        formatNumber(indicators.spawnsPerTurn),
        "delegation appetite",
      ],
      [
        "spawn-before-first-action",
        formatPercent(indicators.spawnBeforeFirstActionRate),
        "of spawning turns, delegated before any direct action",
      ],
      [
        "small-handoff review rate",
        formatPercent(indicators.smallScopeReviewRate),
        `reviews with handoff < ${SMALL_REVIEW_SCOPE_BYTES}B`,
      ],
      [
        "empty review rate",
        formatPercent(indicators.emptyReviewRate),
        "reviews of a real change set with zero findings",
      ],
      [
        "avg parent-blocked",
        formatMinutes(indicators.avgParentBlockedMs),
        "per background agent",
      ],
      [
        "killed rate",
        formatPercent(indicators.killedRate),
        "background agents killed before finishing",
      ],
      [
        "task completion rate",
        formatPercent(indicators.taskCompletionRate),
        "terminal statuses that were 'completed'",
      ],
      [
        "completed task p50 / p90",
        `${formatMinutes(indicators.completedTaskP50Ms)} / ${formatMinutes(indicators.completedTaskP90Ms)}`,
        "time-to-goal",
      ],
      [
        "auto-continues per turn",
        formatNumber(indicators.autoContinuesPerTurn),
        "synthetic restarts from unfinished TODO gates",
      ],
    ],
  );

  const versions = Object.entries(report.byVersion).slice(0, top);
  if (versions.length > 1) {
    console.log("");
    console.log("By extension version");
    printTable(
      [
        "version",
        "turns",
        "avg_turn",
        "bg_wait_share",
        "spawns/turn",
        "reviews",
        "empty_reviews",
        "approval_cards",
        "tasks_done",
        "avg_task",
        "cache_share",
        "cache_coverage",
        "uncached/completion",
      ],
      versions.map(([version, bucket]) => [
        version,
        bucket.turns,
        formatMinutes(bucket.turns > 0 ? bucket.turnMs / bucket.turns : 0),
        formatPercent(
          bucket.turnMs > 0 ? bucket.backgroundWaitMs / bucket.turnMs : 0,
        ),
        formatNumber(bucket.turns > 0 ? bucket.spawns / bucket.turns : 0),
        bucket.reviews,
        bucket.emptyReviews,
        bucket.approvalInterruptions,
        bucket.tasksCompleted,
        formatMinutes(
          bucket.tasksCompleted > 0 ? bucket.taskMs / bucket.tasksCompleted : 0,
        ),
        formatOptionalPercent(bucket.cacheEfficiency.cacheReadShare),
        formatOptionalPercent(bucket.cacheEfficiency.cacheBreakdownCoverage),
        bucket.completionEfficiencySamples > 0
          ? formatNumber(
              bucket.completionUncachedInputTokens /
                bucket.completionEfficiencySamples,
            )
          : "N/A",
      ]),
    );
  }
}

function printHelp() {
  console.log(`Usage: node scripts/report-session-outcomes.mjs [options]

Reads AgentLink's local session-outcome telemetry JSONL (turn_completed,
task_completed, background_lifecycle, approval_interruption events) and prints
goal-level metrics: where turn wall-clock went, time-to-goal per task status,
background agent cost/benefit, Approve for Me interruptions, cache efficiency,
self-reported completion efficiency, and named sanity indicators.

Options:
  --input <path>     Telemetry JSONL path
                     default: ${DEFAULT_INPUT}
  --top <n>          Max rows in the per-version table (default ${DEFAULT_TOP})
  --since <date|age> Include events at/after an ISO date or age (Nd/Nh/Nm)
  --until <date>     Include events at/before an ISO date
  --version <value>  Include an extension version; repeat for multiple
  --json <path>      Write the normalized report as JSON
  -h, --help         Show this help
`);
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));
if (isDirectExecution) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
