import type { AskAgentBridge } from "./askAgentBridge.js";
import type { AssistantServerAuth } from "./assistantServer.js";
import { workNotice, type TaskDeliveries } from "./taskResultDelivery.js";
import { isActiveTask, type TaskRun } from "./taskStore.js";

type TaskChatBridge = Pick<
  AskAgentBridge,
  | "linkSession"
  | "followSession"
  | "adoptSession"
  | "unlinkSession"
  | "attachWork"
  | "detachWork"
  | "noteWork"
>;

/** A task has its own chat and may also temporarily occupy its origin chat. */
export function createTaskChatTracking(options: {
  bridges: ReadonlyMap<string, TaskChatBridge>;
  ownerDeliveryAuth: () => AssistantServerAuth | undefined;
  deliveries: Pick<TaskDeliveries, "taskChanged" | "forget">;
  log: (line: string) => void;
}) {
  const { bridges, ownerDeliveryAuth, deliveries, log } = options;
  const activity = new Map<string, boolean>();
  const shownIn = new Map<string, NonNullable<TaskRun["origin"]>>();
  const workStates = new Map<string, TaskRun["state"]>();

  // Link in the originating project (or the first available chat list).
  // Only adopt a session we were previously following, not a saved result.
  function chatProject(task: TaskRun) {
    const origin = task.origin?.projectId;
    return origin && bridges.has(origin) ? origin : bridges.keys().next().value;
  }

  async function showTaskChat(task: TaskRun) {
    const sessionId = task.sessionId;
    if (!sessionId) return;
    const bridge = bridges.get(chatProject(task) ?? "");
    const auth = ownerDeliveryAuth();
    if (!bridge || !auth) return;
    const title = `Task: ${task.objective.split("\n", 1)[0]!.slice(0, 80)}`;
    const active = isActiveTask(task);
    const was = activity.get(task.id);
    activity.set(task.id, active);
    try {
      await bridge.linkSession(auth, sessionId, {
        projectId: task.projectId,
        title,
      });
      if (active && was !== true) {
        bridge.followSession(auth, sessionId, {
          title,
          prompt: task.objective,
        });
      } else if (!active && was === true) {
        await bridge.adoptSession(auth, sessionId, title);
      }
    } catch (error) {
      log(`Could not show task ${task.id}'s chat: ${message(error)}`);
    }
  }

  function detach(taskId: string) {
    const shown = shownIn.get(taskId);
    if (!shown) return;
    bridges.get(shown.projectId)?.detachWork(shown.sessionId);
    shownIn.delete(taskId);
  }

  async function showWorkHere(
    task: TaskRun,
    origin: NonNullable<TaskRun["origin"]>,
  ) {
    const previous = workStates.get(task.id);
    workStates.set(task.id, task.state);
    const bridge = bridges.get(origin.projectId);
    const auth = ownerDeliveryAuth();
    if (!bridge || !auth || !task.sessionId) return;
    try {
      if (!shownIn.has(task.id)) {
        shownIn.set(task.id, origin);
        await bridge.attachWork(auth, origin.sessionId, {
          projectId: task.projectId,
          workspaceSessionId: task.sessionId,
          title: task.objective.split("\n", 1)[0]!.slice(0, 120),
        });
      }
      const notice = previous !== task.state ? workNotice(task) : undefined;
      if (notice) bridge.noteWork(origin.sessionId, notice);
    } catch (error) {
      log(
        `Could not show task ${task.id}'s work in its chat: ${message(error)}`,
      );
    }
  }

  return {
    chatProject,
    // Restoring a clone only relinks its chat. Delivery replays separately.
    restore: showTaskChat,
    taskChanged(task: TaskRun) {
      const origin = task.here && isActiveTask(task) ? task.origin : undefined;
      const shown = shownIn.get(task.id);
      // Release the chat synchronously before delivery can start a turn in it.
      if (
        shown &&
        (shown.projectId !== origin?.projectId ||
          shown.sessionId !== origin.sessionId)
      ) {
        detach(task.id);
      }
      if (!origin) workStates.delete(task.id);
      const work = origin ? showWorkHere(task, origin) : undefined;
      deliveries.taskChanged(task);
      return Promise.all([work, showTaskChat(task)]);
    },
    async forget(taskId: string, sessionId: string | undefined) {
      deliveries.forget(taskId);
      activity.delete(taskId);
      detach(taskId);
      workStates.delete(taskId);
      if (sessionId) {
        for (const bridge of bridges.values())
          await bridge.unlinkSession(sessionId);
      }
    },
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
