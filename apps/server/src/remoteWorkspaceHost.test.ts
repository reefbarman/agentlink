import { afterEach, describe, expect, it, vi } from "vitest";

import { createRemoteWorkspaceHost } from "./remoteWorkspaceHost.js";
import { RunnerUnreachableError } from "./runnerProtocol.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.useRealTimers();
});

const untilAborted = (signal: AbortSignal | undefined) =>
  new Promise<never>((_resolve, reject) => {
    if (signal?.aborted) reject(signal.reason as Error);
    signal?.addEventListener("abort", () => reject(signal.reason as Error));
  });

/**
 * A runner as the control plane meets it. `frozen`: connections stay open
 * and nothing answers. `gone`: nothing is listening. Starting it again makes
 * it well.
 */
function setup(options: { silenceMs?: number; probeMs?: number } = {}) {
  let condition: "well" | "frozen" | "gone" = "well";
  const events: string[] = [];
  const answer = async (signal: AbortSignal | undefined) => {
    if (condition === "gone") throw new RunnerUnreachableError(undefined);
    if (condition === "frozen") await untilAborted(signal);
  };
  const health = vi.fn(async (signal?: AbortSignal) => {
    await answer(signal);
    return { busy: false };
  });
  const start = vi.fn(async () => {
    events.push("start");
    condition = "well";
  });
  const stop = vi.fn(async (_failure?: string) => {
    // Takes a moment, as removing a container does.
    await new Promise((resolve) => setTimeout(resolve, 20));
    events.push("stop");
  });
  /** What `/turns/run` does, after the runner has accepted it. */
  let onTurn = async (_signal?: AbortSignal) => {};
  let breaksAfterResult = false;
  const turns: string[] = [];
  const host = createRemoteWorkspaceHost({
    client: {
      call: async <T>(
        _path: string,
        _body: Record<string, unknown>,
        signal?: AbortSignal,
      ) => {
        await answer(signal);
        return [] as T;
      },
      async *stream(path, _body, signal) {
        await answer(signal);
        if (path === "/events") await untilAborted(signal);
        turns.push(path);
        await onTurn(signal);
        yield { type: "result", result: { status: "completed" } };
        if (breaksAfterResult) throw new TypeError("terminated");
      },
      health,
    },
    start,
    stop,
    approvalMode: () => "ask",
    silenceMs: 300,
    probeMs: 50,
    ...options,
  });
  cleanup.push(() => host.close());
  return {
    host,
    start,
    stop,
    health,
    events,
    turns,
    breakAfterResult: () => {
      breaksAfterResult = true;
    },
    become: (next: typeof condition) => {
      condition = next;
    },
    duringTurn: (next: typeof onTurn) => {
      onTurn = next;
    },
  };
}

describe("a session runner that fails", () => {
  it("is given up on once it is silent and does not answer, and replaced at the next use", async () => {
    const test = setup();
    test.duringTurn(async (signal) => {
      test.become("frozen");
      await untilAborted(signal);
    });
    await expect(test.host.runTurn("s1", "go")).rejects.toMatchObject({
      code: "runner_unresponsive",
    });
    test.duringTurn(async () => {});
    await expect(test.host.runTurn("s1", "go")).resolves.toMatchObject({
      status: "completed",
    });
    expect(test.stop.mock.calls).toEqual([["runner_unresponsive"]]);
    // The new one starts only after the frozen one is gone.
    expect(test.events).toEqual(["start", "stop", "start"]);
  });

  it("keeps a runner that is silent but answers", async () => {
    const test = setup({ silenceMs: 200 });
    let finish!: () => void;
    test.duringTurn(() => new Promise((resolve) => (finish = resolve)));
    const turn = test.host.runTurn("s1", "go");
    await vi.waitFor(() =>
      expect(test.health.mock.calls.length).toBeGreaterThan(2),
    );
    finish();
    await expect(turn).resolves.toMatchObject({ status: "completed" });
    expect(test.start).toHaveBeenCalledTimes(1);
    expect(test.stop).not.toHaveBeenCalled();
  });

  it("is checked before it is used again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const test = setup({ silenceMs: 60_000 });
    await test.host.runTurn("s1", "go");
    expect(test.health).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 5_000);
    await test.host.runTurn("s1", "go");
    expect(test.health).toHaveBeenCalledTimes(1);

    // It went away meanwhile: a turn, which is not sent twice, still runs.
    test.become("gone");
    vi.setSystemTime(Date.now() + 5_000);
    await expect(test.host.runTurn("s1", "go")).resolves.toMatchObject({
      status: "completed",
    });
    expect(test.events).toEqual(["start", "stop", "start"]);
  });

  it("is replaced once when several calls fail together", async () => {
    const test = setup();
    await test.host.listBackgroundAgents("s1");
    test.become("gone");
    await Promise.all(
      ["s1", "s2", "s3"].map((id) => test.host.listBackgroundAgents(id)),
    );
    expect(test.events).toEqual(["start", "stop", "start"]);
  });

  it("keeps a turn's result when the connection breaks right after it", async () => {
    const test = setup();
    test.breakAfterResult();
    await expect(test.host.runTurn("s1", "go")).resolves.toMatchObject({
      status: "completed",
    });
    expect(test.stop).not.toHaveBeenCalled();
  });

  it("gets no turn that was stopped while it was starting", async () => {
    const test = setup();
    const stopped = new AbortController();
    test.start.mockImplementationOnce(async () => {
      stopped.abort("stopped");
    });
    await expect(
      test.host.runTurn("s1", "go", { signal: stopped.signal }),
    ).rejects.toBe("stopped");
    expect(test.turns).toEqual([]);
  });

  it("is stopped after it has started when it is closed meanwhile", async () => {
    const test = setup();
    let created!: () => void;
    test.start.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (created = resolve));
      test.events.push("start");
    });
    const turn = test.host.runTurn("s1", "go");
    const failed = expect(turn).rejects.toMatchObject({
      code: "runner_closed",
    });
    await vi.waitFor(() => expect(created).toBeDefined());
    const closed = test.host.close();
    created();
    await closed;
    await failed;
    expect(test.events).toEqual(["start", "stop"]);
  });

  it("reports one that cannot be started, and tries again at the next use", async () => {
    const test = setup();
    test.start.mockRejectedValueOnce(new Error("no such image"));
    await expect(test.host.runTurn("s1", "go")).rejects.toMatchObject({
      code: "runner_start_failed",
      message: "no such image",
    });
    await expect(test.host.runTurn("s1", "go")).resolves.toMatchObject({
      status: "completed",
    });
    expect(test.stop).toHaveBeenCalledWith("runner_start_failed");
  });
});
