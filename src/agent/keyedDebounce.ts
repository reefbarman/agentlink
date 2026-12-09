/**
 * Trailing-edge debounce keyed by string. Each key runs its latest callback
 * once, `delayMs` after the last `schedule` call for that key. Used to group
 * bursts of file-watcher events (an editor save can fire several) into one
 * system prompt rebuild.
 */
export interface KeyedDebouncer {
  schedule(key: string, run: () => void): void;
  /** Cancel every pending callback without running it. */
  dispose(): void;
}

export function createKeyedDebouncer(delayMs: number): KeyedDebouncer {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  return {
    schedule(key, run) {
      const pending = timers.get(key);
      if (pending !== undefined) clearTimeout(pending);
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          run();
        }, delayMs),
      );
    },
    dispose() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
