import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createGitHubApi } from "./githubApi.js";
import { openInboxStore } from "./inboxStore.js";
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
  async function restart() {
    const inbox = await openInboxStore({ directory });
    const watcher = createPullWatcher({
      factoryIds: () => [undefined, "other", task.id],
      tasks: {
        get: (id) =>
          id === task.id ? task : { ...task, manualPublishOnly: false },
      },
      inbox,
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
  expect((await restart()).unreadCount()).toBe(0);
  pullActivity.mockClear();
  await restart();
  expect(pullActivity).not.toHaveBeenCalled();
  expect(task.manualPublishOnly).toBe(true);
  expect((await restart()).pullClosed(task.id, 51, "b".repeat(40))).toBe(false);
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
    factoryIds: () => [task.id],
    tasks: { get: () => task },
    inbox: { pullClosed: () => false, recordPull },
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
