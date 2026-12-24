import { MAX_ATTEMPTS, retryDecision } from "./retry-unstarted-jobs.mjs";

import assert from "node:assert/strict";
import test from "node:test";

const run = { id: 7, conclusion: "failure", run_attempt: 1 };
const passed = { name: "cli / package", conclusion: "success", steps: [{}] };
const skipped = { name: "desktop / release", conclusion: "skipped", steps: [] };
const unstarted = {
  name: "desktop / verify",
  conclusion: "cancelled",
  steps: [],
  annotations: [
    "The job was not acquired by Runner of type hosted even after multiple attempts",
  ],
};
const decide = (overrides = {}) =>
  retryDecision({
    run,
    jobs: [passed, unstarted, skipped],
    latestRunId: 7,
    ...overrides,
  }).retry;

test("re-runs when the only failures are jobs that never got a runner", () => {
  assert.equal(decide(), true);
});

test("leaves real failures and deliberate cancellations alone", () => {
  const failed = {
    name: "vscode / verify",
    conclusion: "failure",
    steps: [{}],
  };
  assert.equal(decide({ jobs: [unstarted, failed] }), false);
  assert.equal(decide({ jobs: [{ ...unstarted, annotations: [] }] }), false);
  assert.equal(decide({ jobs: [{ ...unstarted, steps: [{}] }] }), false);
  assert.equal(decide({ jobs: [passed, skipped] }), false);
});

test("stops at the attempt limit and never re-runs behind a newer run", () => {
  assert.equal(decide({ run: { ...run, run_attempt: MAX_ATTEMPTS } }), false);
  assert.equal(decide({ latestRunId: 8 }), false);
  assert.equal(decide({ run: { ...run, conclusion: "success" } }), false);
});
