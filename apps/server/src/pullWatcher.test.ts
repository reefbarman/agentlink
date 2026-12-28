import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createGitHubApi } from "./githubApi.js";
import { openInboxStore } from "./inboxStore.js";
import { readPullActivity } from "./pullActivity.js";
import { startsFollowUp } from "./pullFollowUp.js";
import { createPullWatcher } from "./pullWatcher.js";
import type { TaskRun } from "./taskStore.js";

const head = "34c319085152f4da6f728cba6b2e1b7c737c4252";
const task = {
  id: "d0e6480e824a",
  projectId: "task-51",
  sessionId: "original",
  manualPublishOnly: true,
  state: "published",
  repository: "https://github.com/reefbarman/agentlink",
  connectionId: "owner",
  publishedCommit: head,
  effects: [] as TaskRun["effects"],
  branch: "factory",
  pullRequest: {
    number: 51,
    url: "https://github.com/reefbarman/agentlink/pull/51",
  },
} as TaskRun;

it("groups #51's failed check, same-account review, inline and issue comments atomically across restarts", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "watch-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const user = { login: "reefbarman" };
  const pr = { state: "open", user, head: { sha: head, ref: task.branch } };
  const comment = {
    id: 3,
    user,
    body: "Use the merge base",
    path: "DEVELOPMENT.md",
  };
  const check = {
    id: 156617198993,
    name: "verify",
    status: "completed",
    conclusion: "failure",
  };
  const routes = new Map<string, unknown>([
    ["/pulls/51", pr],
    [
      `/commits/${head}/check-runs`,
      {
        check_runs: [
          check,
          { ...check, id: 22, conclusion: "success", name: "macos" },
        ],
      },
    ],
    [
      "/pulls/51/reviews",
      [{ id: 6451012397, user, state: "COMMENTED", body: "Run the formatter" }],
    ],
    ["/pulls/51/comments", [comment]],
    ["/issues/51/comments", [{ id: 3, user, body: "Please check the title" }]],
  ]);
  const api = createGitHubApi({
    fetch: async (url, init) => {
      expect(init?.method).toBe("GET");
      const path = new URL(String(url)).pathname.replace(
        "/repos/reefbarman/agentlink",
        "",
      );
      return Response.json(routes.get(path));
    },
  });
  const pullActivity = vi.fn(async () =>
    api.pullActivity("fixture", { owner: "reefbarman", name: "agentlink" }, 51),
  );
  const changed = vi.fn();
  const log = vi.fn();
  const finishPull = vi.fn();
  async function restart() {
    const inbox = await openInboxStore({ directory });
    const watcher = createPullWatcher({
      finishPull,
      factoryIds: () => [undefined, "other", task.id],
      tasks: {
        get: (id) =>
          id === task.id ? task : { ...task, manualPublishOnly: false },
      },
      inbox,
      repositories: { get: () => undefined },
      runner: {
        followUpPull: async () => undefined,
        settleFollowUp: async () => undefined,
        deliverPullReplies: async () => undefined,
      },
      publisher: { pullActivity },
      paused: () => false,
      changed,
      log,
    });
    await watcher.start();
    await watcher.close();
    return inbox;
  }
  const first = await restart();
  expect(log).not.toHaveBeenCalled();
  expect(pullActivity).toHaveBeenCalledExactlyOnceWith(
    "owner",
    task.repository,
    51,
    expect.any(AbortSignal),
  );
  expect(first.list()).toMatchObject([
    {
      taskId: task.id,
      sessionId: "original",
      kind: "task_pr_activity",
      read: false,
    },
  ]);
  for (const value of [
    "verify",
    "Run the formatter",
    "Use the merge base",
    "Please check the title",
  ])
    expect(first.list()[0]!.body).toContain(value);
  expect(first.list()[0]!.body).not.toContain("macos");
  expect((await restart()).list()).toEqual(first.list());
  expect(changed).toHaveBeenCalledTimes(1);
  comment.body = "Show the target branch";
  const edited = await restart();
  expect(edited.list()).toHaveLength(1);
  expect(edited.list()[0]!.body).toContain(comment.body);
  await edited.markRead("all");
  expect((await restart()).unreadCount()).toBe(0);
  check.id++;
  const rerun = await restart();
  expect(rerun.list()[0]!.body).toBe("CI: verify (failure)");
  pr.state = "closed";
  const legacy = await restart();
  expect(legacy.unreadCount()).toBe(0);
  expect(legacy.pullOutcome(task.id, 51, head)).toBeUndefined();
  expect(finishPull).not.toHaveBeenCalled();
  expect(legacy.pullClosed(task.id, 51, head)).toBe(true);
  const closedAt = "2026-12-22T12:00:00Z";
  routes.set("/pulls/51", { ...pr, merged: true, closed_at: closedAt });
  pullActivity.mockClear();
  expect((await restart()).pullOutcome(task.id, 51, head)).toBe("merged");
  expect(finishPull).toHaveBeenCalledWith(
    task.id,
    task.pullRequest!.url,
    "merged",
    Date.parse(closedAt),
  );
  expect(pullActivity).toHaveBeenCalledTimes(1);
  pullActivity.mockClear();
  await restart();
  expect(pullActivity).not.toHaveBeenCalled();
  expect(task.manualPublishOnly).toBe(true);
  expect((await restart()).pullClosed(task.id, 51, "b".repeat(40))).toBe(false);
});

it.each([
  { state: "ready", unread: false },
  { state: "failed", unread: false },
  { state: "ready", unread: true },
] as const)(
  "records a merge for a $state task and refreshes only on removal (unread: $unread)",
  async ({ state, unread }) => {
    const directory = await mkdtemp(join(tmpdir(), "watch-"));
    const current = { ...task, state };
    const finishPull = vi.fn();
    const changed = vi.fn();
    const runner = {
      followUpPull: vi.fn(),
      settleFollowUp: vi.fn(),
      deliverPullReplies: vi.fn(),
    };
    const pullActivity = vi
      .fn()
      .mockResolvedValueOnce({
        state: "open",
        head,
        branch: task.branch,
        events: [
          {
            key: "failure",
            kind: "check",
            summary: "CI failed",
            fixable: true,
          },
        ],
      })
      .mockResolvedValue({
        state: "closed",
        merged: true,
        closedAt: 123,
        head,
        branch: task.branch,
        events: [],
      });
    async function poll() {
      const inbox = await openInboxStore({ directory });
      const watcher = createPullWatcher({
        factoryIds: () => [task.id],
        tasks: { get: () => current },
        finishPull,
        inbox,
        runner,
        changed,
        publisher: { pullActivity },
        repositories: { get: () => undefined },
        paused: () => false,
        log: vi.fn(),
      });
      await watcher.start();
      await watcher.close();
      return inbox;
    }
    try {
      const inbox = await poll();
      expect(inbox.list()).toEqual([]);
      expect(changed).not.toHaveBeenCalled();
      expect(finishPull).not.toHaveBeenCalled();
      if (unread) {
        await inbox.recordPull(
          task,
          {
            state: "open",
            head,
            branch: task.branch,
            events: [{ key: "prior", summary: "Earlier review" }],
          },
          1,
        );
        expect(inbox.unreadCount()).toBe(1);
      }
      const merged = await poll();
      expect(merged.pullOutcome(task.id, 51, head)).toBe("merged");
      expect(merged.unreadCount()).toBe(0);
      await poll();
      expect(pullActivity).toHaveBeenCalledTimes(2);
      expect(finishPull).toHaveBeenCalledExactlyOnceWith(
        task.id,
        task.pullRequest!.url,
        "merged",
        123,
      );
      expect(changed).toHaveBeenCalledTimes(unread ? 1 : 0);
      expect(runner.followUpPull).not.toHaveBeenCalled();
      expect(runner.settleFollowUp).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("records an explicit unmerged closure only for that published commit", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "watch-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const inbox = await openInboxStore({ directory });
  const activity = await readPullActivity(51, async () => ({
    state: "closed",
    merged: false,
    head: { sha: head, ref: task.branch },
  }));
  await inbox.recordPull(task, activity, 1);
  expect(inbox.pullOutcome(task.id, 51, head)).toBe("closed");
  expect(inbox.pullOutcome(task.id, 51, "different")).toBeUndefined();
});

it("reports missing Checks permission without losing same-account comments", async () => {
  const api = createGitHubApi({
    fetch: async (url) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/pulls/51"))
        return Response.json({
          state: "open",
          head: { sha: head, ref: task.branch },
        });
      if (path.endsWith("/check-runs"))
        return Response.json(
          { message: "Resource not accessible by integration" },
          { status: 403 },
        );
      return Response.json(
        path.endsWith("/issues/51/comments")
          ? [{ id: 7, user: { login: "reefbarman" }, body: "Fix the title" }]
          : [],
      );
    },
  });
  const activity = await api.pullActivity(
    "fixture",
    { owner: "reefbarman", name: "agentlink" },
    51,
  );
  expect(activity.events.map((event) => event.summary)).toEqual([
    expect.stringContaining("Checks read"),
    "Comment: Fix the title",
  ]);
});

it("notes CI jobs that were cancelled or never started, once, without starting a fix", async ({
  onTestFinished,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "watch-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const now = Date.parse("2026-12-22T12:00:00Z");
  // Shaped like PR #53's macOS jobs, which GitHub gave up on.
  const cancelled = {
    id: 1,
    name: "test (macos)",
    status: "completed",
    conclusion: "cancelled",
    started_at: "2026-12-22T10:00:00Z",
    completed_at: "2026-12-22T10:15:00Z",
    output: { title: null, summary: null },
  };
  const waiting = {
    id: 2,
    name: "build",
    status: "queued",
    conclusion: null,
    started_at: "2026-12-22T10:30:00Z",
  };
  const read = () =>
    readPullActivity(
      53,
      async (route) =>
        route === "/pulls/53"
          ? { state: "open", head: { sha: head, ref: task.branch } }
          : route.includes("/check-runs")
            ? {
                check_runs: [
                  cancelled,
                  waiting,
                  { ...waiting, id: 3, started_at: "2026-12-22T11:55:00Z" },
                  { ...waiting, id: 4, status: "in_progress" },
                  { ...cancelled, id: 5, conclusion: "skipped" },
                ],
              }
            : { items: [] },
      now,
    );
  const activity = await read();
  expect(activity.events.map((event) => event.summary)).toEqual([
    "CI: test (macos) (cancelled or never started)",
    "CI: build (not started after an hour)",
  ]);
  expect(activity.events.some((event) => startsFollowUp(event, []))).toBe(
    false,
  );
  const inbox = await openInboxStore({ directory });
  const pull = { ...task, pullRequest: { number: 53, url: "" } } as TaskRun;
  expect(await inbox.recordPull(pull, activity, now)).toBe(true);
  expect(inbox.list()).toMatchObject([
    {
      kind: "task_pr_activity",
      read: false,
      body: expect.stringContaining("test (macos) (cancelled"),
    },
  ]);
  expect(await inbox.recordPull(pull, await read(), now)).toBe(false);

  // A whole matrix does not fit in one note: it says there is more.
  const matrix = Array.from({ length: 6 }, (_, index) => ({
    key: `job-${index}`,
    kind: "notice" as const,
    summary: `CI: ${"x".repeat(110)} ${index} (cancelled or never started)`,
  }));
  await inbox.recordPull(pull, { ...activity, events: matrix }, now);
  const body = inbox.list().find((entry) => !entry.read)!.body!;
  expect(body).toMatch(/… More on the pull request\.$/u);
  expect(body.length).toBeLessThanOrEqual(500);
});

it("times a queued check without a start time from when it was first seen", async () => {
  let checks = [{ id: 9, name: "build", status: "queued", started_at: null }];
  let now = Date.parse("2026-12-22T12:00:00Z");
  const api = createGitHubApi({
    now: () => now,
    fetch: async (url) => {
      const path = new URL(String(url)).pathname;
      return Response.json(
        path.endsWith("/pulls/53")
          ? { state: "open", head: { sha: head, ref: task.branch } }
          : path.endsWith("/check-runs")
            ? { check_runs: checks }
            : [],
      );
    },
  });
  const events = async () =>
    (
      await api.pullActivity(
        "fixture",
        { owner: "reefbarman", name: "agentlink" },
        53,
      )
    ).events;
  expect(await events()).toEqual([]);
  now += 59 * 60_000;
  expect(await events()).toEqual([]);
  now += 2 * 60_000;
  const late = await events();
  expect(late).toMatchObject([
    { kind: "notice", summary: "CI: build (not started after an hour)" },
  ]);
  // The same event on every later poll, so Inbox records it once.
  now += 5 * 60_000;
  expect(await events()).toEqual(late);
  checks = [{ ...checks[0]!, status: "in_progress" }];
  expect(await events()).toEqual([]);
});

it("backs off a moved head, pauses during maintenance and stops polling on close", async () => {
  vi.useFakeTimers();
  const pullActivity = vi.fn(async () => ({
    state: "open" as const,
    head: "b".repeat(40),
    branch: task.branch,
    events: [],
  }));
  let paused = false;
  const recordPull = vi.fn();
  const watcher = createPullWatcher({
    finishPull: vi.fn(),
    factoryIds: () => [task.id],
    tasks: { get: () => task },
    inbox: {
      pullClosed: () => false,
      pullOutcome: () => undefined,
      pullFollowUps: () => [],
      recordPull,
    },
    repositories: { get: () => undefined },
    runner: {
      followUpPull: async () => undefined,
      settleFollowUp: async () => undefined,
      deliverPullReplies: async () => undefined,
    },
    publisher: { pullActivity },
    changed: vi.fn(),
    log: vi.fn(),
    paused: () => paused,
  });
  try {
    await watcher.start();
    await vi.advanceTimersByTimeAsync(300000);
    expect(pullActivity).toHaveBeenCalledTimes(1);
    paused = true;
    await vi.advanceTimersByTimeAsync(300000);
    expect(pullActivity).toHaveBeenCalledTimes(1);
    paused = false;
    await vi.advanceTimersByTimeAsync(300000);
    expect(pullActivity).toHaveBeenCalledTimes(2);
    await watcher.close();
    await vi.advanceTimersByTimeAsync(3600000);
    expect(pullActivity).toHaveBeenCalledTimes(2);
    expect(recordPull).not.toHaveBeenCalled();
  } finally {
    await watcher.close();
    vi.useRealTimers();
  }
});

it("stops holding back a failed fix when GitHub can no longer be read", async () => {
  vi.useFakeTimers();
  const settleFollowUp = vi.fn(async () => undefined);
  const watcher = createPullWatcher({
    finishPull: vi.fn(),
    factoryIds: () => [task.id],
    tasks: {
      get: () => waiting,
    },
    inbox: {
      pullClosed: () => false,
      pullOutcome: () => undefined,
      pullFollowUps: () => [],
      recordPull: vi.fn(),
    },
    repositories: {
      get: (repository) => ({
        repository,
        validation: ["npm test"],
        publish: { connectionId: "owner", grantedAt: 0 },
        followUp: { accounts: [], grantedAt: 0 },
        updatedAt: 0,
      }),
    },
    runner: {
      followUpPull: async () => undefined,
      settleFollowUp,
      deliverPullReplies: async () => undefined,
    },
    publisher: {
      pullActivity: async () => {
        throw new Error("signed out");
      },
    },
    changed: vi.fn(),
    log: vi.fn(),
    paused: () => false,
  });
  const waiting: TaskRun = {
    ...task,
    state: "failed",
    automaticFollowUp: { attempts: 1, handled: [], running: true },
  };
  try {
    await watcher.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settleFollowUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(settleFollowUp).toHaveBeenCalledWith(task.id);
  } finally {
    await watcher.close();
    vi.useRealTimers();
  }
});
