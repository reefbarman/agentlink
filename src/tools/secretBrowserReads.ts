/** Remembers paused browsers across reloads, by MCP server name. */
export interface PausedBrowserStore {
  readonly get: () => readonly string[];
  readonly set: (servers: readonly string[]) => PromiseLike<void>;
}

export interface BrowserPause {
  /** Capturing ends by itself. Otherwise only the user can end the pause. */
  readonly isCapturing: boolean;
  /** Undefined after a reload. */
  readonly page: string | undefined;
}

/** Longest wait for browser calls that were already running. */
const DRAIN_TIMEOUT_MS = 30_000;

/**
 * Stops browser results from reaching an agent while a page could show a
 * secret that is not held, and so not masked, yet.
 */
export class BrowserReads {
  private readonly pauses = new Map<string, BrowserPause>();
  private readonly running = new Map<string, Set<Promise<unknown>>>();

  constructor(private readonly store: PausedBrowserStore | undefined) {
    for (const server of store?.get() ?? []) {
      this.pauses.set(server, { isCapturing: false, page: undefined });
    }
  }

  getPause(server: string): BrowserPause | undefined {
    return this.pauses.get(server);
  }

  /** Undefined, without running, when the browser was paused meanwhile. */
  async trackUnlessPaused<T>(
    server: string,
    run: () => Promise<T>,
  ): Promise<T | undefined> {
    return this.pauses.has(server) ? undefined : this.track(server, run);
  }

  /** Runs an agent's call, so that a pause can wait for it to end. */
  async track<T>(server: string, run: () => Promise<T>): Promise<T> {
    const call = run();
    const running = this.running.get(server) ?? new Set();
    this.running.set(server, running);
    running.add(call);
    try {
      return await call;
    } finally {
      running.delete(call);
    }
  }

  /**
   * Refuses new calls at once, then waits for running ones. The browser is
   * ready only when they ended in time and a reload would keep the pause.
   */
  async pause(
    server: string,
    page: string,
    timeoutMs = DRAIN_TIMEOUT_MS,
  ): Promise<"ready" | "busy" | "not_saved"> {
    this.pauses.set(server, { isCapturing: true, page });
    // Saved first, so a reload part way through leaves the browser paused.
    if (!(await this.save())) return "not_saved";
    let timer: NodeJS.Timeout | undefined;
    const ended = await Promise.race([
      Promise.allSettled(this.running.get(server) ?? []).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    return ended ? "ready" : "busy";
  }

  /** Ends a capture but leaves the browser paused until the user confirms. */
  keepPaused(server: string): void {
    const page = this.pauses.get(server)?.page;
    this.pauses.set(server, { isCapturing: false, page });
  }

  async resume(server: string): Promise<void> {
    this.pauses.delete(server);
    await this.save();
  }

  private async save(): Promise<boolean> {
    try {
      await this.store?.set([...this.pauses.keys()]);
      return true;
    } catch {
      return false;
    }
  }
}
