/**
 * Shared live-model client for the evals in this folder (routing, TODO
 * decision points). Builds AgentLink's real system prompt and inline tool
 * catalog for this repository, sends a conversation to the configured model,
 * and returns its reply. Tools are never executed: callers answer tool calls
 * with canned results when they need another turn.
 *
 * Environment (shared by every eval):
 * - AGENTLINK_EVAL_BASE_URL  OpenAI-compatible base URL, e.g. http://127.0.0.1:3456/v1
 * - AGENTLINK_EVAL_MODEL     Model id sent to the endpoint
 * - AGENTLINK_EVAL_API_KEY   Bearer token (optional for local bridges)
 * - AGENTLINK_EVAL_FAMILY    "anthropic" (default) or "openai" prompt tuning
 * - AGENTLINK_EVAL_PROMPT_PROFILE "compatibility" or "reasoning" to force a
 *                            prompt profile (default: AgentLink's own choice,
 *                            which is compatibility for non-Codex providers)
 * - AGENTLINK_EVAL_RUNS      Runs per task (default 2)
 * - AGENTLINK_EVAL_TASKS     Comma-separated task ids to run (default all)
 * - AGENTLINK_EVAL_PASS_RATE Minimum overall pass rate, 0-1 (default 0.8)
 * - AGENTLINK_EVAL_LABEL     Display label recorded in the report (default: model)
 * - AGENTLINK_EVAL_REPORT_DIR Report directory (default telemetry-reports/evals)
 * - AGENTLINK_EVAL_TRANSPORT "chat-completions" (default) or "codex". Codex
 *                            sends AgentLink's production Codex Responses
 *                            request to the ChatGPT subscription backend with
 *                            AGENTLINK_EVAL_API_KEY as the OAuth access token;
 *                            AGENTLINK_EVAL_BASE_URL is not used.
 * - AGENTLINK_EVAL_CODEX_ACCOUNT_ID ChatGPT account ID header for codex
 * - AGENTLINK_EVAL_REASONING_EFFORT Reasoning effort for codex (default: the
 *                            model's AgentLink default)
 * - AGENTLINK_EVAL_CONCURRENCY Maximum requests in flight at once (default:
 *                            unlimited). Use for endpoints with a small
 *                            concurrency cap, such as Meridian's Antigravity
 *                            backend.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { isPromptProfile } from "@agentlink/protocol/prompt-profile";
import { measureContextItem } from "../agent/contextBreakdown.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  createOpenAiResponsesClient,
  executeCodexResolvedCompletion,
  getCodexEndpointConfig,
  translateCodexMessages,
} from "@agentlink/core/codex";
import type { CoreModelMessage } from "@agentlink/core/model-runtime";
import {
  translateOpenAiCompatibleMessages,
  type OpenAiCompatibleUsage,
} from "@agentlink/core/openai-compatible";
import type { CoreReasoningEffort } from "@agentlink/protocol/model-catalog";
import {
  buildModeInstructionBlock,
  buildPromptArtifacts,
} from "../agent/systemPrompt.js";
import { getAgentTools } from "../agent/toolAdapter.js";
import { todoTool } from "../agent/todoTool.js";
import { BUILT_IN_MODES, buildUnionAgentMode } from "../agent/modes.js";
import { createNativeToolDisclosureSnapshot } from "../core/tools/nativeToolDisclosure.js";
import type { ObservedToolCall } from "./goldenTasks.js";

const env = process.env;
const baseUrl = env.AGENTLINK_EVAL_BASE_URL?.trim().replace(/\/+$/, "");
const transport = env.AGENTLINK_EVAL_TRANSPORT ?? "chat-completions";
if (transport !== "codex" && transport !== "chat-completions") {
  throw new Error("Invalid AGENTLINK_EVAL_TRANSPORT");
}
const forcedProfile = env.AGENTLINK_EVAL_PROMPT_PROFILE;
if (forcedProfile !== undefined && !isPromptProfile(forcedProfile)) {
  throw new Error("Invalid AGENTLINK_EVAL_PROMPT_PROFILE");
}
const model = env.AGENTLINK_EVAL_MODEL?.trim();

export const evalConfig = {
  model,
  transport,
  family:
    transport === "codex" || env.AGENTLINK_EVAL_FAMILY === "openai"
      ? ("openai" as const)
      : ("anthropic" as const),
  reasoningEffort: env.AGENTLINK_EVAL_REASONING_EFFORT?.trim() || undefined,
  configured:
    Boolean(model) &&
    (transport === "codex"
      ? Boolean(env.AGENTLINK_EVAL_API_KEY)
      : Boolean(baseUrl)),
  runs: Number(env.AGENTLINK_EVAL_RUNS ?? 2),
  concurrency: Math.max(
    1,
    Number(env.AGENTLINK_EVAL_CONCURRENCY) || Number.POSITIVE_INFINITY,
  ),
  minPassRate: Number(env.AGENTLINK_EVAL_PASS_RATE ?? 0.8),
  selectedIds: env.AGENTLINK_EVAL_TASKS?.split(",").map((id) => id.trim()),
  label: env.AGENTLINK_EVAL_LABEL || model,
};

export function selectEvalTasks<T extends { id: string }>(
  tasks: readonly T[],
  ids = evalConfig.selectedIds,
) {
  if (!Number.isSafeInteger(evalConfig.runs) || evalConfig.runs < 1) {
    throw new Error("AGENTLINK_EVAL_RUNS must be a positive integer");
  }
  const selected = tasks.filter(({ id }) => !ids || ids.includes(id));
  if (!selected.length || (ids && selected.length !== ids.length)) {
    throw new Error("Empty, duplicate or unknown eval task selection");
  }
  return selected;
}

/** Runs the jobs with at most `limit` in flight, preserving result order. */
export async function runWithConcurrency<T>(
  jobs: ReadonlyArray<() => Promise<T>>,
  limit: number = evalConfig.concurrency,
): Promise<T[]> {
  const results: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await jobs[index]!();
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, worker),
  );
  return results;
}

// Vitest runs from the repository root; the root tsconfig emits CommonJS, so
// import.meta is unavailable here.
const repoRoot = process.cwd();

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

interface RequestUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
}

/** One slot per dispatch. A failed request or absent usage is not free. */
export interface EvalTrace {
  evidence?: Awaited<ReturnType<typeof buildPromptAndTools>>["evidence"];
  usage: (RequestUsage | null)[];
}

function tokens(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/** One model reply, plus a way to answer its calls and get the next reply. */
export interface EvalTurn {
  calls: ObservedToolCall[];
  text: string;
  answer(results: string[]): Promise<EvalTurn>;
}

async function buildPromptAndTools(mode: string, cwd: string) {
  const agentMode = BUILT_IN_MODES.find((entry) => entry.slug === mode);
  if (!agentMode) throw new Error(`Unknown eval mode: ${mode}`);
  const modeOptions = {
    agentMode,
    approveForMe: true,
    initialArchitectReviewPending: mode === "architect",
  };
  const { systemPrompt, promptProfile, promptBreakdown } =
    await buildPromptArtifacts(mode, cwd, {
      ...modeOptions,
      // The real provider ID, so prompt profile and provider tuning match
      // what a Codex session in VS Code gets.
      providerId: transport === "codex" ? "codex" : "openai-compatible:eval",
      modelFamily: evalConfig.family,
      model,
      ...(isPromptProfile(forcedProfile) && model
        ? { promptProfileOverrides: { [model]: forcedProfile } }
        : {}),
      modeInstructionPlacement: "conversation",
      composeEnabled: true,
    });
  const modeBlock = await buildModeInstructionBlock(mode, cwd, {
    ...modeOptions,
    promptProfile: promptProfile.profile,
  });
  const unionMode = buildUnionAgentMode(BUILT_IN_MODES);
  const tools = createNativeToolDisclosureSnapshot([
    ...getAgentTools(
      unionMode,
      [],
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      ["search", "fetch"],
      true,
    ),
    todoTool,
  ]).inlineTools;
  const catalog = JSON.stringify(tools);
  const evidence = {
    mode,
    profile: promptProfile.profile,
    profileSource: promptProfile.source,
    transport,
    reasoningEffort: null as string | null,
    effectiveModel: model,
    systemHash: hash(systemPrompt),
    modeHash: hash(modeBlock),
    toolsHash: hash(catalog),
    sections: [
      ...promptBreakdown.sections,
      measureContextItem("conversation mode", modeBlock),
      measureContextItem("inline tools", catalog),
    ],
  };
  return { systemPrompt, modeBlock, tools, evidence };
}

/**
 * Prefixes the first user message with the mode block, as a VS Code session
 * with conversation-placed mode instructions does.
 */
function withModeBlock(
  messages: readonly CoreModelMessage[],
  modeBlock: string,
): CoreModelMessage[] {
  const [first, ...rest] = messages;
  if (first?.role !== "user") {
    throw new Error("An eval conversation must start with a user message.");
  }
  const content =
    typeof first.content === "string"
      ? `${modeBlock}\n\n${first.content}`
      : [{ type: "text" as const, text: modeBlock }, ...first.content];
  return [{ ...first, content }, ...rest];
}

/** The user message that answers every call in a reply, in order. */
function toolResultsMessage(
  calls: readonly { id: string }[],
  results: readonly string[],
): CoreModelMessage {
  return {
    role: "user",
    content: calls.map((call, index) => ({
      type: "tool_result" as const,
      tool_use_id: call.id,
      content: results[index] ?? "",
    })),
  };
}

function parseArguments(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export type ProbeClient = Parameters<
  typeof executeCodexResolvedCompletion
>[0]["client"];
export type RequestKind =
  | "first"
  | "retry"
  | "continuation"
  | "continuation-retry";

async function sendCodex(
  systemPrompt: string,
  tools: Awaited<ReturnType<typeof buildPromptAndTools>>["tools"],
  client: ProbeClient,
  messages: CoreModelMessage[],
  trace: EvalTrace,
  reserve?: (kind: RequestKind) => void,
): Promise<EvalTurn> {
  const continuation = trace.usage.length > 0;
  let retry = false;
  const result = await executeCodexResolvedCompletion({
    beforeModelDispatch: () =>
      reserve?.(
        continuation
          ? retry
            ? "continuation-retry"
            : "continuation"
          : retry
            ? "retry"
            : "first",
      ),
    onProviderRequestAttempt: () => {
      trace.usage.push(null);
      retry = true;
    },
    client,
    authMethod: "oauth",
    model,
    instructions: systemPrompt,
    input: translateCodexMessages(messages),
    state: { store: false },
    tools,
    ...(evalConfig.reasoningEffort
      ? { reasoningEffort: evalConfig.reasoningEffort as CoreReasoningEffort }
      : {}),
    maxRetries: 1,
  });
  if (trace.evidence) {
    trace.evidence.reasoningEffort =
      result.request.body.reasoning?.effort ?? null;
    trace.evidence.effectiveModel = result.request.model;
  }
  const usage = result.usage;
  // Codex emits an all-zero usage event even when the response omitted usage.
  if (
    usage &&
    (usage.inputTokens ||
      usage.outputTokens ||
      usage.inputTokenBreakdownReported)
  ) {
    // Core separates fresh tokens from reads and writes; chat reports total input.
    trace.usage[trace.usage.length - 1] = {
      inputTokens: tokens(
        usage.inputTokens +
          (usage.cacheReadTokens ?? 0) +
          (usage.cacheCreationTokens ?? 0),
      ),
      outputTokens: tokens(usage.outputTokens),
      cacheReadTokens: usage.inputTokenBreakdownReported
        ? tokens(usage.cacheReadTokens)
        : null,
      cacheCreationTokens: usage.inputTokenBreakdownReported
        ? tokens(usage.cacheCreationTokens)
        : null,
    };
  }
  return {
    calls: result.toolCalls.map((call) => ({
      name: call.name,
      input: call.input,
    })),
    text: result.text,
    answer: async (results) =>
      await sendCodex(
        systemPrompt,
        tools,
        client,
        [
          ...messages,
          // Carries the provider's replay items, as a real session would.
          result.assistantMessage as CoreModelMessage,
          toolResultsMessage(result.toolCalls, results),
        ],
        trace,
        reserve,
      ),
  };
}

/** No provider selection, authentication or client factory on the injected path. */
export async function startInjectedProbe(
  mode: string,
  messages: readonly CoreModelMessage[],
  trace: EvalTrace,
  cwd: string,
  client: ProbeClient,
  reserve: (kind: RequestKind) => void,
) {
  if (transport !== "codex")
    throw new Error("Expected Codex probe configuration");
  const { systemPrompt, modeBlock, tools, evidence } =
    await buildPromptAndTools(mode, cwd);
  trace.evidence = evidence;
  return sendCodex(
    systemPrompt,
    tools,
    client,
    withModeBlock(messages, modeBlock),
    trace,
    reserve,
  );
}

async function sendChatCompletions(
  systemPrompt: string,
  tools: Awaited<ReturnType<typeof buildPromptAndTools>>["tools"],
  messages: CoreModelMessage[],
  trace: EvalTrace,
): Promise<EvalTurn> {
  trace.usage.push(null);
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(env.AGENTLINK_EVAL_API_KEY
        ? { authorization: `Bearer ${env.AGENTLINK_EVAL_API_KEY}` }
        : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      messages: [
        { role: "system", content: systemPrompt },
        ...translateOpenAiCompatibleMessages({
          providerId: "openai-compatible:eval",
          messages,
          supportsImages: false,
        }),
      ],
      tools: tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.input_schema,
        },
      })),
      tool_choice: "auto",
    }),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const body = (await response.json()) as {
    model?: string;
    usage?: OpenAiCompatibleUsage;
    choices?: {
      message?: {
        content?: string | null;
        tool_calls?: {
          id?: string;
          function?: { name?: string; arguments?: unknown };
        }[];
      };
    }[];
  };
  if (body.usage) {
    const usage = body.usage;
    // Follow the compatible provider's accounting: nested writes partition
    // prompt_tokens, while top-level compatibility counters are additive.
    const input = usage.input_tokens_details;
    const prompt = usage.prompt_tokens_details;
    const nestedWrites = tokens(
      input?.cache_creation_tokens ??
        input?.cache_write_tokens ??
        prompt?.cache_creation_tokens ??
        prompt?.cache_write_tokens,
    );
    const writes =
      nestedWrites ??
      tokens(
        usage.cache_creation_input_tokens ??
          usage.cache_write_input_tokens ??
          usage.cache_write_tokens,
      );
    const total = tokens(usage.prompt_tokens);
    trace.usage[trace.usage.length - 1] = {
      inputTokens:
        total === null
          ? null
          : total + (nestedWrites === null ? (writes ?? 0) : 0),
      outputTokens: tokens(usage.completion_tokens),
      cacheReadTokens: tokens(
        input?.cached_tokens ??
          prompt?.cached_tokens ??
          usage.cache_read_input_tokens,
      ),
      cacheCreationTokens: writes,
    };
  }
  if (trace.evidence && typeof body.model === "string") {
    if (
      trace.usage.length > 1 &&
      trace.evidence.effectiveModel !== body.model
    ) {
      throw new Error("Model changed during probe");
    }
    trace.evidence.effectiveModel = body.model;
  }
  const message = body.choices?.[0]?.message;
  if (!message) throw new Error("Missing chat completion message");
  const toolCalls = (message?.tool_calls ?? []).map((call, index) => ({
    id: call.id ?? `call_${index}`,
    name: call.function?.name ?? "",
    input: parseArguments(call.function?.arguments),
  }));
  const text = message.content ?? "";
  if (!toolCalls.length && !text.trim())
    throw new Error("Empty chat completion");
  return {
    calls: toolCalls.map(({ name, input }) => ({ name, input })),
    text,
    answer: async (results) =>
      await sendChatCompletions(
        systemPrompt,
        tools,
        [
          ...messages,
          {
            role: "assistant",
            content: [
              ...(text ? [{ type: "text" as const, text }] : []),
              ...toolCalls.map((call) => ({
                type: "tool_use" as const,
                id: call.id,
                name: call.name,
                input: call.input,
              })),
            ],
          } as CoreModelMessage,
          toolResultsMessage(toolCalls, results),
        ],
        trace,
      ),
  };
}

/**
 * Sends a conversation (starting with a user message, in AgentLink's internal
 * message format) and returns the model's next reply. Scripted assistant
 * tool calls and results in `messages` are replayed as history.
 */
export async function startEvalConversation(
  mode: string,
  messages: readonly CoreModelMessage[],
  trace: EvalTrace,
  cwd = repoRoot,
): Promise<EvalTurn> {
  const { systemPrompt, modeBlock, tools, evidence } =
    await buildPromptAndTools(mode, cwd);
  trace.evidence = evidence;
  const conversation = withModeBlock(messages, modeBlock);
  if (transport !== "codex") {
    return await sendChatCompletions(systemPrompt, tools, conversation, trace);
  }
  const client = makeProbeClient(
    env.AGENTLINK_EVAL_API_KEY ?? "",
    env.AGENTLINK_EVAL_CODEX_ACCOUNT_ID,
  );
  return await sendCodex(systemPrompt, tools, client, conversation, trace);
}

export function makeProbeClient(
  bearerToken: string,
  accountId?: string,
): ProbeClient {
  const auth = {
    method: "oauth" as const,
    bearerToken,
    accountId: accountId || undefined,
    canRefresh: false,
  };
  return createOpenAiResponsesClient(
    auth,
    getCodexEndpointConfig(auth, randomUUID()),
  );
}

export interface Trial extends EvalTrace {
  taskId: string;
  run: number;
  pass: boolean;
  error?: string;
}

/** Keep transport errors out of model grades, but never out of coverage. */
export function summarizeTrials<T extends Trial>(
  tasks: readonly { id: string; mode: string }[],
  trials: T[],
) {
  const taskIds = tasks.map(({ id }) => id);
  const scheduled = taskIds.length * evalConfig.runs;
  const results = trials.map((trial) => ({
    ...trial,
    requestCount: trial.usage.length,
    outcome:
      trial.error !== undefined
        ? "infrastructure"
        : trial.pass
          ? "passed"
          : "failed",
  }));
  const valid = results.filter((r) => r.outcome !== "infrastructure");
  const passed = valid.filter((r) => r.pass).length;
  const profiles = new Set(
    results.map((r) => r.evidence?.profile).filter(Boolean),
  );
  const efforts = new Set(valid.map((r) => r.evidence?.reasoningEffort));
  const promptProfile = profiles.size === 1 ? [...profiles][0] : "unknown";
  return {
    taskIds,
    taskModes: Object.fromEntries(tasks.map(({ id, mode }) => [id, mode])),
    results,
    promptProfile,
    variant: "shipping",
    reasoningEffort: efforts.size === 1 ? ([...efforts][0] ?? null) : null,
    counts: {
      scheduled,
      valid: valid.length,
      passed,
      failed: valid.length - passed,
      infrastructure: results.length - valid.length,
      missing: scheduled - results.length,
    },
    passRate: valid.length ? passed / valid.length : null,
  };
}

/** Don't persist arbitrary exception messages or provider error bodies. */
export function evalError(error: unknown): string {
  if (
    error instanceof Error &&
    /^(HTTP \d{3}|Missing chat completion message|Empty chat completion|Model changed during probe)$/.test(
      error.message,
    )
  )
    return error.message;
  return "Eval request failed";
}

export function harnessRevision(): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
  } catch {
    return undefined;
  }
}

/**
 * Writes `<kind>-<timestamp>.json` with the shared report header (model,
 * transport, prompt profile, revision) plus the eval's own fields. Returns
 * the repository-relative path.
 */
export async function writeEvalReport(
  kind: "routing" | "todos",
  fields: Record<string, unknown>,
  outputDirectory?: string,
): Promise<string> {
  // Fingerprint the tasks and grading logic, not just their stable public IDs.
  // TODO grading also consumes the shared tool-call helpers in goldenTasks.
  const files = [
    "goldenTasks.ts",
    ...(kind === "todos" ? ["todoTasks.ts"] : []),
    kind === "todos" ? "todoEval.eval.ts" : "routingEval.eval.ts",
  ];
  const sources = await Promise.all(
    files.map((file) =>
      fs.readFile(path.join(repoRoot, "src/evals", file), "utf8"),
    ),
  );
  const suiteHash = hash(sources.join("\0"));
  const reportDir =
    outputDirectory ??
    (env.AGENTLINK_EVAL_REPORT_DIR
      ? path.resolve(repoRoot, env.AGENTLINK_EVAL_REPORT_DIR)
      : path.join(repoRoot, "telemetry-reports", "evals"));
  await fs.mkdir(reportDir, { recursive: true });
  const reportPath = path.join(
    reportDir,
    `${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );
  await fs.writeFile(
    reportPath,
    JSON.stringify(
      {
        schemaVersion: 3,
        kind,
        suiteHash,
        generatedAt: new Date().toISOString(),
        label: evalConfig.label,
        model,
        family: evalConfig.family,
        transport,
        requestedReasoningEffort: evalConfig.reasoningEffort ?? null,
        harnessRevision: harnessRevision(),
        runs: evalConfig.runs,
        ...fields,
      },
      null,
      2,
    ),
  );
  return path.relative(repoRoot, reportPath);
}
