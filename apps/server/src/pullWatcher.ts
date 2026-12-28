import type { InboxStore } from "./inboxStore.js";
import type { ImprovementBacklog } from "./improvementBacklog.js";
import type { PublisherClient } from "./publisherClient.js";
import {
  followUpAccounts,
  followUpFilter,
  pullHead,
  retriesFollowUp,
} from "./pullFollowUp.js";
import type { RepositorySettingsStore } from "./taskRepositories.js";
import type { TaskRunner } from "./taskRunner.js";
import type { TaskStore } from "./taskStore.js";

const INTERVAL = 5 * 60_000;
/** Reached after three failed reads in a row: stop waiting to retry a fix. */
const GIVE_UP_DELAY = INTERVAL * 8;

// No model or write-capable GitHub API. What an event leads to, and whether a
// waiting reply is posted, is the task runner's decision: nothing without the
// repository's follow-up permission.
export function createPullWatcher(options: {
  factoryIds: () => (string | undefined)[];
  finishPull: ImprovementBacklog["finishPull"];
  tasks: Pick<TaskStore, "get">;
  inbox: Pick<
    InboxStore,
    "pullClosed" | "pullOutcome" | "pullFollowUps" | "recordPull"
  >;
  repositories: Pick<RepositorySettingsStore, "get">;
  runner: Pick<
    TaskRunner,
    "deliverPullReplies" | "followUpPull" | "settleFollowUp"
  >;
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
      if (!id) continue;
      if (options.tasks.get(id)?.pullReplies?.length) {
        await options.runner.deliverPullReplies(id, controller.signal);
        if (stopped || options.paused()) return;
      }
      if ((retry.get(id)?.after ?? 0) > Date.now()) continue;
      const task = options.tasks.get(id);
      const retrying = task !== undefined && retriesFollowUp(task);
      if (
        !task ||
        task.retired ||
        !task.pullRequest ||
        !task.connectionId ||
        !task.publishedCommit
      )
        continue;
      const closed = options.inbox.pullClosed(
        id,
        task.pullRequest.number,
        task.publishedCommit,
      );
      if (
        retrying &&
        (closed || !followUpAccounts(options.repositories.get(task.repository)))
      ) {
        // Decided without GitHub, which may no longer be reachable for it.
        await options.runner.settleFollowUp(id);
        continue;
      }
      if (
        closed &&
        options.inbox.pullOutcome(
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
        // Persist before marking the Inbox receipt complete: task deletion
        // removes that receipt, and a failed backlog write must be retried.
        if (result.state === "closed" && typeof result.merged === "boolean") {
          await options.finishPull(
            id,
            task.pullRequest.url,
            result.merged ? "merged" : "closed",
            result.closedAt,
          );
          if (options.tasks.get(id) !== task) continue;
        }
        // Backfills and tasks outside publication or automatic retries only
        // need the outcome. Leave open activity unseen for a later publication.
        if (closed || (task.state !== "published" && !retrying)) {
          if (
            result.state === "closed" &&
            typeof result.merged === "boolean" &&
            (await options.inbox.recordPull(task, result, Date.now()))
          )
            options.changed();
          retry.delete(id);
          continue;
        }
        const head =
          result.state === "open"
            ? pullHead(task, result, Date.now())
            : "current";
        if (
          head === "current" &&
          (await options.inbox.recordPull(
            task,
            result,
            Date.now(),
            followUpFilter(options.repositories.get(task.repository)),
          ))
        )
          options.changed();
        await options.runner.followUpPull(
          id,
          result,
          options.inbox.pullFollowUps(id, task.pullRequest.number),
        );
        if (head !== "current") throw new Error("Branch moved");
        retry.delete(id);
      } catch {
        if (stopped) return;
        const delay = Math.min(
          60 * 60_000,
          (retry.get(id)?.delay ?? INTERVAL) * 2,
        );
        retry.set(id, { delay, after: Date.now() + delay });
        if (retrying && delay >= GIVE_UP_DELAY) {
          await options.runner.settleFollowUp(id);
        }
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
