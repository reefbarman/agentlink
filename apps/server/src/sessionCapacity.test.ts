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

const LIMIT = 16 * 1024 * 1024;

it("warns at 75% per chat and never blocks because of chat size", async () => {
  let bytes = 0.75 * LIMIT - 1;
  const notify = vi.fn(async () => {});
  const guard = createSessionCapacityGuard({
    hosts: [
      {
        id: "home",
        host: {
          sessionStateUsage: async () => ({
            bytes,
            maxBytes: LIMIT,
            perSession: true,
          }),
        },
      },
    ],
    notify,
    log: vi.fn(),
  });
  expect(await guard.check("home")).toBe(false);
  expect(notify).not.toHaveBeenCalled();
  bytes += 1;
  await Promise.all([guard.scan(), guard.check("home")]);
  expect(notify).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({
      capacitySource: "chat",
      capacityLevel: "warning",
      title: expect.stringContaining("75%"),
    }),
  );
  bytes = LIMIT;
  expect(await guard.check("home")).toBe(false);
  expect(notify).toHaveBeenCalledOnce();
  bytes = 0;
  expect(await guard.check("home")).toBe(false);
  bytes = LIMIT;
  expect(await guard.check("home")).toBe(false);
  expect(notify).toHaveBeenCalledTimes(2);
});

it("warns below four session limits of disk space and skips below two", async () => {
  let availableBytes = 4 * LIMIT;
  const notify = vi.fn(async () => {});
  const guard = createSessionCapacityGuard({
    hosts: [
      {
        id: "home",
        host: {
          sessionStateUsage: async () => ({
            bytes: LIMIT,
            maxBytes: LIMIT,
            perSession: true,
            availableBytes,
          }),
        },
      },
    ],
    notify,
    log: vi.fn(),
  });
  expect(await guard.check("home")).toBe(false);
  expect(notify).toHaveBeenCalledOnce(); // Large chat only at exactly 4x.
  availableBytes -= 1;
  expect(await guard.check("home")).toBe(false);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      capacitySource: "disk",
      capacityLevel: "warning",
    }),
  );
  availableBytes = 2 * LIMIT;
  expect(await guard.check("home")).toBe(false);
  expect(notify).toHaveBeenCalledTimes(2);
  availableBytes -= 1;
  expect(await guard.check("home")).toBe(true);
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      capacitySource: "disk",
      capacityLevel: "blocked",
    }),
  );
  availableBytes = 2 * LIMIT;
  expect(await guard.check("home")).toBe(false);
  expect(notify).toHaveBeenLastCalledWith(
    expect.objectContaining({
      capacitySource: "disk",
      capacityLevel: "warning",
    }),
  );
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

it("keeps blocking on low disk when the Inbox write fails and retries the warning", async () => {
  const notify = vi
    .fn(async () => {})
    .mockRejectedValueOnce(new Error("unavailable"));
  const guard = createSessionCapacityGuard({
    hosts: [
      {
        id: "home",
        host: {
          sessionStateUsage: async () => ({
            bytes: 0,
            maxBytes: LIMIT,
            perSession: true,
            availableBytes: 0,
          }),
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
