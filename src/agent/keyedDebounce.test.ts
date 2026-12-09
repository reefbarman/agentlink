import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createKeyedDebouncer } from "./keyedDebounce.js";

describe("createKeyedDebouncer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs the latest callback once after a burst on the same key", () => {
    const debouncer = createKeyedDebouncer(300);
    const first = vi.fn();
    const last = vi.fn();
    debouncer.schedule("skills:a", first);
    vi.advanceTimersByTime(200);
    debouncer.schedule("skills:a", first);
    vi.advanceTimersByTime(200);
    debouncer.schedule("skills:a", last);
    vi.advanceTimersByTime(299);
    expect(last).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(first).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
  });

  it("keeps keys independent", () => {
    const debouncer = createKeyedDebouncer(300);
    const a = vi.fn();
    const b = vi.fn();
    debouncer.schedule("skills:a", a);
    debouncer.schedule("instructions:a", b);
    vi.advanceTimersByTime(300);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  it("cancels pending callbacks on dispose", () => {
    const debouncer = createKeyedDebouncer(300);
    const run = vi.fn();
    debouncer.schedule("skills:a", run);
    debouncer.dispose();
    vi.advanceTimersByTime(1_000);
    expect(run).not.toHaveBeenCalled();
  });
});
