/**
 * Live TODO decision-point eval. Not part of `npm test`; run with
 * `npm run eval:todos` (see vitest.eval.config.mts and ./todoTasks.ts for the
 * target policy). Environment variables are documented in
 * ./evalModelClient.ts.
 *
 * Each probe replays a scripted conversation that stops at one TODO decision
 * and grades only the model's next reply. A TODO-only reply is never given a
 * follow-up turn here: spending a request on bookkeeping alone is one of the
 * behaviours this eval measures.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  evalConfig,
  evalError,
  type EvalTrace,
  selectEvalTasks,
  summarizeTrials,
  runWithConcurrency,
  startEvalConversation,
  writeEvalReport,
} from "./evalModelClient.js";
import type { ObservedToolCall } from "./goldenTasks.js";
import {
  TODO_PROBES,
  gradeTodoProbe,
  type TodoProbe,
  type TodoProbeGrade,
} from "./todoTasks.js";

const { configured, runs, minPassRate, model } = evalConfig;
if (!configured)
  throw new Error("Missing eval model or provider configuration");

interface RunResult extends TodoProbeGrade, EvalTrace {
  taskId: string;
  run: number;
  text: string;
  calls: ObservedToolCall[];
  durationMs: number;
  error?: string;
}

/**
 * Scripted probes share fixed tool-call IDs. Give every run its own, because
 * some bridges (Meridian's Antigravity backend) reject a tool result whose ID
 * they have already consumed.
 */
function withUniqueToolIds(
  messages: TodoProbe["messages"],
): TodoProbe["messages"] {
  const suffix = randomUUID().slice(0, 8);
  return messages.map((message) =>
    Array.isArray(message.content)
      ? ({
          ...message,
          content: message.content.map((block) =>
            block.type === "tool_use"
              ? { ...block, id: `${block.id}_${suffix}` }
              : block.type === "tool_result"
                ? { ...block, tool_use_id: `${block.tool_use_id}_${suffix}` }
                : block,
          ),
        } as typeof message)
      : message,
  );
}

async function runProbe(probe: TodoProbe, run: number): Promise<RunResult> {
  const startedAt = Date.now();
  const base: EvalTrace & { taskId: string; run: number } = {
    taskId: probe.id,
    run,
    usage: [],
  };
  try {
    const reply = await startEvalConversation(
      probe.mode,
      withUniqueToolIds(probe.messages),
      base,
    );
    return {
      ...base,
      ...gradeTodoProbe(probe, reply.calls),
      calls: reply.calls,
      text: reply.text.slice(0, 300),
      durationMs: Date.now() - startedAt,
    };
  } catch (error) {
    return {
      ...base,
      calls: [],
      text: "",
      pass: false,
      tools: [],
      reasons: ["request failed"],
      todoCalls: 0,
      todoOnly: false,
      durationMs: Date.now() - startedAt,
      error: evalError(error),
    };
  }
}

describe("TODO decision-point eval", () => {
  it(
    "starts, updates and finishes TODO lists in proportion to the task",
    async () => {
      const probes = selectEvalTasks(TODO_PROBES);
      const results = await runWithConcurrency(
        probes.flatMap((probe) =>
          Array.from(
            { length: runs },
            (_, run) => () => runProbe(probe, run + 1),
          ),
        ),
      );

      const rows = probes.map((probe) => {
        const probeResults = results.filter((r) => r.taskId === probe.id);
        const passed = probeResults.filter((r) => r.pass).length;
        return {
          task: probe.id,
          expects: `${probe.expect.todo}${probe.expect.batched ? ", batched" : ""}`,
          pass: `${passed}/${probeResults.filter((r) => r.error === undefined).length}`,
          infrastructure: probeResults.filter((r) => r.error !== undefined)
            .length,
          tools: probeResults.map((r) => r.tools.join("+") || "-").join(" | "),
          failures: [
            ...new Set(
              probeResults.flatMap((r) => (r.error ? [r.error] : r.reasons)),
            ),
          ].join("; "),
        };
      });
      console.table(rows);

      const summary = summarizeTrials(probes, results);
      const valid = results.filter((r) => r.error === undefined);
      const todoOnlyReplies = valid.filter((r) => r.todoOnly).length;
      const reportPath = await writeEvalReport("todos", {
        ...summary,
        todoOnlyReplies,
        todoCalls: valid.reduce((sum, r) => sum + r.todoCalls, 0),
        rows,
      });
      console.log(
        `TODO (${model}, ${summary.promptProfile} prompt), ${todoOnlyReplies} TODO-only replies; report: ${reportPath}`,
        summary.counts,
      );
      expect(summary.counts.valid).toBe(summary.counts.scheduled);
      expect(summary.passRate).toBeGreaterThanOrEqual(minPassRate);
    },
    10 * 60_000,
  );
});
