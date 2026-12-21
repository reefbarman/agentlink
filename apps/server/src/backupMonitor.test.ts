import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BackupStatus } from "./backupAgent.js";
import { BACKUP_OVERDUE_MS } from "./backupClient.js";
import { createBackupMonitor } from "./backupMonitor.js";

let dataRoot: string;
beforeEach(async () => {
  dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), "backup-monitor-"));
  vi.useFakeTimers();
});
afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(dataRoot, { recursive: true, force: true });
});

function fixture() {
  const status = vi.fn<() => Promise<BackupStatus>>().mockResolvedValue({});
  const addToInbox = vi.fn(async () => {});
  const assistantChanged = vi.fn();
  const open = () =>
    createBackupMonitor({
      dataRoot,
      client: { status },
      projectId: "personal",
      addToInbox,
      assistantChanged,
      log: vi.fn(),
    });
  return { open, status, addToInbox, assistantChanged };
}

it("cancels both timers when closed before the first check and ignores late completions", async () => {
  const { open, status, addToInbox } = fixture();
  const monitor = await open();
  monitor.start();
  vi.advanceTimersByTime(59_999);
  await monitor.close();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(20 * 60_000);
  await monitor.check();
  expect(status).not.toHaveBeenCalled();
  expect(addToInbox).not.toHaveBeenCalled();
});

it("checks after one minute and every ten minutes without overlapping manual checks", async () => {
  const { open, status } = fixture();
  const monitor = await open();
  monitor.start();
  vi.advanceTimersByTime(60_000);
  expect(status).toHaveBeenCalledTimes(1);
  await monitor.check();
  expect(status).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(9 * 60_000);
  expect(status).toHaveBeenCalledTimes(2);
  await monitor.close();
});

it("reports each distinct failure once, including across restarts", async () => {
  const { open, status, addToInbox, assistantChanged } = fixture();
  status.mockResolvedValue({ lastFailure: { at: 42, error: "disk full" } });
  const monitor = await open();
  await monitor.check();
  await monitor.check();
  await monitor.close();
  const restarted = await open();
  await restarted.check();
  expect(addToInbox).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      projectId: "personal",
      kind: "backup_failed",
      body: expect.stringContaining("disk full"),
    }),
  );
  status.mockResolvedValue({ lastFailure: { at: 43, error: "disk full" } });
  await restarted.check();
  expect(addToInbox).toHaveBeenCalledTimes(2);
  expect(assistantChanged).toHaveBeenCalledTimes(2);
  await restarted.close();
});

it("does not let a disconnected sidecar's stale running flag hide an overdue backup", async () => {
  const { open, status, addToInbox } = fixture();
  const monitor = await open();
  vi.advanceTimersByTime(BACKUP_OVERDUE_MS);
  status
    .mockResolvedValueOnce({ runningSince: Date.now() })
    .mockRejectedValue(new Error("offline"));
  await monitor.check();
  expect(addToInbox).not.toHaveBeenCalled();
  await monitor.check();
  await monitor.check();
  expect(addToInbox).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "No backup for over a day" }),
  );
  await monitor.close();
});
