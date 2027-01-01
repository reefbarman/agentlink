import {
  draftProblem,
  parseChecksums,
  unitForTag,
} from "./release-recover.mjs";

import assert from "node:assert/strict";
import test from "node:test";

const COMMIT = "a".repeat(40);
const DMG = "1".repeat(64);
const ZIP = "2".repeat(64);
const checksums = () =>
  parseChecksums(`${DMG}  App-1.2.3.dmg\n${ZIP}  App-1.2.3.zip\n`);
const asset = (name, digest, state = "uploaded") => ({
  name,
  state,
  digest: digest && `sha256:${digest}`,
});
const draft = (assets) => ({
  target_commitish: COMMIT,
  assets: assets ?? [
    asset("App-1.2.3.dmg", DMG),
    asset("App-1.2.3.zip", ZIP),
    asset("SHA256SUMS", "3".repeat(64)),
  ],
});
const problem = (overrides = {}) =>
  draftProblem({
    release: draft(),
    tagCommit: COMMIT,
    onMain: true,
    checksums: checksums(),
    ...overrides,
  });

test("maps tags to release units by exact prefix", () => {
  assert.equal(unitForTag("v1.152.2"), "vscode");
  assert.equal(unitForTag("desktop-v0.151.2"), "desktop");
  assert.equal(unitForTag("assistant-v0.126.3"), "assistant");
  assert.equal(unitForTag("desktop-v0.151.2-rc1"), undefined);
  assert.equal(unitForTag("untagged-0123abcd"), undefined);
});

test("rejects a malformed or empty checksum file", () => {
  assert.equal(parseChecksums(""), undefined);
  assert.equal(parseChecksums("not a checksum line\n"), undefined);
  assert.equal(checksums().get("App-1.2.3.zip"), ZIP);
});

test("accepts a tagged draft whose files match its checksums", () => {
  assert.equal(problem(), undefined);
});

test("refuses a draft that targets a different commit than its tag", () => {
  assert.match(problem({ tagCommit: "b".repeat(40) }), /tag points at b+/u);
});

test("refuses a tag that is not on main", () => {
  assert.match(problem({ onMain: false }), /not on main/u);
});

test("refuses a draft without readable checksums", () => {
  assert.match(problem({ checksums: undefined }), /no readable SHA256SUMS/u);
});

test("refuses missing, extra, unfinished, changed and undigested files", () => {
  const release = draft([
    asset("App-1.2.3.dmg", ZIP),
    asset("extra.txt", DMG),
    asset("SHA256SUMS", "3".repeat(64)),
  ]);
  assert.match(
    problem({ release }),
    /different App-1\.2\.3\.dmg, missing App-1\.2\.3\.zip, unexpected extra\.txt/u,
  );
  assert.match(
    problem({
      release: draft([
        asset("App-1.2.3.dmg", DMG, "starter"),
        asset("App-1.2.3.zip", undefined),
      ]),
    }),
    /incomplete App-1\.2\.3\.dmg, different App-1\.2\.3\.zip/u,
  );
});
