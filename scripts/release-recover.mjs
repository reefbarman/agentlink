#!/usr/bin/env node
// Publishes draft releases stranded by a failed final publish call.
//
//   node scripts/release-recover.mjs
//
// scripts/release-publish.mjs uploads to a draft, verifies every asset, then
// publishes. When GitHub fails that last call after creating the tag, the
// unit is left with a tag and a draft. The next plan cannot reuse the tag
// (a tag never moves to a new release commit), so the coordinator holds the
// unit. The draft is already the verified release, so this publishes it.
//
// A draft is published only when its tag exists, the tag and the draft point
// at the same commit on main, and the attached files match the draft's own
// SHA256SUMS exactly. Anything else is reported and left for a maintainer.
// A draft without a tag is an unfinished upload: the unit's publish job
// replaces it.
//
// Run from a full checkout of main with tags fetched.

import { gh, ghRetryingServerErrors } from "./release-gh.mjs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";

import { RELEASE_UNITS } from "./release-plan.mjs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { tmpdir } from "node:os";

const CHECKSUMS = "SHA256SUMS";

/** The release unit a `prefix + X.Y.Z` tag belongs to, or undefined. */
export function unitForTag(tag) {
  return Object.keys(RELEASE_UNITS).find((id) =>
    new RegExp(`^${RELEASE_UNITS[id].tagPrefix}\\d+\\.\\d+\\.\\d+$`, "u").test(
      tag,
    ),
  );
}

/** Parses `SHA256SUMS` into file name -> digest, or undefined if malformed. */
export function parseChecksums(text) {
  const entries = new Map();
  for (const line of text.split("\n").filter(Boolean)) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line);
    if (!match) return undefined;
    entries.set(match[2], match[1]);
  }
  return entries.size > 0 ? entries : undefined;
}

/**
 * Why a tagged draft must not be published automatically, or undefined when
 * it is the complete, verified release.
 *
 * - `release`: the GitHub REST release (`target_commitish`, `assets`).
 * - `tagCommit`: the commit the tag resolves to.
 * - `onMain`: whether that commit is part of main.
 * - `checksums`: the parsed `SHA256SUMS` asset, when present and well formed.
 */
export function draftProblem({ release, tagCommit, onMain, checksums }) {
  if (release.target_commitish !== tagCommit) {
    return `the draft targets ${release.target_commitish} but the tag points at ${tagCommit}`;
  }
  if (!onMain) return `tag commit ${tagCommit} is not on main`;
  if (!checksums) return `the draft has no readable ${CHECKSUMS}`;
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
  const names = [...new Set([...assets.keys(), ...checksums.keys()])].sort();
  const problems = names.flatMap((name) => {
    if (name === CHECKSUMS) return [];
    const asset = assets.get(name);
    if (!asset) return [`missing ${name}`];
    if (!checksums.has(name)) return [`unexpected ${name}`];
    if (asset.state !== "uploaded") return [`incomplete ${name}`];
    return asset.digest === `sha256:${checksums.get(name)}`
      ? []
      : [`different ${name}`];
  });
  return problems.length > 0
    ? `assets do not match ${CHECKSUMS}: ${problems.join(", ")}`
    : undefined;
}

function tryGit(...args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return undefined;
  }
}

function downloadChecksums(tag) {
  const scratch = mkdtempSync(path.join(tmpdir(), "release-recover-"));
  try {
    gh("release", "download", tag, "--pattern", CHECKSUMS, "--dir", scratch);
    return parseChecksums(readFileSync(path.join(scratch, CHECKSUMS), "utf8"));
  } catch {
    return undefined;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main() {
  // Newest 100 releases: a stranded draft is the unit's latest release. The
  // full response runs to megabytes, so gh keeps only what is checked here.
  const drafts = JSON.parse(
    gh(
      "api",
      "repos/{owner}/{repo}/releases?per_page=100",
      "--jq",
      "[.[] | select(.draft) | {tag_name, target_commitish, assets: [.assets[] | {name, state, digest}]}]",
    ),
  );
  for (const release of drafts) {
    const tag = release.tag_name;
    const unit = unitForTag(tag);
    if (!unit) continue;
    const tagCommit = tryGit(
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/tags/${tag}^{commit}`,
    )?.trim();
    if (!tagCommit) {
      console.log(`${tag}: draft without a tag, left for its publish job.`);
      continue;
    }
    const problem = draftProblem({
      release,
      tagCommit,
      onMain:
        tryGit("merge-base", "--is-ancestor", tagCommit, "HEAD") !== undefined,
      checksums: release.assets.some((asset) => asset.name === CHECKSUMS)
        ? downloadChecksums(tag)
        : undefined,
    });
    if (problem) {
      console.log(
        `::warning title=Stranded draft ${tag}::Not published automatically: ${problem}. The ${unit} release stays held until a maintainer recovers it (see .release/README.md).`,
      );
      continue;
    }
    // Matches each unit's publish step: only the VS Code release is "latest".
    ghRetryingServerErrors(
      "release",
      "edit",
      tag,
      "--draft=false",
      unit === "vscode" ? "--latest" : "--latest=false",
    );
    console.log(
      `::notice title=Recovered ${tag}::Published the verified draft left by a failed publish call at ${tagCommit}.`,
    );
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
