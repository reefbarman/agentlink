import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { tmpdir } from "node:os";

const SCRIPT = fileURLToPath(new URL("./release-publish.mjs", import.meta.url));
const TARGET = "a".repeat(40);

// Stands in for `gh`: keeps one release in a JSON file. It fails the first
// `createFailures` create calls with `createError` (leaving an empty draft when
// `partialDraft` is set), the first `lookupFailures` lookups after a create
// call with HTTP 502, and the first `editFailures` publish calls with
// `editError`.
const FAKE_GH = `#!/usr/bin/env node
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const file = process.env.FAKE_GH_STATE;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
const fail = (message) => {
  save();
  process.stderr.write(message + "\\n");
  process.exit(1);
};
const [area, action, ...rest] = process.argv.slice(2);

if (area === "api") {
  process.stdout.write(JSON.stringify({ assets: state.release.assets }));
} else if (action === "view") {
  if (state.createAttempts > 0 && state.lookupFailures > 0) {
    state.lookupFailures -= 1;
    fail("HTTP 502: Bad Gateway (https://api.github.com/graphql)");
  }
  if (!state.release) fail("release not found");
  process.stdout.write(
    JSON.stringify({
      databaseId: 1,
      isDraft: state.release.isDraft,
      isPrerelease: state.release.isPrerelease,
    }),
  );
} else if (action === "delete") {
  state.deletes += 1;
  delete state.release;
  save();
} else if (action === "create") {
  if (state.release) fail("a second draft would be created");
  state.createAttempts += 1;
  if (state.createAttempts <= state.createFailures) {
    if (state.partialDraft) {
      state.release = { isDraft: true, isPrerelease: false, assets: [] };
    }
    fail(state.createError);
  }
  state.release = {
    isDraft: true,
    isPrerelease: rest.includes("--prerelease"),
    target: rest[rest.indexOf("--target") + 1],
    assets: rest.slice(1, rest.indexOf("--draft")).map((asset) => ({
      name: path.basename(asset),
      digest:
        "sha256:" +
        createHash("sha256").update(readFileSync(asset)).digest("hex"),
    })),
  };
  save();
} else if (action === "edit") {
  state.editAttempts += 1;
  if (state.editAttempts <= state.editFailures) fail(state.editError);
  state.release.isDraft = false;
  state.tagCommit = state.release.target;
  save();
} else {
  fail("unexpected gh " + process.argv.slice(2).join(" "));
}
`;

// Stands in for `git ls-remote`: the tag exists once the release is published.
const FAKE_GIT = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");

const state = JSON.parse(readFileSync(process.env.FAKE_GH_STATE, "utf8"));
const ref = process.argv.find((arg) => arg.startsWith("refs/tags/"));
if (state.tagCommit) process.stdout.write(state.tagCommit + "\\t" + ref + "\\n");
`;

function publish(failures) {
  const root = mkdtempSync(path.join(tmpdir(), "release-publish-"));
  try {
    const bin = path.join(root, "bin");
    const dist = path.join(root, "dist");
    mkdirSync(bin);
    mkdirSync(dist);
    for (const [name, source] of [
      ["gh", FAKE_GH],
      ["git", FAKE_GIT],
    ]) {
      writeFileSync(path.join(bin, name), source);
      chmodSync(path.join(bin, name), 0o755);
    }
    writeFileSync(path.join(dist, "app.zip"), "release asset");
    writeFileSync(path.join(root, "notes.md"), "Notes.\n");
    const stateFile = path.join(root, "state.json");
    writeFileSync(
      stateFile,
      JSON.stringify({
        createAttempts: 0,
        createFailures: 0,
        deletes: 0,
        editAttempts: 0,
        editFailures: 0,
        lookupFailures: 0,
        ...failures,
      }),
    );
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--tag",
        "desktop-v1.2.3",
        "--target",
        TARGET,
        "--title",
        "Desktop 1.2.3",
        "--notes-file",
        path.join(root, "notes.md"),
        "--dir",
        dist,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: [bin, path.dirname(process.execPath), process.env.PATH].join(
            path.delimiter,
          ),
          FAKE_GH_STATE: stateFile,
          RELEASE_PUBLISH_RETRY_DELAY_MS: "0",
        },
      },
    );
    return { ...result, state: JSON.parse(readFileSync(stateFile, "utf8")) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const CREATE_ERROR = "HTTP 500 (https://api.github.com/repos/o/r/releases)";

test("publishes after a GitHub server error creating the draft", () => {
  const result = publish({ createFailures: 1, createError: CREATE_ERROR });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.state.createAttempts, 2);
  assert.equal(result.state.deletes, 0);
  assert.equal(result.state.release.isDraft, false);
  assert.match(
    result.stdout,
    /gh release create got HTTP 500 \(attempt 1 of 4\)/u,
  );
});

test("deletes a partial draft before creating it again", () => {
  const result = publish({
    createFailures: 2,
    createError: CREATE_ERROR,
    partialDraft: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.state.createAttempts, 3);
  assert.equal(result.state.deletes, 2);
  assert.equal(result.state.release.isDraft, false);
  assert.deepEqual(
    result.state.release.assets.map((asset) => asset.name),
    ["app.zip", "SHA256SUMS"],
  );
});

test("does not create a second draft when looking for a partial one fails", () => {
  const result = publish({
    createFailures: 1,
    createError: CREATE_ERROR,
    lookupFailures: 1,
    partialDraft: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.state.createAttempts, 2);
  assert.equal(result.state.deletes, 1);
});

test("gives up when creating the draft keeps failing", () => {
  const result = publish({ createFailures: 10, createError: CREATE_ERROR });
  assert.notEqual(result.status, 0);
  assert.equal(result.state.createAttempts, 4);
  assert.equal(result.state.editAttempts, 0);
  assert.match(result.stderr, /HTTP 500/u);
});

test("does not retry creating the draft after another kind of failure", () => {
  const result = publish({
    createFailures: 10,
    createError: "HTTP 422: Validation Failed",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.state.createAttempts, 1);
  assert.match(result.stderr, /HTTP 422/u);
});

test("publishes after GitHub server errors on the publish call", () => {
  const result = publish({
    editFailures: 2,
    editError: "HTTP 500 (https://api.github.com/repos/o/r/releases/1)",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.state.editAttempts, 3);
  assert.equal(result.state.release.isDraft, false);
  assert.match(result.stdout, /got HTTP 500 \(attempt 2 of 4\)/u);
  assert.match(result.stdout, /Published desktop-v1\.2\.3/u);
});

test("gives up when the server error persists", () => {
  const result = publish({
    editFailures: 10,
    editError: "HTTP 503 (https://api.github.com/repos/o/r/releases/1)",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.state.editAttempts, 4);
  assert.equal(result.state.release.isDraft, true);
  assert.match(result.stderr, /HTTP 503/u);
});

test("does not retry a failure that is not a server error", () => {
  const result = publish({
    editFailures: 10,
    editError: "HTTP 422: Validation Failed",
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.state.editAttempts, 1);
  assert.match(result.stderr, /HTTP 422/u);
});
