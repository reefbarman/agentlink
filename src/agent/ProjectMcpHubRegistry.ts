import { isDeepStrictEqual } from "node:util";
import type { SessionProjectScope } from "@agentlink/protocol/workspace-project";
import { McpClientHub, type McpConnectOptions } from "./McpClientHub.js";
import { loadMcpConfigs, type McpServerConfig } from "./mcpConfig.js";

export interface ManagedProjectMcpHub {
  connect(
    configs: McpServerConfig[],
    options?: McpConnectOptions,
  ): Promise<void>;
  disconnectAll(): Promise<void>;
  /** Stop `.mcp.json` servers whose approval was withdrawn. */
  disconnectWithdrawnServers?(): Promise<void>;
}

export interface ProjectMcpHubLease<
  THub extends ManagedProjectMcpHub = McpClientHub,
> {
  readonly projectId: string;
  readonly generation: number;
  readonly hub: THub;
  retain(): ProjectMcpHubLease<THub>;
  release(): void;
}

export interface ProjectMcpHubGeneration<
  THub extends ManagedProjectMcpHub = McpClientHub,
> {
  readonly projectId: string;
  readonly generation: number;
  readonly hub: THub;
}

export interface ProjectMcpHubRegistryOptions<
  THub extends ManagedProjectMcpHub = McpClientHub,
> {
  createHub?: (
    scope: Readonly<SessionProjectScope>,
    generation: number,
  ) => THub;
  loadConfigs?: (
    scope: Readonly<SessionProjectScope>,
  ) => Promise<McpServerConfig[]>;
  configureHub?: (
    hub: THub,
    scope: Readonly<SessionProjectScope>,
    generation: number,
  ) => void;
  onError?: (error: unknown, projectId: string) => void;
  /**
   * How long a reload waits for every server to connect before it activates
   * the replacement generation anyway. Slower servers keep connecting in the
   * activated hub and report their status as they finish.
   */
  activationTimeoutMs?: number;
}

/**
 * A reload used to stay invisible until its slowest server connected, so one
 * hanging remote server hid every server in the project and sent manual
 * reconnect/reauthenticate actions to the stale generation.
 */
const DEFAULT_ACTIVATION_TIMEOUT_MS = 5_000;

interface HubGeneration<THub extends ManagedProjectMcpHub> {
  readonly generation: number;
  readonly hub: THub;
  leases: number;
  retired: boolean;
  disconnectPromise?: Promise<void>;
}

interface ProjectEntry<THub extends ManagedProjectMcpHub> {
  readonly workspaceFolderUri: string;
  readonly rootPath: string;
  nextGeneration: number;
  current?: HubGeneration<THub>;
  reloadQueue: Promise<ProjectMcpHubGeneration<THub>>;
  retired: boolean;
  activeConfigs?: McpServerConfig[];
  pendingConnect?: Promise<void>;
}

export class ProjectMcpHubRegistry<
  THub extends ManagedProjectMcpHub = McpClientHub,
> {
  private readonly entries = new Map<string, ProjectEntry<THub>>();
  /** Includes hubs still connecting and retired ones held by a running turn. */
  private readonly liveHubs = new Set<THub>();
  private readonly createHub: NonNullable<
    ProjectMcpHubRegistryOptions<THub>["createHub"]
  >;
  private readonly loadConfigs: NonNullable<
    ProjectMcpHubRegistryOptions<THub>["loadConfigs"]
  >;

  constructor(
    private readonly options: ProjectMcpHubRegistryOptions<THub> = {},
  ) {
    this.createHub =
      options.createHub ??
      ((() => new McpClientHub()) as unknown as NonNullable<
        ProjectMcpHubRegistryOptions<THub>["createHub"]
      >);
    this.loadConfigs =
      options.loadConfigs ??
      (async (scope) => loadMcpConfigs(this.requireRoot(scope)));
  }

  ensure(scope: Readonly<SessionProjectScope>): ProjectMcpHubGeneration<THub> {
    const entry = this.getOrCreateEntry(scope);
    if (!entry.current) {
      const hub = this.createHub(scope, 0);
      this.liveHubs.add(hub);
      entry.current = {
        generation: 0,
        hub,
        leases: 0,
        retired: false,
      };
      this.options.configureHub?.(hub, scope, 0);
    }
    return {
      projectId: scope.projectId,
      generation: entry.current.generation,
      hub: entry.current.hub,
    };
  }

  async reload(
    scope: Readonly<SessionProjectScope>,
    options: McpConnectOptions = {},
  ): Promise<ProjectMcpHubGeneration<THub>> {
    const entry = this.getOrCreateEntry(scope);
    const run = entry.reloadQueue
      .catch(() => undefined)
      .then(() => this.replaceGeneration(scope, entry, options));
    entry.reloadQueue = run;
    return run;
  }

  getCurrent(
    scope: Readonly<SessionProjectScope>,
  ): ProjectMcpHubGeneration<THub> | undefined {
    const entry = this.entries.get(scope.projectId);
    if (!entry) return undefined;
    this.assertScopeMatchesEntry(scope, entry);
    const current = entry.current;
    if (!current) return undefined;
    return {
      projectId: scope.projectId,
      generation: current.generation,
      hub: current.hub,
    };
  }

  acquire(scope: Readonly<SessionProjectScope>): ProjectMcpHubLease<THub> {
    const entry = this.entries.get(scope.projectId);
    if (!entry) {
      throw new Error(
        `MCP is not initialized for project '${scope.displayName}'.`,
      );
    }
    this.assertScopeMatchesEntry(scope, entry);
    const current = entry.current;
    if (!current) {
      throw new Error(
        `MCP is not initialized for project '${scope.displayName}'.`,
      );
    }
    return this.createLease(scope.projectId, current);
  }

  async retireProject(projectId: string): Promise<void> {
    const entry = this.entries.get(projectId);
    if (!entry) return;
    this.entries.delete(projectId);
    entry.retired = true;
    await entry.reloadQueue.catch(() => undefined);
    if (entry.current) {
      entry.current.retired = true;
      await this.disconnectWhenDrained(projectId, entry.current);
    }
  }

  /**
   * Apply withdrawn approvals now. A reload alone would leave servers running
   * in retired generations until the turns using them finish.
   */
  async disconnectWithdrawnServers(): Promise<void> {
    await Promise.all(
      [...this.liveHubs].map((hub) => hub.disconnectWithdrawnServers?.()),
    );
  }

  async dispose(): Promise<void> {
    await Promise.all(
      Array.from(this.entries.keys()).map((projectId) =>
        this.retireProject(projectId),
      ),
    );
  }

  private async replaceGeneration(
    scope: Readonly<SessionProjectScope>,
    entry: ProjectEntry<THub>,
    options: McpConnectOptions,
  ): Promise<ProjectMcpHubGeneration<THub>> {
    this.assertScopeMatchesEntry(scope, entry);
    // A Manager save and its file notification can arrive in either order.
    // Compare inside the queue to reuse the generation that applied the save,
    // even if that generation is still connecting. Manual refresh stays forced.
    const syncConfigs =
      options.trigger === "config-watcher" ||
      options.trigger === "config-mutation" ||
      options.trigger === "startup"
        ? await this.loadConfigs(scope)
        : undefined;
    if (
      syncConfigs &&
      entry.current &&
      !entry.retired &&
      isDeepStrictEqual(entry.activeConfigs, syncConfigs)
    ) {
      return {
        projectId: scope.projectId,
        generation: entry.current.generation,
        hub: entry.current.hub,
      };
    }
    // Never mutate a generation retained by a turn, or race an earlier
    // connect that is still running after the activation timeout.
    const reusable =
      (options.trigger === "config-watcher" ||
        options.trigger === "config-mutation") &&
      !entry.retired &&
      !entry.pendingConnect &&
      entry.current?.leases === 0 &&
      syncConfigs?.some(
        (config) =>
          !config.disabled &&
          entry.activeConfigs?.some(
            (previous) =>
              previous.name === config.name &&
              isDeepStrictEqual(previous, config),
          ),
      )
        ? entry.current
        : undefined;
    const generation = reusable?.generation ?? entry.nextGeneration++;
    const hub = reusable?.hub ?? this.createHub(scope, generation);
    this.liveHubs.add(hub);
    if (!reusable) this.options.configureHub?.(hub, scope, generation);

    try {
      const configs = syncConfigs ?? (await this.loadConfigs(scope));
      const snapshot = structuredClone(configs);
      const interactiveServerNames = options.interactiveServerNames;
      const connecting = hub.connect(configs, {
        ...options,
        interactiveForNewServers: false,
        ...(reusable ? { reconcileChangedServers: true } : {}),
        ...(interactiveServerNames ? { interactiveServerNames } : {}),
      });
      const settled = await this.waitForActivation(connecting);
      if (!settled) {
        // Still connecting after the activation window: activate now and
        // report a late failure instead of discarding the active generation.
        entry.pendingConnect = connecting;
        void connecting.then(
          () => {
            if (entry.pendingConnect === connecting)
              entry.pendingConnect = undefined;
          },
          (error) => {
            if (entry.pendingConnect === connecting) {
              entry.pendingConnect = undefined;
              entry.activeConfigs = undefined;
            }
            this.options.onError?.(error, scope.projectId);
          },
        );
      } else {
        entry.pendingConnect = undefined;
      }
      if (entry.retired) {
        throw new Error(
          `MCP project '${scope.displayName}' was retired during reload.`,
        );
      }
      entry.activeConfigs = snapshot;
      if (reusable) return { projectId: scope.projectId, generation, hub };
    } catch (error) {
      if (reusable) {
        // Reconciliation may have partially applied. Force the next sync to
        // rebuild rather than treating either snapshot as authoritative.
        entry.activeConfigs = undefined;
        throw error;
      }
      try {
        await hub.disconnectAll();
      } catch (disconnectError) {
        this.options.onError?.(disconnectError, scope.projectId);
      }
      this.liveHubs.delete(hub);
      throw error;
    }

    const next: HubGeneration<THub> = {
      generation,
      hub,
      leases: 0,
      retired: false,
    };
    const previous = entry.current;
    entry.current = next;
    if (previous) {
      previous.retired = true;
      void this.disconnectWhenDrained(scope.projectId, previous);
    }
    return { projectId: scope.projectId, generation, hub };
  }

  /** Resolves true when `connecting` settles first, false on timeout; rethrows early failures. */
  private async waitForActivation(connecting: Promise<void>): Promise<boolean> {
    const timeoutMs =
      this.options.activationTimeoutMs ?? DEFAULT_ACTIVATION_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      return await Promise.race([
        connecting.then(() => true as const),
        timedOut,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private createLease(
    projectId: string,
    generation: HubGeneration<THub>,
  ): ProjectMcpHubLease<THub> {
    generation.leases += 1;
    let released = false;
    return {
      projectId,
      generation: generation.generation,
      hub: generation.hub,
      retain: () => {
        if (released) {
          throw new Error("Cannot retain a released MCP hub lease.");
        }
        return this.createLease(projectId, generation);
      },
      release: () => {
        if (released) return;
        released = true;
        generation.leases -= 1;
        if (generation.retired && generation.leases === 0) {
          void this.disconnectWhenDrained(projectId, generation);
        }
      },
    };
  }

  private disconnectWhenDrained(
    projectId: string,
    generation: HubGeneration<THub>,
  ): Promise<void> {
    if (generation.leases > 0) return Promise.resolve();
    generation.disconnectPromise ??= generation.hub
      .disconnectAll()
      .catch((error) => {
        this.options.onError?.(error, projectId);
      })
      .finally(() => this.liveHubs.delete(generation.hub));
    return generation.disconnectPromise;
  }

  private getOrCreateEntry(
    scope: Readonly<SessionProjectScope>,
  ): ProjectEntry<THub> {
    const rootPath = this.requireRoot(scope);
    const existing = this.entries.get(scope.projectId);
    if (existing) {
      this.assertScopeMatchesEntry(scope, existing);
      return existing;
    }
    const entry: ProjectEntry<THub> = {
      workspaceFolderUri: scope.workspaceFolderUri,
      rootPath,
      nextGeneration: 1,
      reloadQueue: Promise.resolve(undefined as never),
      retired: false,
    };
    this.entries.set(scope.projectId, entry);
    return entry;
  }

  private assertScopeMatchesEntry(
    scope: Readonly<SessionProjectScope>,
    entry: ProjectEntry<THub>,
  ): void {
    if (
      scope.workspaceFolderUri !== entry.workspaceFolderUri ||
      this.requireRoot(scope) !== entry.rootPath
    ) {
      throw new Error(
        `Project '${scope.projectId}' cannot be rebound to a different MCP root.`,
      );
    }
  }

  private requireRoot(scope: Readonly<SessionProjectScope>): string {
    if (!scope.rootPath) {
      throw new Error(
        `Project '${scope.displayName}' is unavailable for MCP connections.`,
      );
    }
    return scope.rootPath;
  }
}
