import type { InboxStore } from "./inboxStore.js";
import type { PublisherClient } from "./publisherClient.js";
import type { TaskStore } from "./taskStore.js";

const INTERVAL = 5 * 60_000;

// No model, runner or write-capable GitHub API. Only an owner message in
// the existing implementation chat can turn an alert into a follow-up.
export function createPullWatcher(options: {
  factoryIds: () => (string | undefined)[];
  tasks: Pick<TaskStore, "get">;
  inbox: Pick<InboxStore, "pullClosed" | "recordPull">;
  publisher: Pick<PublisherClient, "pullActivity">;
  paused: () => boolean;
  changed: () => void;
  log: (message: string) => void;
}) {
  const controller = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  const retry = new Map<string, { delay: number; after: number }>();
  async function poll() {
    for (const id of options.factoryIds()) {
      if (stopped || options.paused()) return;
      if (!id || (retry.get(id)?.after ?? 0) > Date.now()) continue;
      const task = options.tasks.get(id);
      if (
        !task?.manualPublishOnly ||
        task.state !== "published" ||
        !task.pullRequest ||
        !task.connectionId ||
        !task.publishedCommit ||
        options.inbox.pullClosed(
          id,
          task.pullRequest.number,
          task.publishedCommit,
        )
      )
        continue;
      try {
        const result = await options.publisher.pullActivity(
          task.connectionId,
          task.repository,
          task.pullRequest.number,
          controller.signal,
        );
        if (stopped || options.paused()) return;
        if (options.tasks.get(id) !== task) continue;
        if (
          result.state === "open" &&
          (result.head !== task.publishedCommit ||
            result.branch !== task.branch)
        )
          throw new Error("Branch moved");
        if (await options.inbox.recordPull(task, result, Date.now()))
          options.changed();
        retry.delete(id);
      } catch {
        if (stopped) return;
        const delay = Math.min(
          60 * 60_000,
          (retry.get(id)?.delay ?? INTERVAL) * 2,
        );
        retry.set(id, { delay, after: Date.now() + delay });
        options.log(
          `PR watcher: cannot verify task ${id} PR #${task.pullRequest.number}; retrying in ${delay / 60000} minutes`,
        );
      }
    }
  }
  function tick() {
    if (stopped) return;
    running = poll()
      .catch(() => options.log("PR watcher poll failed"))
      .finally(() => {
        if (!stopped) timer = setTimeout(tick, INTERVAL);
      });
  }
  return {
    start() {
      if (!running) tick();
      return running;
    },
    async close() {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
