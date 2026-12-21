import type { WorkspaceHost } from "@agentlink/workspace-host";
import type { NewInboxEntry } from "./inboxStore.js";

const MIB = 1024 * 1024;

type CapacityLevel = NonNullable<NewInboxEntry["capacityLevel"]>;
type CapacityNotice = {
  level: CapacityLevel;
  title: string;
  body: string;
};

/** Check the same storage and limit the project actually writes. No session writes here. */
export function createSessionCapacityGuard(options: {
  hosts: readonly {
    id: string;
    host: Pick<WorkspaceHost, "sessionStateUsage">;
  }[];
  notify: (entry: NewInboxEntry) => Promise<void>;
  log: (message: string) => void;
}) {
  const announced = new Map<string, CapacityLevel>();
  const report = async (
    projectId: string,
    source: NewInboxEntry["capacitySource"],
    notice: CapacityNotice | undefined,
  ) => {
    const key = `${source ?? "legacy"}:${projectId}`;
    if (!notice) {
      announced.delete(key);
      return;
    }
    const { level, title, body } = notice;
    if (level === announced.get(key)) return;
    // A tick and two jobs may reach this point together. Reserve before awaiting.
    announced.set(key, level);
    try {
      await options.notify({
        kind: "session_capacity",
        capacityLevel: level,
        ...(source ? { capacitySource: source } : {}),
        projectId,
        title,
        body,
      });
    } catch {
      if (announced.get(key) === level) announced.delete(key);
      options.log(`Could not report session capacity for ${projectId}`);
    }
  };
  const check = async (projectId: string) => {
    const project = options.hosts.find(({ id }) => id === projectId);
    if (!project) return false; // Leave unknown projects to normal authorization.
    const usage = await project.host.sessionStateUsage().catch(() => {
      options.log(`Could not check session capacity for ${projectId}`);
      return undefined;
    });
    // A failed measurement is not evidence of pressure. The hard limit still applies.
    if (!usage) return false;
    const { bytes, maxBytes, perSession, availableBytes } = usage;
    const percent = Math.floor((100 * bytes) / maxBytes);
    const reviewLimit = ` Review session history and the sessionStateMaxMiB limit in server.json (currently ${maxBytes / MIB} MiB).`;
    if (perSession) {
      await report(
        projectId,
        "chat",
        percent < 75
          ? undefined
          : {
              level: "warning",
              title: `Largest chat in ${projectId} is at ${percent}% of its size limit`,
              body: `This chat may run out of room, but its size will not stop other chats or scheduled runs.${reviewLimit}`,
            },
      );
      if (availableBytes === undefined) return false;
      const skipBelow = 2 * maxBytes;
      const blocked = availableBytes < skipBelow;
      await report(
        projectId,
        "disk",
        availableBytes >= 4 * maxBytes
          ? undefined
          : {
              level: blocked ? "blocked" : "warning",
              title: `Low disk space for ${projectId} session storage`,
              body:
                `${Math.floor(availableBytes / MIB)} MiB available. ` +
                (blocked
                  ? `New scheduled runs are skipped until at least ${skipBelow / MIB} MiB is available.`
                  : `New scheduled runs will be skipped if less than ${skipBelow / MIB} MiB is available.`),
            },
      );
      return blocked;
    }

    // Legacy stores share one byte limit across the entire project.
    const blocked = percent >= 90;
    await report(
      projectId,
      undefined,
      percent < 75
        ? undefined
        : {
            level: blocked ? "blocked" : "warning",
            title: `Session storage for ${projectId} is ${percent}% full`,
            body:
              (blocked
                ? "New scheduled runs are skipped until usage falls below 90%."
                : "New scheduled runs will be skipped at 90%.") + reviewLimit,
          },
    );
    return blocked;
  };
  const scan = async () => {
    for (const { id } of options.hosts) {
      await check(id);
    }
  };
  return { check, scan };
}
