import { expect, it, vi } from "vitest";
import { createSessionCapacityGuard } from "./sessionCapacity.js";

it("warns per project at 75%, blocks at 90% and resets after recovery", async () => {
  let bytes = 749;
  const notify = vi.fn(async () => {});
  const guard = createSessionCapacityGuard({
    hosts: [
      {
        id: "home",
        host: { sessionStateUsage: async () => ({ bytes, maxBytes: 1000 }) },
      },
      {
        id: "factory",
        host: { sessionStateUsage: async () => ({ bytes, maxBytes: 2000 }) },
      },
    ],
    notify,
    log: vi.fn(),
  });
  await guard.scan();
  expect(notify).not.toHaveBeenCalled();
  bytes = 750;
  await Promise.all([guard.scan(), guard.check("home")]);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "session_capacity",
      projectId: "home",
      title: expect.stringContaining("75%"),
    }),
  );
  bytes = 899;
  expect(await guard.check("home")).toBe(false);
  bytes = 900;
  expect(await guard.check("home")).toBe(true);
  expect(await guard.check("factory")).toBe(false);
  await guard.scan();
  expect(notify).toHaveBeenCalledTimes(2);
  bytes = 500;
  expect(await guard.check("home")).toBe(false);
  bytes = 960;
  expect(await guard.check("home")).toBe(true);
  expect(notify).toHaveBeenCalledTimes(3);
});

it("does not block a run solely because measurement failed", async () => {
  const log = vi.fn();
  const guard = createSessionCapacityGuard({
    hosts: [
      {
        id: "home",
        host: {
          sessionStateUsage: async () => {
            throw new Error("unavailable");
          },
        },
      },
    ],
    notify: vi.fn(),
    log,
  });
  expect(await guard.check("home")).toBe(false);
  expect(log).toHaveBeenCalledOnce();
});

it("keeps blocking when the Inbox write fails and retries the warning", async () => {
  const notify = vi
    .fn(async () => {})
    .mockRejectedValueOnce(new Error("unavailable"));
  const guard = createSessionCapacityGuard({
    hosts: [
      {
        id: "home",
        host: {
          sessionStateUsage: async () => ({ bytes: 100, maxBytes: 100 }),
        },
      },
    ],
    notify,
    log: vi.fn(),
  });
  expect(await guard.check("home")).toBe(true);
  expect(await guard.check("home")).toBe(true);
  expect(notify).toHaveBeenCalledTimes(2);
});
