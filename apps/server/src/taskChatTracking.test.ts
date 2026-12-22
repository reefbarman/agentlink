import { expect, it, vi } from "vitest";
import type { AssistantServerAuth } from "./assistantServer.js";
import { createTaskChatTracking } from "./taskChatTracking.js";
import type { TaskRun } from "./taskStore.js";

const task: TaskRun = {
  id: "aaaaaaaaaaaa",
  projectId: "task-aaaaaaaaaaaa",
  repository: "https://github.com/reefbarman/site",
  objective: "Update the page\nMore detail",
  branch: "agentlink/update-the-page-aaaaaaaaaaaa",
  workspace: "/w/aaaaaaaaaaaa/site",
  state: "validating",
  origin: { projectId: "home", sessionId: "origin" },
  sessionId: "workspace",
  here: true,
  attempts: 1,
  evidence: [],
  effects: [],
  createdAt: 1,
  updatedAt: 2,
};
const done: TaskRun = { ...task, state: "published", finishedAt: 3 };

function bridge() {
  return {
    linkSession: vi.fn(async () => {}),
    followSession: vi.fn(),
    adoptSession: vi.fn(async () => {}),
    attachWork: vi.fn(async () => {}),
    detachWork: vi.fn(),
    noteWork: vi.fn(),
    unlinkSession: vi.fn(async () => {}),
  };
}

function fixture() {
  const home = bridge();
  const other = bridge();
  const deliveries = { taskChanged: vi.fn(), forget: vi.fn() };
  const auth = {} as AssistantServerAuth;
  const tracking = createTaskChatTracking({
    bridges: new Map([
      ["other", other],
      ["home", home],
    ]),
    ownerDeliveryAuth: () => auth,
    deliveries,
    log: vi.fn(),
  });
  return { tracking, home, other, deliveries, auth };
}

it("routes a factory follow-up to the visible bridge hosting the hidden task chat", async () => {
  const { tracking, other, auth } = fixture();
  const factory = { ...done, origin: undefined, manualPublishOnly: true };
  await tracking.restore(factory);
  expect(tracking.chatProject(factory)).toBe("other");
  expect(other.linkSession).toHaveBeenCalledWith(auth, "workspace", {
    projectId: "task-aaaaaaaaaaaa",
    title: "Task: Update the page",
  });
  expect(tracking.chatProject(done)).toBe("home");
});

it("detaches Work here synchronously before handing the outcome to delivery, then adopts the task chat", async () => {
  const { tracking, home, deliveries, auth } = fixture();
  await tracking.taskChanged(task);
  await tracking.taskChanged(task);
  expect(home.attachWork).toHaveBeenCalledExactlyOnceWith(auth, "origin", {
    projectId: task.projectId,
    workspaceSessionId: "workspace",
    title: "Update the page",
  });
  expect(home.noteWork).toHaveBeenCalledOnce();
  expect(home.followSession).toHaveBeenCalledOnce();
  deliveries.taskChanged.mockClear();
  home.linkSession.mockClear();
  const update = tracking.taskChanged(done);
  expect(home.detachWork).toHaveBeenCalledExactlyOnceWith("origin");
  expect(deliveries.taskChanged).toHaveBeenCalledExactlyOnceWith(done);
  expect(home.detachWork).toHaveBeenCalledBefore(deliveries.taskChanged);
  expect(deliveries.taskChanged).toHaveBeenCalledBefore(home.linkSession);
  await update;
  expect(home.adoptSession).toHaveBeenCalledExactlyOnceWith(
    auth,
    "workspace",
    "Task: Update the page",
  );
});

it("relinks saved chats on restart without taking over the origin or replaying outcomes", async () => {
  const { tracking, home, other, deliveries, auth } = fixture();
  await tracking.restore(done);
  expect(home.linkSession).toHaveBeenCalledWith(auth, "workspace", {
    projectId: task.projectId,
    title: "Task: Update the page",
  });
  expect(home.adoptSession).not.toHaveBeenCalled();
  expect(home.followSession).not.toHaveBeenCalled();
  const active = { ...task, id: "bbbbbbbbbbbb", sessionId: "live" };
  await tracking.restore(active);
  await tracking.restore(active);
  expect(home.followSession).toHaveBeenCalledExactlyOnceWith(auth, "live", {
    title: "Task: Update the page",
    prompt: task.objective,
  });
  expect(home.attachWork).not.toHaveBeenCalled();
  expect(other.linkSession).not.toHaveBeenCalled();
  expect(deliveries.taskChanged).not.toHaveBeenCalled();
});

it("forgets delivery and tracking on deletion, detaches the origin and unlinks every project", async () => {
  const { tracking, home, other, deliveries } = fixture();
  await tracking.taskChanged(task);
  await tracking.forget(task.id, task.sessionId);
  expect(deliveries.forget).toHaveBeenCalledWith(task.id);
  expect(home.detachWork).toHaveBeenCalledWith("origin");
  expect(home.unlinkSession).toHaveBeenCalledWith("workspace");
  expect(other.unlinkSession).toHaveBeenCalledWith("workspace");
  // Reusing the ID must not inherit the old attachment, activity or last notice.
  await tracking.taskChanged(task);
  expect(home.followSession).toHaveBeenCalledTimes(2);
  expect(home.attachWork).toHaveBeenCalledTimes(2);
  expect(home.noteWork).toHaveBeenCalledTimes(2);
});
