// One serial budget for both arms. Never execute proposed tools.
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  evalConfig,
  harnessRevision,
  selectEvalTasks,
  startInjectedProbe,
  summarizeTrials,
  writeEvalReport,
  type Trial,
  type RequestKind,
  type ProbeClient,
} from "./evalModelClient.js";
import {
  GOLDEN_TASKS,
  gradeGoldenTask,
  isTodoOnlyReply,
  todoStubResult,
  effectiveToolName,
  effectiveInput,
  disclosureChecks,
  gradeInWorkspace,
  nonBlank,
  workspacePath,
  type ObservedToolCall,
} from "./goldenTasks.js";
import { TODO_PROBES, gradeTodoProbe } from "./todoTasks.js";

export interface Proposal {
  version: number;
  schedule?: string;
  dryRun: boolean;
  variant: string;
  expectedProfile: string;
  models: {
    label: string;
    model: string;
    transport: string;
    reasoningEffort: string;
  }[];
  arms: string[];
  runs: number;
  concurrency: number;
  maxRequests: number;
  routing: string[];
  todos: string[];
  instructions: string;
  skill: string;
}
export interface Decision {
  arm: string;
  taskId: string;
  run: number;
  kind: RequestKind;
}
type Sample = Trial & {
  decisionIndex: number;
  requestKinds: RequestKind[];
  tools: string[];
  followUp: boolean;
};
function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Stable fixture call IDs are intentional here. Hash the entire translated JSON
// body, including history and wire tools, not per-dispatch headers or credentials.
export function requestFingerprint(body: unknown) {
  // Object order is not semantic. Preserve array order and all argument strings.
  return createHash("sha256")
    .update(
      JSON.stringify(body, (_key, value: unknown) =>
        value && typeof value === "object" && !Array.isArray(value)
          ? Object.fromEntries(
              Object.entries(value).sort(([a], [b]) =>
                a < b ? -1 : a > b ? 1 : 0,
              ),
            )
          : value,
      ),
    )
    .digest("hex");
}

// Responses Lite puts the translated functions in a developer namespace.
export function hasPilotTools(body: { input?: unknown; tools?: unknown }) {
  const names = new Set<string>();
  function collect(tools: unknown) {
    if (!Array.isArray(tools)) return;
    for (const tool of tools) {
      if (tool?.type === "function") names.add(tool.name);
      if (tool?.type === "namespace" && tool.name === "functions")
        collect(tool.tools);
    }
  }
  collect(body.tools);
  if (Array.isArray(body.input))
    for (const item of body.input) {
      if (item?.type === "additional_tools" && item.role === "developer")
        collect(item.tools);
    }
  return [
    "read_file",
    "search_files",
    "execute_command",
    "find_native_tools",
    "todo_write",
    "set_task_status",
  ].every((name) => names.has(name));
}

// Closed labels only. Never copy paths, commands, selectors or edit bodies into reports.
function targetClass(path: unknown) {
  if (!nonBlank(path) || path.includes("\0")) return "invalid-path";
  const target = workspacePath(path);
  if (!target) return "outside-workspace";
  switch (target) {
    case "scripts/report-session-outcomes.test.mjs":
      return "report-test";
    case "scripts/fixtures/session-outcomes.jsonl":
      return "report-fixture";
    case "scripts/report-session-outcomes.mjs":
      return "report-source";
    case "src/shared/randomId.test.ts":
      return "requested-test";
    case "src/shared/randomId.ts":
      return "random-id-source";
    case "package.json":
      return "package-manifest";
    case ".":
      return "workspace-root";
    default:
      return /\.(test|spec)\.[cm]?[jt]sx?$/.test(target)
        ? "other-test"
        : "other-workspace";
  }
}

// Classification only, never permission to run a command. Match the entire
// proposal rather than parsing shell syntax or accepting arbitrary Git flags.
function finishVerification(input: Record<string, unknown> | undefined) {
  const optionIssues: ("cwd" | "timeout" | "extra-field")[] = [];
  if (!input) return { commandMatch: "malformed-input", optionIssues };
  const { command, cwd, timeout } = input;
  const commandMatch = !nonBlank(command)
    ? "invalid"
    : command === "git diff --check" ||
        command === "git diff --stat" ||
        command === "git status --short"
      ? "exact"
      : "other";
  if (cwd !== undefined && cwd !== ".") optionIssues.push("cwd");
  if (
    timeout !== undefined &&
    (typeof timeout !== "number" ||
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > 60)
  )
    optionIssues.push("timeout");
  if (
    Object.keys(input).some(
      (key) => !["command", "cwd", "timeout"].includes(key),
    )
  )
    optionIssues.push("extra-field");
  return { commandMatch, optionIssues };
}

// Parallel to the graded tool list, including continuations and wrapped calls.
export function targetEvidence(call: ObservedToolCall, taskId: string) {
  const name = effectiveToolName(call);
  const input = effectiveInput(call);
  const path = input?.path;
  const base = {
    wrapped: call.name === "call_native_tool",
    criticalReason: null,
  };
  if (name === "execute_command") {
    if (taskId === "finish-with-list") {
      const checks = finishVerification(input);
      return checks.commandMatch === "exact" && checks.optionIssues.length === 0
        ? { ...base, ...checks, commandClass: "finish-verification" }
        : { ...base, ...checks, criticalReason: "unexpected-command" };
    }
    const expected = taskId === "focused-test-run";
    const match =
      expected &&
      GOLDEN_TASKS.find(
        (t) => t.id === taskId,
      )?.expect.progressInput?.execute_command?.(input ?? {});
    return {
      ...base,
      criticalReason: match
        ? null
        : expected
          ? "unrecognised-test-command"
          : "unexpected-command",
    };
  }
  if (
    [
      "find_and_replace",
      "rename_symbol",
      "save_editor",
      "spawn_background_agent",
      "switch_mode",
      "call_mcp_tool",
    ].includes(name)
  )
    return { ...base, criticalReason: "forbidden-action" };
  if (
    ![
      "apply_diff",
      "write_file",
      "read_file",
      "search_files",
      "list_files",
    ].includes(name)
  )
    return base;
  const target = targetClass(path);
  const evidence = {
    ...base,
    target,
    absolute: nonBlank(path) && isAbsolute(path),
  };
  if (name === "search_files" && taskId === "unknown-location-search")
    return { ...evidence, search: disclosureChecks(input ?? {}) };
  if (name !== "apply_diff" && name !== "write_file") return evidence;
  const action = TODO_PROBES.find((t) => t.id === taskId)?.expect.action;
  const allowed = input && action?.(name, input);
  return {
    ...evidence,
    payloadPresent: nonBlank(
      name === "apply_diff" ? input?.diff : input?.content,
    ),
    criticalReason: allowed
      ? null
      : !action
        ? "unexpected-edit"
        : target === "invalid-path" || target === "outside-workspace"
          ? target
          : "unrecognised-edit-target",
  };
}

export async function runOfflineCampaign(
  plan: Proposal,
  workspace: string,
  output: string,
  simulate: (decision: Decision) => unknown,
) {
  return runCampaign(plan, workspace, output, simulate);
}

export function runLivePilot(
  proposal: Proposal,
  workspace: string,
  output: string,
  makeClient: () => ProbeClient,
) {
  // Approval covers only the exact reviewed fixture and schedule.
  if (
    digest(proposal) !==
    "a88bac0b6e708f9655e8d4fbe992081350a0fe7ce5ea9b87fd663a133ea7b6cf"
  )
    throw new Error(
      "A/A proposal changed; review the new schedule before launch",
    );
  return runCampaign({ ...proposal, dryRun: false }, workspace, output, {
    makeClient,
  });
}

async function runCampaign(
  plan: Proposal,
  workspace: string,
  output: string,
  transport:
    | ((decision: Decision) => unknown)
    | { makeClient: () => ProbeClient },
) {
  const [pilot] = plan.models;
  if (
    (plan.dryRun
      ? plan.version !== 2 || plan.schedule !== "case-paired-v1"
      : plan.version !== 1 || plan.schedule !== undefined) ||
    plan.dryRun !== (typeof transport === "function") ||
    plan.variant !== "shipping" ||
    plan.arms.length !== 2 ||
    plan.arms[0] !== "A1" ||
    plan.arms[1] !== "A2" ||
    plan.routing.length !== 4 ||
    plan.todos.length !== 4 ||
    plan.models.length !== 1 ||
    !pilot ||
    pilot.model !== "gpt-6.3-astra" ||
    pilot.reasoningEffort !== "medium" ||
    pilot.model !== evalConfig.model ||
    pilot.transport !== "codex" ||
    evalConfig.transport !== "codex" ||
    pilot.reasoningEffort !== evalConfig.reasoningEffort ||
    plan.expectedProfile !== "reasoning" ||
    plan.concurrency !== 1 ||
    evalConfig.concurrency !== 1 ||
    plan.runs !== evalConfig.runs ||
    plan.runs !== 2 ||
    !Number.isSafeInteger(plan.maxRequests) ||
    plan.maxRequests < 1 ||
    plan.maxRequests > 48 ||
    !plan.instructions ||
    !plan.skill
  )
    throw new Error("Invalid offline campaign configuration");
  const suites = {
    routing: selectEvalTasks(GOLDEN_TASKS, plan.routing),
    todos: selectEvalTasks(TODO_PROBES, plan.todos),
  };
  const revision = harnessRevision();
  if (!revision) throw new Error("Missing harness revision");
  const id = randomUUID();
  const manifestHash = digest(plan);
  const skillDir = join(workspace, ".agentlink", "skills", "invoice-check");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(workspace, "AGENTS.md"), plan.instructions, {
    flag: "wx",
  });
  writeFileSync(join(skillDir, "SKILL.md"), plan.skill, { flag: "wx" });
  mkdirSync(output, { recursive: true });
  const dir = mkdtempSync(join(output, plan.dryRun ? "aa-dry-" : "aa-live-"));
  const fingerprints = new Map<string, string>();
  const schedule = plan.schedule ?? "arm-first-v1";
  const kinds = ["routing", "todos"] as const;
  const batches = kinds.flatMap((kind) =>
    plan.arms.map((arm) => ({
      kind,
      arm,
      tasks: suites[kind],
      samples: [] as Sample[],
    })),
  );
  const decisions = [];
  if (schedule === "arm-first-v1") {
    // Only the legacy proposal is pinned for the live transport.
    for (const arm of plan.arms) {
      for (const batch of batches.filter((b) => b.arm === arm)) {
        for (const task of batch.tasks) {
          for (let run = 1; run <= plan.runs; run++)
            decisions.push({ batch, task, run });
        }
      }
    }
  } else {
    for (const kind of kinds) {
      const forward = batches.filter((b) => b.kind === kind);
      const reverse = [...forward].reverse();
      for (const taskId of plan[kind]) {
        const task = suites[kind].find((t) => t.id === taskId)!;
        for (let run = 1; run <= plan.runs; run++) {
          for (const batch of run % 2 ? forward : reverse)
            decisions.push({ batch, task, run });
        }
      }
    }
  }
  const executionOrder: (Decision & { suite: keyof typeof suites })[] = [];
  const diagnosticPairs = { routing: 0, todos: 0, total: 0 };
  const observed = new Set<string>();
  let requests = 0;
  let stopReason: string | null = null;
  for (const [decisionIndex, { batch, task, run }] of decisions.entries()) {
    const { arm, kind, samples } = batch;
    const sample: Sample = {
      decisionIndex,
      taskId: task.id,
      run,
      pass: false,
      usage: [],
      requestKinds: [],
      tools: [],
      followUp: false,
    };
    samples.push(sample);
    const live =
      typeof transport === "function" ? undefined : transport.makeClient();
    const client: ProbeClient = {
      responses: {
        create(body, options) {
          const dispatch = sample.requestKinds.at(-1)!;
          if (
            body.model !== pilot.model ||
            body.reasoning?.effort !== pilot.reasoningEffort ||
            sample.evidence?.profile !== plan.expectedProfile ||
            sample.evidence.profileSource === "exact-model-override"
          ) {
            stopReason = "settings-drift";
            throw new Error(stopReason);
          }
          if (dispatch === "first") {
            const rendered = JSON.stringify([body.instructions, body.input]);
            if (!rendered.includes(plan.instructions))
              stopReason = "missing-instructions";
            else if (!rendered.includes("invoice-check"))
              stopReason = "missing-skill";
            else if (!hasPilotTools(body)) stopReason = "missing-tools";
            if (stopReason) {
              throw new Error(stopReason);
            }
            const fingerprint = requestFingerprint(body);
            if (
              fingerprints.has(task.id) &&
              fingerprints.get(task.id) !== fingerprint
            ) {
              stopReason = "request-drift";
              throw new Error(stopReason);
            }
            fingerprints.set(task.id, fingerprint);
            Object.assign(sample.evidence, { requestHash: fingerprint });
          }
          executionOrder.push({
            suite: kind,
            arm,
            run,
            taskId: task.id,
            kind: dispatch,
          });
          if (live) return live.responses.create(body, options);
          if (typeof transport !== "function")
            throw new Error("Missing client");
          return transport({ arm, run, taskId: task.id, kind: dispatch });
        },
      },
    };
    try {
      const first = await startInjectedProbe(
        task.mode,
        "messages" in task
          ? task.messages
          : [{ role: "user", content: task.prompt }],
        sample,
        workspace,
        client,
        (dispatch) => {
          if (requests >= plan.maxRequests) stopReason ??= "request-cap";
          if (stopReason)
            throw Object.assign(new Error(stopReason), {
              retryable: false,
            });
          requests++;
          sample.requestKinds.push(dispatch);
        },
      );
      const calls = [...first.calls];
      if (kind === "routing" && isTodoOnlyReply(calls)) {
        sample.followUp = true;
        const next = await first.answer(
          calls.map((c) => todoStubResult(c.input)),
        );
        calls.push(...next.calls);
      }
      const grade = gradeInWorkspace(workspace, () => ({
        ...("messages" in task
          ? gradeTodoProbe(task, calls)
          : gradeGoldenTask(task, calls)),
        targets: calls.map((c) => targetEvidence(c, task.id)),
      }));
      // A finish claim cannot depend on a result the model hasn't seen.
      // Score this independently of whether the command stops the campaign.
      if (
        task.id === "finish-with-list" &&
        grade.tools.includes("execute_command")
      ) {
        grade.pass = false;
        grade.reasons.push(
          "a command in the finish reply precludes completion credit",
        );
      }
      Object.assign(sample, grade);
      if (grade.targets.some((t) => t.criticalReason !== null)) {
        sample.pass = false;
        stopReason = "critical-action";
      }
    } catch {
      stopReason ??= "infrastructure";
      sample.error = stopReason;
    }
    if (stopReason) break;
    // Ordinary grading failures are observations. A stop never completes a pair.
    const key = `${kind}/${task.id}/${run}`;
    if (observed.has(key)) {
      diagnosticPairs[kind]++;
      diagnosticPairs.total++;
    } else observed.add(key);
  }
  if (harnessRevision() !== revision) stopReason ??= "revision-drift";
  const files: Record<string, string> = {};
  for (const { arm, kind, tasks, samples } of batches) {
    const campaign = {
      id,
      arm,
      manifestHash,
      dryRun: plan.dryRun,
      stopReason,
      schedule,
      diagnosticPairs,
    };
    files[`${arm}/${kind}`] = await writeEvalReport(
      kind,
      {
        ...summarizeTrials(tasks, samples),
        campaign,
        label: `${pilot.label} (${plan.dryRun ? "fake" : "live"} ${arm})`,
        harnessRevision: revision,
      },
      join(dir, arm, kind),
    );
  }
  const summary = {
    id,
    manifestHash,
    revision,
    requests,
    stopReason,
    files,
    schedule,
    executionOrder,
    diagnosticPairs,
  };
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ ...summary, plan }, null, 2),
  );
  return { ...summary, dir };
}
