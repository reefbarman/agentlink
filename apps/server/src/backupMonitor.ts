import * as fs from "node:fs/promises";
import * as path from "node:path";
import { writeFileAtomic } from "./atomicFile.js";
import type { BackupStatus } from "./backupAgent.js";
import { backupProblem, type BackupClient } from "./backupClient.js";
import {
  inboxEntryForBackupProblem,
  type NewInboxEntry,
} from "./inboxStore.js";

/** Poll the backup sidecar and report each failed or overdue backup once, even across restarts. */
export async function createBackupMonitor(options: {
  client: Pick<BackupClient, "status">;
  dataRoot: string;
  projectId: string;
  addToInbox: (entry: NewInboxEntry) => Promise<void>;
  assistantChanged: () => void;
  log: (message: string) => void;
}) {
  const file = path.join(options.dataRoot, "settings", "backup-alert.json");
  const since = Date.now();
  let alertKey = await fs
    .readFile(file, "utf8")
    .then((raw) => String((JSON.parse(raw) as { key?: unknown }).key ?? ""))
    .catch(() => "");
  let lastStatus: BackupStatus = {};
  let pending: Promise<void> | undefined;
  let first: NodeJS.Timeout | undefined;
  let interval: NodeJS.Timeout | undefined;
  let closed = false;

  async function poll() {
    const reached = await options.client.status().catch(() => undefined);
    if (closed) return;
    // Keep the last known result, but don't let a disconnected sidecar
    // suppress overdue alerts indefinitely with a stale running flag.
    if (reached) lastStatus = reached;
    const { runningSince: _running, ...known } = lastStatus;
    const problem = backupProblem(reached ?? known, Date.now(), since);
    if (!problem) return;
    const key =
      problem.kind === "failed"
        ? `failed:${problem.at}`
        : `overdue:${problem.lastSuccessAt ?? 0}`;
    if (key === alertKey) return;
    alertKey = key;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify({ key })}\n`);
    await options.addToInbox(
      inboxEntryForBackupProblem(problem, options.projectId),
    );
    options.assistantChanged();
  }

  function check() {
    if (closed) return;
    pending ??= poll()
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        options.log(`Could not check backups: ${detail}`);
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }

  return {
    check,
    start() {
      if (closed || interval) return;
      first = setTimeout(check, 60_000).unref();
      interval = setInterval(check, 10 * 60_000).unref();
    },
    async close() {
      closed = true;
      clearTimeout(first);
      clearInterval(interval);
      await pending;
    },
  };
}
