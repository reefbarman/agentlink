import { afterEach, describe, expect, it, vi } from "vitest";
import { createSessionRecovery } from "./sessionRecovery.js";

const held = { code: "turn_lease_held" };

function setup() {
  vi.useFakeTimers();
  const recovery = createSessionRecovery(vi.fn());
  const host = {
    listSessions: async () => [{ sessionId: "child" }, { sessionId: "chat" }],
    isBackgroundSession: (id: string) => id === "child",
    readSession: vi.fn(async () => ({
      record: { runState: { phase: "running" } },
    })),
    recoverInterrupted: vi.fn<() => Promise<void>>().mockRejectedValue(held),
  };
  return { recovery, host };
}

describe("Assistant session recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips background sessions and cancels delayed lease retries on stop", async () => {
    const { recovery, host } = setup();
    await recovery.recoverProject("home", host);
    expect(host.readSession).toHaveBeenCalledExactlyOnceWith("chat");
    expect(vi.getTimerCount()).toBe(1);

    recovery.stop();
    await recovery.settled();
    expect(vi.getTimerCount()).toBe(0);
    expect(host.recoverInterrupted).toHaveBeenCalledExactlyOnceWith("chat");
  });

  it("drains an in-flight retry without scheduling another after stop", async () => {
    const { recovery, host } = setup();
    await recovery.recoverProject("home", host);
    let reject!: (error: unknown) => void;
    const retry = new Promise<void>((_, fail) => {
      reject = fail;
    });
    host.recoverInterrupted.mockReturnValueOnce(retry);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(host.recoverInterrupted).toHaveBeenCalledTimes(2);

    recovery.stop();
    const drained = vi.fn();
    const shutdown = recovery.settled().then(drained);
    await vi.advanceTimersByTimeAsync(0);
    expect(drained).not.toHaveBeenCalled();

    reject(held);
    await shutdown;
    expect(vi.getTimerCount()).toBe(0);
  });
});
