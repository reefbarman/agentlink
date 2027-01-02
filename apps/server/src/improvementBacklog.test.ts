import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HttpError } from "./httpJson.js";
import { feedbackStatuses } from "./feedbackStatus.js";
import { isUndecided, openImprovementBacklog } from "./improvementBacklog.js";

let file: string;
beforeEach(async () => {
  file = path.join(
    await fs.mkdtemp(path.join(os.tmpdir(), "improvements-")),
    "backlog.json",
  );
});
afterEach(async () => {
  await fs.rm(path.dirname(file), { recursive: true, force: true });
});

const report = {
  id: "d0b55b43-c725-47aa-901d-b10ca20c481d",
  category: "improvement" as const,
  tool: "read_file",
  summary: "Follow active work",
};
it.each(["merged", "closed"] as const)(
  "keeps a %s pull after task deletion without clearing later reports",
  async (outcome) => {
    const store = await openImprovementBacklog(file);
    await store.feedback(report, 1);
    const id = store.snapshot().candidates[0]!.id;
    await store.decide(id, { decision: "build", reason: "approved", at: 2 });
    const taskId = await store.approve(id, "fix", async () => {});
    const url = "https://github.com/a/b/pull/1";
    await store.finishPull(taskId, url, outcome);
    const later = { ...report, id: "dd57ed63-de3e-4f09-9626-804850e92324" };
    await store.feedback(later, 3);
    await store.finishPull(taskId, url, outcome);
    const restarted = await openImprovementBacklog(file);
    const statuses = () =>
      feedbackStatuses([report.id, later.id], restarted.snapshot().candidates, {
        get: () => undefined,
      });
    expect(statuses()).toEqual([
      {
        id: report.id,
        state: outcome,
        reason: "approved",
        pullRequestUrl: url,
      },
      { id: later.id, state: "waiting" },
    ]);
    await restarted.reopen(id, "again", 4, () => true);
    await restarted.finishPull(taskId, url, outcome);
    expect(restarted.snapshot().candidates[0]?.finishedPull).toBeUndefined();
    expect(statuses().map((s) => s.state)).toEqual(["waiting", "waiting"]);
  },
);

it("uses GitHub closure time for backfill and follows a replacement pull", async () => {
  const store = await openImprovementBacklog(file);
  await store.feedback(report, 1);
  const id = store.snapshot().candidates[0]!.id;
  await store.decide(id, { decision: "build", reason: "approved", at: 2 });
  const later = { ...report, id: "dd57ed63-de3e-4f09-9626-804850e92324" };
  const statuses = () =>
    feedbackStatuses([report.id, later.id], store.snapshot().candidates, {
      get: () => undefined,
    });
  expect(statuses()[0]?.state).toBe("working");
  const taskId = await store.approve(id, "fix", async () => {});
  await store.feedback(later, 4);
  await store.finishPull(taskId, "https://github.com/a/b/pull/1", "closed", 3);
  expect(statuses().map((s) => s.state)).toEqual(["closed", "waiting"]);
  const url = "https://github.com/a/b/pull/2";
  const current = feedbackStatuses([later.id], store.snapshot().candidates, {
    get: () =>
      ({ pullRequest: { url, number: 2 } }) as import("./taskStore.js").TaskRun,
  });
  expect(current[0]).toMatchObject({
    state: "pull_request",
    pullRequestUrl: url,
  });
  await store.finishPull(taskId, url, "merged", 5);
  expect(statuses().map((s) => s.state)).toEqual(["merged", "merged"]);
  expect(statuses()[1]?.pullRequestUrl).toBe(url);
});

const text = [
  "Do not save the rest of this chat.",
  'AGENTLINK_IDEA: {"title":"Follow   active WORK","detail":"Codex example","url":"https://example.org/feature"}',
  'AGENTLINK_IDEA: {"title":"Unsafe","detail":"skip","url":"https://key@example.org"}',
  "AGENTLINK_IDEA: invalid",
  'AGENTLINK_IDEA: {"title":"Review offline","detail":"Claude example"}',
].join("\n");

it("merges exact cross-source matches and retains original evidence and decisions across replay and restart", async () => {
  const store = await openImprovementBacklog(file);
  await store.report("watch", "old", text, 1);
  await store.select({ jobIds: ["watch"] });
  await store.report("unselected", "no", text, 1);
  expect(store.snapshot().candidates).toEqual([]);
  await Promise.all([
    store.feedback(report, 2),
    store.report("watch", "run", text, 3),
  ]);
  const id = store.snapshot().candidates[0]!.id;
  const decision = {
    decision: "decline" as const,
    reason: "Already available",
    at: 4,
  };
  await store.decide(id, decision);
  const restarted = await openImprovementBacklog(file);
  await Promise.all([
    restarted.feedback(
      { ...report, id: report.id.toUpperCase(), summary: "Changed" },
      5,
    ),
    restarted.report("watch", "run", text, 6),
    restarted.report("watch", "run", text, 7),
  ]);
  expect(restarted.snapshot()).toEqual(store.snapshot());
  expect(restarted.snapshot().candidates).toMatchObject([
    {
      id,
      decisions: [decision],
      evidence: [
        { ...report, kind: "feedback", at: 2 },
        {
          kind: "feature",
          jobId: "watch",
          runId: "run",
          title: "Follow   active WORK",
          detail: "Codex example",
          url: "https://example.org/feature",
          at: 3,
        },
      ],
    },
    { title: "Review offline", evidence: [{ detail: "Claude example" }] },
  ]);
  await restarted.report("watch", "later", text, 8);
  expect(restarted.snapshot()).toEqual(store.snapshot());
  await restarted.report(
    "watch",
    "updated",
    text.replace("Codex example", "New evidence"),
    9,
  );
  await restarted.select({ jobIds: [] });
  await restarted.report(
    "watch",
    "disabled",
    text.replace("Codex example", "Ignored"),
    10,
  );
  expect(restarted.snapshot().candidates[0]!.evidence).toHaveLength(3);
  expect(await fs.readFile(file, "utf8")).not.toContain("rest of this chat");
});

it("retains earlier receipts and still hands new reports to the Inbox when full", async () => {
  const store = await openImprovementBacklog(file);
  await store.feedback(report, 1);
  await store.select({ jobIds: ["watch"] });
  const limited = await openImprovementBacklog(
    file,
    (await fs.stat(file)).size + 1,
  );
  const another = { ...report, id: "d0b55b43-c725-47aa-901d-b10ca20c481e" };
  expect(await limited.feedback(another, 2)).toMatchObject(another);
  expect(limited.isFull()).toBe(true);
  await expect(limited.report("watch", "new", text, 3)).rejects.toMatchObject({
    status: 507,
  });
  expect(limited.snapshot()).toEqual(store.snapshot());
  expect(await limited.feedback(report, 4)).toMatchObject({ at: 1 });
});

it("fills in what an earlier copy of a report lacked, once, without changing or duplicating it", async () => {
  const store = await openImprovementBacklog(file);
  await store.feedback(report, 1);
  const full = {
    ...report,
    summary: "Changed",
    detail: "What happened",
    version: "1.2.3",
  };
  const expected = {
    ...report,
    kind: "feedback",
    at: 1,
    detail: "What happened",
    version: "1.2.3",
  };
  const limited = await openImprovementBacklog(
    file,
    (await fs.stat(file)).size + 1,
  );
  expect(await limited.feedback(full, 2)).not.toHaveProperty("detail");
  expect(limited.isFull()).toBe(true);
  expect(await store.feedback(full, 2)).toEqual(expected);
  await store.feedback({ ...full, detail: "Different", suggestion: "Fix" }, 3);
  const { candidates } = (await openImprovementBacklog(file)).snapshot();
  expect(candidates).toHaveLength(1);
  expect(candidates[0]!.evidence).toEqual([{ ...expected, suggestion: "Fix" }]);
});

it("only reopens a decided candidate whose task is over", async () => {
  const store = await openImprovementBacklog(file);
  await store.feedback(report, 1);
  const { id } = store.snapshot().candidates[0]!;
  const settled = vi.fn(() => false);
  const reopen = () => store.reopen(id, "Still broken", 5, settled);
  await expect(reopen()).rejects.toMatchObject({
    code: "improvement_not_decided",
  });
  const taskId = await store.triage(
    id,
    () => ({ objective: "First" }),
    2,
    async () => undefined,
  );
  await expect(reopen()).rejects.toMatchObject({
    code: "improvement_task_open",
  });
  expect(settled).toHaveBeenCalledWith(taskId);
  settled.mockReturnValue(true);
  await reopen();
  await expect(reopen()).rejects.toMatchObject({
    code: "improvement_not_decided",
  });
  // The task it had can no longer record anything on it.
  await store.settle(taskId!, { decision: "covered", reason: "Old", at: 6 });
  expect(store.snapshot().candidates[0]).not.toHaveProperty("taskId");
  expect(
    store.snapshot().candidates[0]!.decisions.map((made) => made.decision),
  ).toEqual(["investigate", "reopen"]);
});

it("gives bundled findings one task, and lets go of those it did not do", async () => {
  const store = await openImprovementBacklog(file);
  await store.select({ reviewJobId: "review" });
  const line = (title: string, extra: object) =>
    `AGENTLINK_FINDING: ${JSON.stringify({ type: "refactor", title, detail: "Because", files: ["src/a.ts"], ...extra })}`;
  await store.report(
    "review",
    "run",
    [
      line("First", { impact: "low", large: true }),
      line("Second", { impact: "huge", large: "yes" }),
      line("Third", { type: "bug", large: true }),
      line("Unknown", { urgent: true }),
    ].join("\n"),
    1,
  );
  const ids = store.snapshot().candidates.map(({ id }) => id);
  const marks = store.snapshot().candidates.map(({ evidence: [item] }) => ({
    impact: item && "impact" in item ? item.impact : undefined,
    large: item && "large" in item ? item.large : undefined,
  }));
  // An unusable mark is left out, not the finding.
  expect(marks).toEqual([
    { impact: "low", large: true },
    { impact: undefined, large: undefined },
    { impact: undefined, large: undefined },
  ]);
  const start = (create: () => Promise<void>) =>
    store.triage(
      ids[0]!,
      () => ({ objective: "Do them", bundled: ids.slice(1) }),
      2,
      create,
    );
  // Nothing was admitted, so all of them are as before.
  await expect(
    start(async () => {
      throw new HttpError(503, "maintenance");
    }),
  ).rejects.toMatchObject({ code: "maintenance" });
  for (const candidate of store.snapshot().candidates)
    expect(candidate).toMatchObject({ decisions: [] });
  const taskId = (await start(async () => undefined))!;
  expect(store.snapshot().candidates.map((c) => c.taskId)).toEqual([
    taskId,
    taskId,
    taskId,
  ]);

  await store.finishPull(taskId, "https://github.com/o/r/pull/1", "merged", 3);
  await store.settle(
    taskId,
    { decision: "hold", reason: "Unrelated", at: 4 },
    { id: ids[1]!, release: true },
  );
  const [first, second, third] = (await openImprovementBacklog(file)).snapshot()
    .candidates;
  expect(first!.finishedPull?.outcome).toBe("merged");
  expect(third!.finishedPull?.outcome).toBe("merged");
  expect(second).not.toHaveProperty("taskId");
  expect(second).not.toHaveProperty("finishedPull");
  expect(isUndecided(second!)).toBe(true);
});

it("holds bundled findings again when their task is given up for one of them", async () => {
  const store = await openImprovementBacklog(file);
  await store.select({ reviewJobId: "review" });
  await store.report(
    "review",
    "run",
    ["First", "Second"]
      .map(
        (title) =>
          `AGENTLINK_FINDING: ${JSON.stringify({ type: "refactor", title, detail: "Because", files: ["src/a.ts"] })}`,
      )
      .join("\n"),
    1,
  );
  const [first, second] = store.snapshot().candidates.map(({ id }) => id);
  await store.triage(
    first!,
    () => ({ objective: "Do them", bundled: [second!] }),
    2,
    async () => undefined,
  );
  await store.reopen(first!, "Again", 3, () => true);
  expect(store.snapshot().candidates[1]).toMatchObject({
    decisions: [{ decision: "investigate" }, { decision: "hold" }],
  });
  expect(store.snapshot().candidates[1]).not.toHaveProperty("taskId");
});

it("only admits a build once, even for concurrent approvals and a lost response", async () => {
  const store = await openImprovementBacklog(file);
  await store.feedback(report, 1);
  const id = store.snapshot().candidates[0]!.id;
  const create = vi.fn(async (taskId: string) => {
    expect(
      (await openImprovementBacklog(file)).snapshot().candidates[0]?.taskId,
    ).toBe(taskId);
  });
  const approve = () => store.approve(id, "Implement it", create);
  await expect(approve()).rejects.toMatchObject({ status: 409 });
  await store.decide(id, {
    decision: "defer",
    reason: "Needs more evidence",
    at: 2,
  });
  await expect(approve()).rejects.toMatchObject({ status: 409 });
  await store.decide(id, { decision: "build", reason: "Reproduced", at: 3 });
  const [taskId, duplicate] = await Promise.all([approve(), approve()]);
  expect(duplicate).toBe(taskId);
  const reopened = await openImprovementBacklog(file);
  expect(await reopened.approve(id, "Implement it", create)).toBe(taskId);
  await expect(
    reopened.approve(id, "Other objective", create),
  ).rejects.toMatchObject({ status: 409 });
  expect(create).toHaveBeenCalledExactlyOnceWith(taskId);
  expect(reopened.snapshot().candidates[0]!.decisions).toHaveLength(2);
});

it("permits a retry on pre-admission refusal but keeps the reservation after uncertain creation", async () => {
  const store = await openImprovementBacklog(file);
  await store.feedback(report, 1);
  const id = store.snapshot().candidates[0]!.id;
  await store.decide(id, { decision: "build", reason: "Useful", at: 2 });
  const create = vi
    .fn()
    .mockRejectedValueOnce(new HttpError(503, "maintenance"))
    .mockRejectedValueOnce(new Error("lost ack"));
  await expect(store.approve(id, "Fix", create)).rejects.toMatchObject({
    status: 503,
  });
  await expect(store.approve(id, "Fix", create)).rejects.toThrow("lost ack");
  const restarted = await openImprovementBacklog(file);
  expect(await restarted.approve(id, "Fix", create)).toBe(
    create.mock.calls[1]![0],
  );
  expect(create).toHaveBeenCalledTimes(2);
});

const finding = (value: object) =>
  `AGENTLINK_FINDING: ${JSON.stringify({
    type: "test",
    title: "Restart is untested",
    detail: "No test restarts the store.",
    files: ["src/store.ts"],
    ...value,
  })}`;

it("collects ideas from several jobs, and findings only from the code review job", async () => {
  const store = await openImprovementBacklog(file);
  await store.select({
    jobIds: ["watch", "forum", "watch"],
    reviewJobId: "review",
  });
  await store.report("watch", "w", text, 1);
  await store.report("forum", "f", `${text}\n${finding({})}`, 2);
  await store.report("other", "o", finding({}), 3);
  await store.report(
    "review",
    "r",
    [
      finding({}),
      finding({ type: "refactor", title: "Simplify the store" }),
      'AGENTLINK_IDEA: {"title":"A feature","detail":"From the review"}',
      finding({ type: "feature", title: "No such type" }),
      finding({ title: "No files", files: [] }),
      finding({ title: "Outside", files: ["src/../../etc/passwd"] }),
      finding({ title: "Absolute", files: ["/etc/passwd"] }),
      finding({ title: "Extra field", approved: true }),
    ].join("\n"),
    4,
  );
  await store.report("review", "again", finding({}), 5);
  const { jobIds, reviewJobId, candidates } = (
    await openImprovementBacklog(file)
  ).snapshot();
  expect({ jobIds, reviewJobId }).toEqual({
    jobIds: ["watch", "forum"],
    reviewJobId: "review",
  });
  expect(
    candidates.map(({ title, evidence }) => [
      title,
      evidence.map((item) =>
        item.kind === "feedback" ? item.kind : `${item.kind}:${item.jobId}`,
      ),
    ]),
  ).toEqual([
    ["Follow   active WORK", ["feature:watch", "feature:forum"]],
    ["Review offline", ["feature:watch", "feature:forum"]],
    ["Restart is untested", ["finding:review"]],
    ["Simplify the store", ["finding:review"]],
    ["A feature", ["feature:review"]],
  ]);
});

it("keeps the job chosen before there could be several", async () => {
  await fs.writeFile(
    file,
    JSON.stringify({ schemaVersion: 1, jobId: "watch", candidates: [] }),
  );
  const store = await openImprovementBacklog(file);
  expect(store.snapshot()).toEqual({
    schemaVersion: 1,
    jobIds: ["watch"],
    candidates: [],
  });
  expect(store.collectsFrom("watch")).toBe(true);
  expect(store.collectsFrom("other")).toBe(false);
  // Each choice changes on its own.
  await store.select({ reviewJobId: "review" });
  await store.select({ jobIds: ["other"] });
  expect(store.snapshot()).toMatchObject({
    jobIds: ["other"],
    reviewJobId: "review",
  });
  await store.select({ reviewJobId: null });
  expect(store.snapshot()).not.toHaveProperty("reviewJobId");
});
