#!/usr/bin/env node
// Agent-written release change files (`.release/changes/*.md`).
//
// Each change that ships adds one file naming the release units it affects,
// their semantic bump, and the user-facing note. The release coordinator
// plans versions from these files plus the Conventional Commit floor, moves
// the notes into each unit's changelog when it prepares a release, and then
// removes the units it released from each file.
//
//   node scripts/release-changes.mjs check [--base origin/main]
//
// `check` validates every pending change file and fails when a `feat:` or
// `fix:` commit since the base touches shipped paths without adding a change
// file (or a `Release-note: none` trailer). It runs in `npm run lint`, so
// `npm run preflight` catches a missing file before the push.

import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  formatChangeFile,
  parseChangeFile,
  unitsForPath,
} from "./release-plan.mjs";

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const CHANGES_DIR = ".release/changes";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function tryGit(root, ...args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return undefined;
  }
}

export function isChangeFile(file) {
  return (
    file.startsWith(`${CHANGES_DIR}/`) &&
    file.endsWith(".md") &&
    path.posix.basename(file) !== "README.md"
  );
}

/**
 * Reads and validates every pending change file, newest first (by the commit
 * that added it; uncommitted files count as newest), matching the
 * newest-first order of the changelogs.
 */
export function readChanges(root = ROOT) {
  const dir = path.join(root, CHANGES_DIR);
  if (!existsSync(dir)) return [];
  const changes = readdirSync(dir)
    .map((name) => `${CHANGES_DIR}/${name}`)
    .filter(isChangeFile)
    .map((file) => {
      const added = Number(
        tryGit(
          root,
          "log",
          "--diff-filter=A",
          "--format=%ct",
          "-1",
          "--",
          file,
        )?.trim(),
      );
      return {
        file,
        ...parseChangeFile(readFileSync(path.join(root, file), "utf8"), file),
        addedAt: added > 0 ? added : Number.POSITIVE_INFINITY,
      };
    });
  return changes.sort(
    (a, b) => b.addedAt - a.addedAt || a.file.localeCompare(b.file),
  );
}

/** The changelog entry for one change in one unit. */
export function renderChangeNote(change, unit) {
  const lines = change.body.split("\n");
  const bullet = /^[-*] /u.test(lines[0]);
  const text = bullet
    ? change.body
    : lines
        .map((line, index) =>
          index === 0 ? `- ${line}` : line ? `  ${line}` : line,
        )
        .join("\n");
  return change.units[unit] === "breaking"
    ? text.replace(/^([-*] )/u, "$1**Breaking:** ")
    : text;
}

/**
 * Removes released units from the change files that named them. A file with
 * no units left is deleted; a file that still names a held unit keeps it, so
 * that unit's note ships with its own later release.
 */
export function consumeChanges(changes, releasedUnits, root = ROOT) {
  for (const change of changes) {
    const remaining = Object.fromEntries(
      Object.entries(change.units).filter(
        ([unit]) => !releasedUnits.includes(unit),
      ),
    );
    const left = Object.keys(remaining).length;
    if (left === Object.keys(change.units).length) continue;
    const file = path.join(root, change.file);
    if (left === 0) rmSync(file, { force: true });
    else
      writeFileSync(
        file,
        formatChangeFile({ units: remaining, body: change.body }),
      );
  }
}

const NEEDS_CHANGE_FILE = /^(feat|fix)(\([^)]*\))?!?:\s/u;
const OPT_OUT = /^Release-note:\s*none\s*$/imu;

/**
 * `feat:` and `fix:` commits that touch shipped paths but neither add a
 * change file nor opt out with a `Release-note: none` trailer.
 */
export function findMissingChangeFiles(commits) {
  return commits.filter(
    (commit) =>
      NEEDS_CHANGE_FILE.test(commit.subject) &&
      !OPT_OUT.test(commit.body) &&
      commit.changeFiles.length === 0 &&
      commit.files.some((file) => unitsForPath(file).units.length > 0),
  );
}

function commitFacts(root, sha) {
  const [subject, body = ""] = tryGit(
    root,
    "log",
    "-1",
    "--format=%s%x00%b",
    sha,
  ).split("\0");
  const entries = tryGit(
    root,
    "diff-tree",
    "--no-commit-id",
    "--name-status",
    "-r",
    "--no-renames",
    sha,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));
  return {
    sha,
    subject: subject.trim(),
    body: body.trim(),
    files: entries.map(([, file]) => file),
    changeFiles: entries
      .filter(([status, file]) => status !== "D" && isChangeFile(file))
      .map(([, file]) => file),
  };
}

export function check({ base = "origin/main", root = ROOT } = {}) {
  let changes;
  try {
    changes = readChanges(root);
  } catch (error) {
    console.error(`release:check: ${error.message}`);
    return 1;
  }
  const mergeBase = tryGit(root, "merge-base", base, "HEAD")?.trim();
  if (!mergeBase) {
    console.log(
      `release:check: ${changes.length} change file(s) valid; no merge base with ${base}, so commits were not checked.`,
    );
    return 0;
  }
  const commits = tryGit(root, "rev-list", "--no-merges", `${mergeBase}..HEAD`)
    .split("\n")
    .filter(Boolean)
    .map((sha) => commitFacts(root, sha));
  const missing = findMissingChangeFiles(commits);
  if (missing.length > 0) {
    console.error(
      "release:check: these commits ship code but add no release change file:",
    );
    for (const commit of missing) {
      console.error(`  ${commit.sha.slice(0, 10)} ${commit.subject}`);
    }
    console.error(
      `\nAdd a ${CHANGES_DIR}/<name>.md file to the same commit (format: ${CHANGES_DIR}/README.md), ` +
        "for example with `git commit --amend` before pushing. If users have nothing to read about it, " +
        "add a `Release-note: none` trailer to the commit message instead.",
    );
    return 1;
  }
  console.log(
    `release:check: ${changes.length} change file(s) valid; ${commits.length} commit(s) since ${base} checked.`,
  );
  return 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== "check") {
    console.error("Usage: release-changes.mjs check [--base <ref>]");
    process.exit(1);
  }
  const baseIndex = rest.indexOf("--base");
  process.exitCode = check(
    baseIndex === -1 ? {} : { base: rest[baseIndex + 1] },
  );
}
