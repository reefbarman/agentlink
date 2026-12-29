import { describe, expect, it, vi } from "vitest";

import type { SessionProjectScope } from "@agentlink/protocol/workspace-project";
import type { McpConnectOptions } from "./McpClientHub.js";
import type { McpServerConfig } from "./mcpConfig.js";
import {
  ProjectMcpHubRegistry,
  type ManagedProjectMcpHub,
} from "./ProjectMcpHubRegistry.js";

class FakeHub implements ManagedProjectMcpHub {
  readonly connect = vi.fn(
    async (_configs: McpServerConfig[], _options?: McpConnectOptions) =>
      undefined,
  );
  readonly disconnectAll = vi.fn(async () => undefined);
  readonly disconnectWithdrawnServers = vi.fn(async () => undefined);

  constructor(
    readonly projectId: string,
    readonly generation: number,
  ) {}
}

function scope(projectId: string, rootPath: string): SessionProjectScope {
  return {
    schemaVersion: 1,
    kind: "project",
    projectId,
    workspaceFolderUri: `file://${rootPath}`,
    displayName: projectId,
    rootPath,
  };
}

describe("ProjectMcpHubRegistry", () => {
  it("isolates conflicting server names by project", async () => {
    const projectA = scope("project-a", "/workspace/a");
    const projectB = scope("project-b", "/workspace/b");
    const configs = new Map<string, McpServerConfig[]>([
      [projectA.projectId, [{ name: "shared", command: "server-a" }]],
      [projectB.projectId, [{ name: "shared", command: "server-b" }]],
    ]);
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (project, generation) =>
        new FakeHub(project.projectId, generation),
      loadConfigs: async (project) => configs.get(project.projectId) ?? [],
    });

    const a = await registry.reload(projectA);
    const b = await registry.reload(projectB);

    expect(a.hub).not.toBe(b.hub);
    expect(a.hub.connect).toHaveBeenCalledWith(
      [{ name: "shared", command: "server-a" }],
      { interactiveForNewServers: false },
    );
    expect(b.hub.connect).toHaveBeenCalledWith(
      [{ name: "shared", command: "server-b" }],
      { interactiveForNewServers: false },
    );
  });

  it("keeps config-watcher additions noninteractive on the existing hub", async () => {
    const project = scope("project-a", "/workspace/a");
    let configs: McpServerConfig[] = [
      { name: "linear", url: "https://mcp.linear.app/mcp", type: "http" },
    ];
    const hubs: FakeHub[] = [];
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => configs,
    });

    await registry.reload(project, {
      interactiveForNewServers: true,
      trigger: "config-watcher",
    });
    const firstOptions = hubs[0].connect.mock.calls[0]?.[1];
    expect(firstOptions?.interactiveServerNames).toBeUndefined();

    await registry.reload(project, {
      interactiveForNewServers: true,
      trigger: "config-watcher",
    });
    expect(hubs).toHaveLength(1);
    expect(hubs[0].disconnectAll).not.toHaveBeenCalled();

    configs = [
      ...configs,
      { name: "notion", url: "https://mcp.notion.com/mcp", type: "http" },
    ];
    await registry.reload(project, {
      interactiveForNewServers: true,
      trigger: "config-watcher",
    });
    expect(hubs).toHaveLength(1);
    const addition = hubs[0].connect.mock.calls[1]?.[1];
    expect(addition?.interactiveServerNames).toBeUndefined();
    expect(addition?.interactiveForNewServers).toBe(false);
    expect(addition?.reconcileChangedServers).toBe(true);
  });

  it("coalesces equivalent automatic reloads but honours changed settings and manual reconnects", async () => {
    const project = scope("project-a", "/workspace/a");
    const config = { name: "local", command: "server", args: ["one"] };
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (p, generation) => new FakeHub(p.projectId, generation),
      loadConfigs: async () => [config],
    });
    const [first, startup, watcher] = await Promise.all([
      registry.reload(project, { trigger: "startup" }),
      registry.reload(project, { trigger: "startup" }),
      registry.reload(project, { trigger: "config-watcher" }),
    ]);
    expect(startup.hub).toBe(first.hub);
    expect(watcher.hub).toBe(first.hub);
    expect(first.hub.connect).toHaveBeenCalledOnce();
    config.args[0] = "two";
    const changed = await registry.reload(project, {
      trigger: "config-watcher",
    });
    expect(changed.hub).not.toBe(first.hub);
    const manual = await registry.reload(project, {
      trigger: "manual-reconnect",
    });
    expect(manual.hub).not.toBe(changed.hub);
  });

  it.each(["config-watcher", "config-mutation"] as const)(
    "keeps one replacement for a settings save when %s runs first",
    async (firstTrigger) => {
      vi.useFakeTimers();
      const project = scope("project-a", "/workspace/a");
      let finishConnect!: () => void;
      const connecting = new Promise<undefined>((resolve) => {
        finishConnect = () => resolve(undefined);
      });
      const hubs: FakeHub[] = [];
      let configs: McpServerConfig[] = [{ name: "local", command: "old" }];
      const registry = new ProjectMcpHubRegistry<FakeHub>({
        createHub: (p, generation) => {
          const hub = new FakeHub(p.projectId, generation);
          if (generation === 2) {
            hub.connect.mockReturnValueOnce(connecting);
          }
          hubs.push(hub);
          return hub;
        },
        loadConfigs: async () => configs,
        activationTimeoutMs: 5_000,
      });

      try {
        await registry.reload(project, { trigger: "startup" });
        configs = [{ name: "local", command: "new" }];
        const watcher = { trigger: "config-watcher" } as const;
        const mutation = {
          trigger: "config-mutation",
          userInitiated: true,
        } as const;
        const [first, second] =
          firstTrigger === "config-watcher"
            ? [watcher, mutation]
            : [mutation, watcher];
        const firstReload = registry.reload(project, first);
        const secondReload = registry.reload(project, second);

        // The first replacement becomes active while the server is still
        // connecting, before the second trigger is processed.
        await vi.advanceTimersByTimeAsync(5_000);
        const [replacement, repeated] = await Promise.all([
          firstReload,
          secondReload,
        ]);

        expect(repeated.hub).toBe(replacement.hub);
        expect(hubs).toHaveLength(2);
        expect(replacement.hub.connect).toHaveBeenCalledExactlyOnceWith(
          configs,
          { ...first, interactiveForNewServers: false },
        );
        expect(replacement.hub.disconnectAll).not.toHaveBeenCalled();
      } finally {
        finishConnect();
        vi.useRealTimers();
      }
    },
  );

  it("remembers configured servers after a failed first connect", async () => {
    const project = scope("project-a", "/workspace/a");
    const configs: McpServerConfig[] = [
      { name: "linear", url: "https://mcp.linear.app/mcp", type: "http" },
    ];
    const hubs: FakeHub[] = [];
    let failFirstConnect = true;
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        if (failFirstConnect) {
          failFirstConnect = false;
          hub.connect.mockRejectedValueOnce(new Error("auth failed"));
        }
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => configs,
    });

    await expect(
      registry.reload(project, {
        interactiveForNewServers: true,
        trigger: "config-watcher",
      }),
    ).rejects.toThrow("auth failed");

    await registry.reload(project, {
      interactiveForNewServers: true,
      trigger: "config-watcher",
    });
    expect(
      hubs[1].connect.mock.calls[0]?.[1]?.interactiveServerNames,
    ).toBeUndefined();
  });

  it("stops withdrawn servers in retired hubs a running turn still holds", async () => {
    const project = scope("project-a", "/workspace/a");
    const hubs: FakeHub[] = [];
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (p, generation) => {
        const hub = new FakeHub(p.projectId, generation);
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => [],
    });
    registry.ensure(project);
    const lease = registry.acquire(project);
    await registry.reload(project);
    expect(hubs).toHaveLength(2);

    await registry.disconnectWithdrawnServers();
    expect(hubs[0].disconnectWithdrawnServers).toHaveBeenCalledOnce();
    expect(hubs[1].disconnectWithdrawnServers).toHaveBeenCalledOnce();

    lease.release();
    await vi.waitFor(async () => {
      hubs[0].disconnectWithdrawnServers.mockClear();
      await registry.disconnectWithdrawnServers();
      expect(hubs[0].disconnectWithdrawnServers).not.toHaveBeenCalled();
    });
    expect(hubs[0].disconnectAll).toHaveBeenCalledOnce();
  });

  it("configures replacement hubs before loading and connecting", async () => {
    const project = scope("project-a", "/workspace/a");
    const order: string[] = [];
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        hub.connect.mockImplementation(async () => {
          order.push("connect");
        });
        return hub;
      },
      configureHub: () => order.push("configure"),
      loadConfigs: async () => {
        order.push("load");
        return [];
      },
    });

    await registry.reload(project);

    expect(order).toEqual(["configure", "load", "connect"]);
  });

  it("provides a project-isolated empty generation before async loading completes", async () => {
    const project = scope("project-a", "/workspace/a");
    const hubs: FakeHub[] = [];
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => [],
    });

    const initial = registry.ensure(project);
    const lease = registry.acquire(project);

    expect(initial.generation).toBe(0);
    expect(lease.hub).toBe(initial.hub);
    expect(initial.hub.connect).not.toHaveBeenCalled();

    await registry.reload(project);
    expect(initial.hub.disconnectAll).not.toHaveBeenCalled();

    lease.release();
    await vi.waitFor(() => {
      expect(initial.hub.disconnectAll).toHaveBeenCalledOnce();
    });
  });

  it("keeps a retired generation connected until every retained lease drains", async () => {
    const project = scope("project-a", "/workspace/a");
    const hubs: FakeHub[] = [];
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => [],
    });

    await registry.reload(project);
    const requestLease = registry.acquire(project);
    const childLease = requestLease.retain();
    const replacement = await registry.reload(project);

    expect(replacement.generation).toBe(2);
    expect(requestLease.generation).toBe(1);
    expect(hubs[0].disconnectAll).not.toHaveBeenCalled();

    requestLease.release();
    expect(hubs[0].disconnectAll).not.toHaveBeenCalled();

    childLease.release();
    await vi.waitFor(() => {
      expect(hubs[0].disconnectAll).toHaveBeenCalledOnce();
    });

    childLease.release();
    expect(hubs[0].disconnectAll).toHaveBeenCalledOnce();
  });

  it("does not replace the current generation when a reload fails", async () => {
    const project = scope("project-a", "/workspace/a");
    const hubs: FakeHub[] = [];
    let fail = false;
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        if (fail)
          hub.connect.mockRejectedValueOnce(new Error("connect failed"));
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => [],
    });

    const first = await registry.reload(project);
    fail = true;
    await expect(registry.reload(project)).rejects.toThrow("connect failed");

    expect(registry.getCurrent(project)).toEqual(first);
    expect(hubs[0].disconnectAll).not.toHaveBeenCalled();
    expect(hubs[1].disconnectAll).toHaveBeenCalledOnce();
  });

  it("activates a replacement while a slow server is still connecting", async () => {
    const project = scope("project-a", "/workspace/a");
    let finishConnect: ((error?: Error) => void) | undefined;
    const hubs: FakeHub[] = [];
    const onError = vi.fn();
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        if (generation === 2) {
          hub.connect.mockImplementation(
            () =>
              new Promise<undefined>((resolve, reject) => {
                finishConnect = (error) =>
                  error ? reject(error) : resolve(undefined);
              }),
          );
        }
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => [],
      activationTimeoutMs: 10,
      onError,
    });

    await registry.reload(project);
    const replacement = await registry.reload(project);

    expect(replacement.generation).toBe(2);
    expect(registry.getCurrent(project)?.hub).toBe(hubs[1]);
    await vi.waitFor(() => {
      expect(hubs[0].disconnectAll).toHaveBeenCalledOnce();
    });

    finishConnect?.(new Error("slow server failed"));
    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({ message: "slow server failed" }),
        project.projectId,
      );
    });
    expect(registry.getCurrent(project)?.hub).toBe(hubs[1]);
    expect(hubs[1].disconnectAll).not.toHaveBeenCalled();
  });

  it("disconnects an in-flight replacement when its project is retired", async () => {
    const project = scope("project-a", "/workspace/a");
    let resolveConfigs: ((configs: McpServerConfig[]) => void) | undefined;
    const configs = new Promise<McpServerConfig[]>((resolve) => {
      resolveConfigs = resolve;
    });
    const hubs: FakeHub[] = [];
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) => {
        const hub = new FakeHub(projectScope.projectId, generation);
        hubs.push(hub);
        return hub;
      },
      loadConfigs: async () => configs,
    });

    const reload = registry.reload(project);
    const retirement = registry.retireProject(project.projectId);
    resolveConfigs?.([]);

    await expect(reload).rejects.toThrow("was retired during reload");
    await retirement;
    expect(hubs[0].disconnectAll).toHaveBeenCalledOnce();
    expect(registry.getCurrent(project)).toBeUndefined();
  });

  it("retires one project without affecting another", async () => {
    const projectA = scope("project-a", "/workspace/a");
    const projectB = scope("project-b", "/workspace/b");
    const hubs = new Map<string, FakeHub>();
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (project, generation) => {
        const hub = new FakeHub(project.projectId, generation);
        hubs.set(project.projectId, hub);
        return hub;
      },
      loadConfigs: async () => [],
    });

    await registry.reload(projectA);
    await registry.reload(projectB);
    await registry.retireProject(projectA.projectId);

    expect(hubs.get(projectA.projectId)?.disconnectAll).toHaveBeenCalledOnce();
    expect(hubs.get(projectB.projectId)?.disconnectAll).not.toHaveBeenCalled();
    expect(registry.getCurrent(projectB)?.hub).toBe(
      hubs.get(projectB.projectId),
    );
  });

  it("rejects rebinding a stable project ID to another root", async () => {
    const project = scope("project-a", "/workspace/a");
    const registry = new ProjectMcpHubRegistry<FakeHub>({
      createHub: (projectScope, generation) =>
        new FakeHub(projectScope.projectId, generation),
      loadConfigs: async () => [],
    });

    await registry.reload(project);

    expect(() =>
      registry.acquire({
        ...project,
        workspaceFolderUri: "file:///workspace/other",
        rootPath: "/workspace/other",
      }),
    ).toThrow("cannot be rebound");
  });
});
