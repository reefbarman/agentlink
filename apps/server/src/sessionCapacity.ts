import type { WorkspaceHost } from "@agentlink/workspace-host";
import type { NewInboxEntry } from "./inboxStore.js";

/** Check the same snapshot and limit the project actually writes. No session writes here. */
export function createSessionCapacityGuard(options: {
  hosts: readonly {
    id: string;
    host: Pick<WorkspaceHost, "sessionStateUsage">;
  }[];
  notify: (entry: NewInboxEntry) => Promise<void>;
  log: (message: string) => void;
}) {
  const announced = new Map<string, "warning" | "blocked">();
  const check = async (projectId: string) => {
    const project = options.hosts.find(({ id }) => id === projectId);
    if (!project) return false; // Leave unknown projects to normal authorization.
    const usage = await project.host.sessionStateUsage().catch(() => {
      options.log(`Could not check session capacity for ${projectId}`);
      return undefined;
    });
    // A failed measurement is not evidence of pressure. The hard limit still applies.
    if (!usage) return false;
    const { bytes, maxBytes } = usage;
    const percent = Math.floor((100 * bytes) / maxBytes);
    if (percent < 75) {
      announced.delete(projectId);
      return false;
    }
    const level = percent >= 90 ? "blocked" : "warning";
    if (level !== announced.get(projectId)) {
      // A tick and two jobs may reach this point together. Reserve before awaiting.
      announced.set(projectId, level);
      try {
        await options.notify({
          kind: "session_capacity",
          capacityLevel: level,
          projectId,
          title: `Session storage for ${projectId} is ${percent}% full`,
          body:
            (level === "blocked"
              ? "New scheduled runs are skipped until usage falls below 90%."
              : "New scheduled runs will be skipped at 90%.") +
            ` Review session history and the sessionStateMaxMiB limit in server.json (currently ${maxBytes / 1048576} MiB).`,
        });
      } catch {
        if (announced.get(projectId) === level) announced.delete(projectId);
        options.log(`Could not report session capacity for ${projectId}`);
      }
    }
    return level === "blocked";
  };
  const scan = async () => {
    for (const { id } of options.hosts) {
      await check(id);
    }
  };
  return { check, scan };
}
