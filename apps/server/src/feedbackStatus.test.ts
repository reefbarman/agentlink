import { expect, it } from "vitest";
import { feedbackState, feedbackStatuses } from "./feedbackStatus.js";
import { TRIAGE_STARTED } from "./improvementBacklog.js";
import type { TaskRun } from "./taskStore.js";

it.each([
  ["decline", "declined"],
  ["covered", "covered"],
  ["defer", "on_hold"],
  ["investigate", "on_hold"],
  ["build", "working"],
] as const)("maps %s to %s", (decision, state) => {
  expect(feedbackState({ decision, reason: "why", at: 1 })).toBe(state);
});

it("tracks work through publication and ignores a stale merge on reopen", () => {
  expect(feedbackState(undefined)).toBe("waiting");
  expect(
    feedbackState({ decision: "investigate", reason: TRIAGE_STARTED, at: 1 }),
  ).toBe("working");
  const latest = { decision: "build", reason: "x".repeat(301), at: 1 } as const;
  const pull = {
    url: "https://github.com/a/b/pull/1",
    outcome: "merged",
  } as const;
  expect(feedbackState(latest, { ...pull, outcome: undefined })).toBe(
    "pull_request",
  );
  expect(feedbackState(latest, { ...pull, outcome: "closed" })).toBe("closed");
  const reopen = { decision: "reopen", reason: "again", at: 2 } as const;
  expect(feedbackState(reopen, pull)).toBe("waiting");
  const candidate = {
    id: "candidate",
    taskId: "task",
    title: "private",
    evidence: [
      {
        kind: "feedback",
        id: "id",
        at: 1,
        summary: "private",
        tool: "test",
        category: "bug",
      } as const,
    ],
    decisions: [latest],
  };
  for (const state of [
    "cancelled",
    "failed",
    "interrupted",
    undefined,
  ] as const) {
    const task = state ? ({ state } as TaskRun) : undefined;
    expect(
      feedbackStatuses(["id"], [candidate], { get: () => task })[0]?.state,
    ).toBe("on_hold");
  }
  const statuses = (decisions: (typeof latest | typeof reopen)[]) =>
    feedbackStatuses(
      ["id"],
      [
        {
          ...candidate,
          decisions,
          finishedPull: { ...pull, evidenceCount: 1 },
        },
      ],
      { get: () => undefined },
    );
  expect(statuses([latest])).toEqual([
    {
      id: "id",
      state: "merged",
      pullRequestUrl: pull.url,
      reason: "x".repeat(300),
    },
  ]);
  expect(statuses([latest, reopen])).toEqual([
    { id: "id", state: "waiting", reason: "again" },
  ]);
});
