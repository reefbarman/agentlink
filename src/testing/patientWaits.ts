// Vitest setup file: gives waits a default that holds on a loaded machine.
//
// `vi.waitFor` and Testing Library's `waitFor`/`findBy*` give up after one
// second by default. That is plenty on an idle machine, but CI runners share a
// few slow cores between many test files, so work that normally takes 50 ms
// sometimes takes longer than a second and the test fails for no real reason.
//
// A wait ends as soon as its condition holds, so passing tests take no longer.
// Only a genuinely failing wait takes the full time. An explicit `timeout`
// still wins. Keep this below `testTimeout` in the vitest configs, so a failed
// wait reports its own assertion instead of "Test timed out".

import { beforeAll, vi } from "vitest";

const PATIENT_WAIT_MS = 10_000;

const waitFor = vi.waitFor;
vi.waitFor = (callback, options) =>
  waitFor(
    callback,
    typeof options === "number"
      ? options
      : { ...options, timeout: options?.timeout ?? PATIENT_WAIT_MS },
  );

// Only files that run in a DOM use Testing Library; do not load it for others.
if (typeof document !== "undefined") {
  beforeAll(async () => {
    const { configure } = await import("@testing-library/preact");
    configure({ asyncUtilTimeout: PATIENT_WAIT_MS });
  });
}
