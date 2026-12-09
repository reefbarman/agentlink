import {
  buildSteps,
  nvmrcMajor,
  parsePrePushInput,
  selectReusablePass,
  selectTriggeredChecks,
  summarizeFailure,
} from "./preflight.mjs";

import assert from "node:assert/strict";
import test from "node:test";

test("selects the CLI bundle check for CLI, package, and lockfile changes", () => {
  for (const file of [
    "apps/cli/src/index.ts",
    "apps/desktop/package.json",
    "scripts/verify-cli-bundle.mjs",
  ]) {
    assert.deepEqual(selectTriggeredChecks([file]), ["cli-bundle"], file);
  }
  assert.deepEqual(
    selectTriggeredChecks(["packages/node-host/src/keychainSecretStorage.ts"]),
    ["core-sdk-consumer", "cli-bundle"],
  );
  assert.deepEqual(selectTriggeredChecks(["package-lock.json"]), [
    "core-sdk-consumer",
    "cli-bundle",
    "storage-tests",
  ]);
  assert.deepEqual(
    selectTriggeredChecks(["src/agent/AgentSession.ts", "README.md"]),
    [],
  );
  assert.deepEqual(selectTriggeredChecks([".github/workflows/ci.yml"]), [
    "actionlint",
  ]);
});

test("runs the packed SDK consumer check only when its inputs change", () => {
  for (const file of [
    "fixtures/core-sdk-consumer/package.json",
    "scripts/run-core-sdk-consumer-gate.mjs",
  ]) {
    assert.deepEqual(selectTriggeredChecks([file]), ["core-sdk-consumer"]);
  }
  const stepIds = (triggered) =>
    buildSteps({
      worktree: "/fixture",
      triggered,
      linux: false,
      nodeMajor: 22,
      hasActionlint: false,
    }).map((step) => step.id);
  assert.deepEqual(stepIds([]), ["npm-ci", "lint", "build", "test"]);
  assert.deepEqual(stepIds(["core-sdk-consumer"]), [
    "npm-ci",
    "lint",
    "build",
    "test",
    "core-sdk-consumer",
  ]);
});

test("includes the storage tests in npm test only when related code changed", () => {
  for (const file of [
    "src/storage/retrieval/LanceDbRetrievalRepository.ts",
    "src/indexer/worker.ts",
    "src/core/retrieval/InMemoryRetrievalRepository.ts",
    "src/core/memory/memoryTypes.ts",
    "src/test/retrievalRepositoryContract.ts",
    "src/test/memoryServiceContract.ts",
    "src/testing/isolatedHome.ts",
    "vitest.config.mts",
    "scripts/run-tests.mjs",
  ]) {
    assert.deepEqual(selectTriggeredChecks([file]), ["storage-tests"], file);
  }
  const testStep = (triggered, linux = false) =>
    buildSteps({
      worktree: "/fixture",
      triggered,
      linux,
      nodeMajor: 22,
      hasActionlint: false,
    }).find((step) => step.id === (linux ? "linux" : "test"));
  // Always explicit: preflight sets CI, which would otherwise include them.
  assert.deepEqual(testStep([]).env, { AGENTLINK_STORAGE_TESTS: "0" });
  assert.deepEqual(testStep(["storage-tests"]).env, {
    AGENTLINK_STORAGE_TESTS: "1",
  });
  assert.match(testStep([], true).command, /-e AGENTLINK_STORAGE_TESTS=0 /u);
  assert.match(
    testStep(["storage-tests"], true).command,
    /-e AGENTLINK_STORAGE_TESTS=1 /u,
  );
});

test("summarizes failing tests, type errors, and npm errors without ANSI codes", () => {
  const log = [
    " ✓ src/ok.test.ts (3 tests)",
    "\x1b[41m FAIL \x1b[49m src/broken.test.ts > suite > case",
    "AssertionError: expected 1 to be 2",
    "src/a.ts(1,2): error TS2322: Type 'string' is not assignable",
    "npm error code ERESOLVE",
    "npm error code ERESOLVE",
  ].join("\n");
  assert.deepEqual(summarizeFailure(log), [
    " FAIL  src/broken.test.ts > suite > case",
    "AssertionError: expected 1 to be 2",
    "src/a.ts(1,2): error TS2322: Type 'string' is not assignable",
    "npm error code ERESOLVE",
  ]);
});

test("falls back to the log tail when nothing recognisable failed", () => {
  const log = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
  const summary = summarizeFailure(log, { tailLines: 3 });
  assert.deepEqual(summary, ["line 47", "line 48", "line 49"]);
});

test("parses branch updates from pre-push input and skips deletions and tags", () => {
  const sha = "a".repeat(40);
  const zero = "0".repeat(40);
  const input = [
    `refs/heads/main ${sha} refs/heads/main ${zero}`,
    `(delete) ${zero} refs/heads/old ${sha}`,
    `refs/tags/v1 ${sha} refs/tags/v1 ${zero}`,
    "",
  ].join("\n");
  assert.deepEqual(parsePrePushInput(input), [
    {
      localRef: "refs/heads/main",
      localSha: sha,
      remoteRef: "refs/heads/main",
    },
  ]);
});

test("runs Linux verification as the unprivileged container user", () => {
  const steps = buildSteps({
    worktree: "/fixture",
    triggered: [],
    linux: true,
    nodeMajor: 22,
    hasActionlint: false,
  });
  const linux = steps.find((step) => step.id === "linux");
  assert.match(linux.command, /docker run --init --rm/u);
  assert.match(linux.command, /runuser -u node -- bash -c/u);
  assert.match(linux.command, /chown -R node:node \/work \/home\/node\/\.npm/u);
  assert.match(linux.command, /agentlink-preflight-npm:\/home\/node\/\.npm/u);
  assert.equal(linux.cwd, "/fixture");
});

test("reuses a pass after a rebase only when the change and its files are untouched", () => {
  const pass = {
    head: "old-head",
    passed: true,
    linux: false,
    patchId: "patch-1",
    mergeBase: "base-1",
    changedFiles: ["src/a.ts", "src/a.test.ts"],
    finishedAt: "2026-12-09T01:00:00.000Z",
  };
  const upstream = { "base-1": ["README.md", "src/b.ts"] };
  const select = (overrides = {}) =>
    selectReusablePass({
      stamps: [pass],
      patchId: "patch-1",
      linux: false,
      upstreamFilesSince: (base) => upstream[base],
      ...overrides,
    });

  assert.deepEqual(select(), { stamp: pass, upstreamFiles: 2 });
  // The change itself differs, for example after resolving a conflict.
  assert.equal(select({ patchId: "patch-2" }), undefined);
  assert.equal(select({ patchId: undefined }), undefined);
  // Upstream edited a file the change also touches.
  assert.equal(
    select({ upstreamFilesSince: () => ["src/a.test.ts"] }),
    undefined,
  );
  // The old base is not an ancestor of the new one.
  assert.equal(select({ upstreamFilesSince: () => undefined }), undefined);
  // Linux coverage was asked for but the earlier pass did not have it.
  assert.equal(select({ linux: true }), undefined);
  // Failed runs and stamps written before reuse existed never count.
  assert.equal(select({ stamps: [{ ...pass, passed: false }] }), undefined);
  assert.equal(
    select({
      stamps: [{ ...pass, mergeBase: undefined, changedFiles: undefined }],
    }),
    undefined,
  );
});

test("reads the major version from .nvmrc", () => {
  assert.equal(nvmrcMajor("22.19.0\n"), 22);
  assert.equal(nvmrcMajor("v24"), 24);
  assert.equal(nvmrcMajor("lts/*"), undefined);
});
