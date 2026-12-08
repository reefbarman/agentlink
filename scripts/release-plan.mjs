// Pure release-planning rules shared by the release coordinator and its tests.
// Nothing here touches Git, the network, or the filesystem.

export const RELEASE_UNITS = {
  vscode: {
    title: "AgentLink",
    tagPrefix: "v",
    manifests: ["package.json"],
    changelog: "CHANGELOG.md",
    prerelease: false,
    makeLatest: true,
  },
  desktop: {
    title: "AgentLink Desktop",
    tagPrefix: "desktop-v",
    manifests: ["apps/desktop/package.json"],
    changelog: "apps/desktop/CHANGELOG.md",
    prerelease: true,
    makeLatest: false,
  },
  cli: {
    title: "AgentLink CLI",
    tagPrefix: "cli-v",
    manifests: ["apps/cli/package.json"],
    changelog: "apps/cli/CHANGELOG.md",
    prerelease: true,
    makeLatest: false,
  },
  sdk: {
    title: "AgentLink SDK",
    tagPrefix: "sdk-v",
    // One matched version for every library workspace.
    manifests: [
      "packages/protocol/package.json",
      "packages/core/package.json",
      "packages/node-host/package.json",
      "packages/sandbox/package.json",
      "packages/workspace-host/package.json",
    ],
    changelog: "packages/core/CHANGELOG.md",
    prerelease: true,
    makeLatest: false,
  },
  assistant: {
    title: "AgentLink Assistant",
    tagPrefix: "assistant-v",
    manifests: ["apps/server/package.json"],
    changelog: "apps/server/CHANGELOG.md",
    prerelease: true,
    makeLatest: false,
  },
};

export const UNIT_IDS = Object.keys(RELEASE_UNITS);
const APPS = ["vscode", "desktop", "cli"];
const PRODUCTS = [...APPS, "assistant"];

// Release bookkeeping, tests, CI, and contributor-only material never release
// a product by themselves.
const IGNORED_PATHS = [
  /(^|\/)[^/]+\.test\.[cm]?[jt]sx?$/,
  /(^|\/)__tests__\//,
  /(^|\/)vitest\.config\.[cm]?[jt]s$/,
  /(^|\/)CHANGELOG\.md$/,
  /^\.release\//,
  /^\.github\//,
  /^\.(agentlink|claude|agents|vscode)\//,
  /^plans\//,
  /^fixtures\//,
  /^benchmarks\//,
  /^telemetry-reports\//,
  // Root Markdown is contributor/positioning material; README.md ships in the VSIX.
  /^(?!README\.md$)[^/]+\.md$/,
  /^\.(gitignore|oxfmtrc\.json|oxlintrc\.json|editorconfig|npmrc)$/,
  // Generated from CHANGELOG.md / package.json, which are attributed directly.
  // Release preparation regenerates both, so counting them would cascade a
  // VS Code release into a Desktop patch.
  /^resources\/builtin-skills\/documentation\/references\/(release-notes|package-contract)\.md$/,
  /^apps\/[^/]+\/(smoke-[^/]+|vitest\.config\.[^/]+)$/,
];

// Build tooling that changes what ships. Other scripts are development tools.
const PACKAGING_SCRIPTS =
  /^scripts\/(package-[^/]+|sandbox-[^/]+|macos-signing|generate-documentation-package-contract|generate-tool-inventory)\.mjs$/;

// Ordered: the first matching rule wins.
const PATH_RULES = [
  [/^apps\/desktop\//, ["desktop"]],
  [/^apps\/cli\//, ["cli"]],
  [/^packages\/[^/]+\/README\.md$/, ["sdk"]],
  [/^packages\//, ["sdk", ...PRODUCTS]],
  [/^src\/updates\//, APPS],
  // The Assistant embeds the shared chat renderer and reuses standalone
  // provider/web logic. Changes to those inputs must rebuild its images too.
  [/^src\/(shared|agent\/webview|core)\//, ["vscode", "desktop", "assistant"]],
  [/^(resources|media)\//, ["vscode", "desktop", "assistant"]],
  [/^src\//, ["vscode", "desktop"]],
  [/^esbuild\.mjs$/, ["vscode", "desktop"]],
  [/^(\.vscodeignore|README\.md|LICENSE)$/, ["vscode"]],
  [/^package(-lock)?\.json$/, PRODUCTS],
  [/package-assistant-release/, ["assistant"]],
  [PACKAGING_SCRIPTS, APPS],
  [/^scripts\//, []],
  [/^tsconfig[^/]*\.json$/, APPS],
];

/**
 * Returns the release units a changed path ships in. Unknown paths are
 * conservatively attributed to every app rather than silently skipped.
 */
export function unitsForPath(path) {
  if (IGNORED_PATHS.some((pattern) => pattern.test(path))) {
    return { units: [], unknown: false };
  }
  if (path.startsWith("apps/server/")) {
    return { units: ["assistant"], unknown: false };
  }
  if (path.startsWith("src/browser-gateway/")) {
    return { units: ["vscode", "desktop", "assistant"], unknown: false };
  }
  for (const [pattern, units] of PATH_RULES) {
    if (pattern.test(path)) return { units: [...units], unknown: false };
  }
  return { units: [...PRODUCTS], unknown: true };
}

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

function maskWorkspacePins(entry) {
  if (!entry || typeof entry !== "object") return;
  delete entry.version;
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of Object.keys(entry[field] ?? {})) {
      if (name.startsWith("@agentlink/")) entry[field][name] = "*";
    }
  }
}

function normalizeVersionBookkeeping(path, text) {
  const value = JSON.parse(text);
  if (path === "package-lock.json") {
    delete value.version;
    for (const [key, entry] of Object.entries(value.packages ?? {})) {
      if (key === "" || /^(packages|apps)\/[^/]+$/u.test(key)) {
        maskWorkspacePins(entry);
      }
    }
  } else maskWorkspacePins(value);
  return JSON.stringify(value);
}

/**
 * True when a manifest or lockfile change only touches release bookkeeping:
 * workspace versions and exact `@agentlink/*` pins. Such changes come from
 * release preparation or local dogfood bumps and must not trigger releases.
 */
export function isVersionOnlyChange(path, before, after) {
  if (
    !/^((apps|packages)\/[^/]+\/)?package\.json$|^package-lock\.json$/u.test(
      path,
    )
  ) {
    return false;
  }
  if (before === undefined || after === undefined) return false;
  try {
    return (
      normalizeVersionBookkeeping(path, before) ===
      normalizeVersionBookkeeping(path, after)
    );
  } catch {
    return false;
  }
}

export const BUMP_ORDER = ["none", "patch", "minor", "breaking"];

export function maxBump(...bumps) {
  return bumps.reduce(
    (current, bump) =>
      BUMP_ORDER.indexOf(bump) > BUMP_ORDER.indexOf(current) ? bump : current,
    "none",
  );
}

// Change files write `major`; the planner calls the same thing `breaking`
// because 0.x units turn it into a minor (see allocateVersion).
const CHANGE_BUMPS = { patch: "patch", minor: "minor", major: "breaking" };

/**
 * Parses one agent-written change file (`.release/changes/<name>.md`):
 *
 *     ---
 *     vscode: minor
 *     cli: patch
 *     ---
 *
 *     User-facing release note in Markdown.
 *
 * Returns `{ units: { <unit>: "patch" | "minor" | "breaking" }, body }`.
 * Throws with the file name on anything it cannot read unambiguously, so a
 * typo fails lint (and, failing that, the release plan) instead of silently
 * dropping a release.
 */
export function parseChangeFile(text, name = "change file") {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(
    text,
  );
  if (!match) {
    throw new Error(`${name}: must start with a --- front matter block`);
  }
  const units = {};
  for (const raw of match[1].split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const entry = /^([\w-]+)\s*:\s*([\w-]+)$/u.exec(line);
    if (!entry) throw new Error(`${name}: cannot read "${line}"`);
    const [, unit, bump] = entry;
    if (!UNIT_IDS.includes(unit)) {
      throw new Error(
        `${name}: unknown unit "${unit}" (expected ${UNIT_IDS.join(", ")})`,
      );
    }
    if (!CHANGE_BUMPS[bump]) {
      throw new Error(
        `${name}: ${unit} bump must be patch, minor, or major, not "${bump}"`,
      );
    }
    if (units[unit]) throw new Error(`${name}: ${unit} is listed twice`);
    units[unit] = CHANGE_BUMPS[bump];
  }
  if (Object.keys(units).length === 0) {
    throw new Error(`${name}: lists no release units`);
  }
  const body = text.slice(match[0].length).trim();
  if (!body)
    throw new Error(`${name}: needs a release note below the --- block`);
  return { units, body };
}

/** Writes change-file front matter back, e.g. after some units released. */
export function formatChangeFile({ units, body }) {
  const names = Object.fromEntries(
    Object.entries(CHANGE_BUMPS).map(([name, bump]) => [bump, name]),
  );
  const lines = UNIT_IDS.filter((id) => units[id]).map(
    (id) => `${id}: ${names[units[id]]}`,
  );
  return `---\n${lines.join("\n")}\n---\n\n${body.trim()}\n`;
}

// `chore` covers maintenance and dependency bumps that ship nothing by
// themselves. A change file releases one of these commits when it should.
const NO_RELEASE_TYPES = new Set(["docs", "test", "ci", "style", "chore"]);

/**
 * Deterministic Conventional Commit floor. Returns `unknown` for messages
 * that do not follow the convention; those ship as a patch.
 */
export function conventionalBump(subject, body = "") {
  const match = /^(\w+)(\([^)]*\))?(!)?:\s/u.exec(subject);
  if (!match) return "unknown";
  if (match[3] || /^BREAKING[ -]CHANGE:/mu.test(body)) return "breaking";
  const type = match[1].toLowerCase();
  if (type === "feat") return "minor";
  if (NO_RELEASE_TYPES.has(type)) return "none";
  return "patch";
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/u;

export function parseVersion(version) {
  const match = SEMVER.exec(version ?? "");
  if (!match) throw new Error(`Invalid release version: ${version}`);
  return match.slice(1).map(Number);
}

export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

const maxVersion = (a, b) => (compareVersions(a, b) >= 0 ? a : b);

export function incrementVersion(version, bump) {
  const [major, minor, patch] = parseVersion(version);
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  if (bump === "major") return `${major + 1}.0.0`;
  throw new Error(`Unsupported increment: ${bump}`);
}

/** Highest published `prefix + X.Y.Z` tag, or undefined. */
export function latestPublishedVersion(tags, tagPrefix) {
  // Tag prefixes are fixed lowercase literals (`v`, `desktop-v`, ...).
  const pattern = new RegExp(`^${tagPrefix}(\\d+\\.\\d+\\.\\d+)$`, "u");
  let latest;
  for (const tag of tags) {
    const version = pattern.exec(tag)?.[1];
    if (version && (!latest || compareVersions(version, latest) > 0)) {
      latest = version;
    }
  }
  return latest;
}

/**
 * Combines a unit's per-commit Conventional floors into one bump. A commit
 * without a Conventional prefix that touches shipped paths ships a patch.
 */
export function resolveUnitBump(commits) {
  let bump = "none";
  const breaking = [];
  for (const commit of commits) {
    const floor = conventionalBump(commit.subject, commit.body);
    const commitBump = floor === "unknown" ? "patch" : floor;
    if (commitBump === "breaking") breaking.push(commit.sha);
    bump = maxBump(bump, commitBump);
  }
  return { bump, breaking };
}

/**
 * Allocates the next version for one unit.
 *
 * - `published`: last complete public release (the semantic baseline).
 * - `reserved`: version already committed in the manifest, e.g. by a local
 *   VS Code dogfood bump. It is reused when it already satisfies the bump.
 * - `intent`: explicit maintainer target from `.release/intents/<unit>.json`.
 *   It is the only way to cross a major boundary.
 */
export function allocateVersion({ published, reserved, bump, intent }) {
  if (bump === "none") return { status: "skip", reason: "no shipped changes" };
  if (compareVersions(reserved, published) < 0) {
    return {
      status: "hold",
      reason: `manifest version ${reserved} is lower than published ${published}`,
    };
  }
  const [publishedMajor] = parseVersion(published);
  let effective = bump;
  if (bump === "breaking") {
    if (publishedMajor === 0) effective = "minor";
    else if (!intent || parseVersion(intent)[0] <= publishedMajor) {
      return {
        status: "hold",
        reason:
          "breaking change detected; add a major intent or rework the change",
      };
    } else effective = "minor";
  }
  let version = maxVersion(incrementVersion(published, effective), reserved);
  const activeIntent =
    intent && compareVersions(intent, published) > 0 ? intent : undefined;
  if (activeIntent) version = maxVersion(version, activeIntent);
  if (
    parseVersion(version)[0] > publishedMajor &&
    !(activeIntent && compareVersions(version, activeIntent) === 0)
  ) {
    return {
      status: "hold",
      reason: `version ${version} crosses a major boundary without an explicit intent`,
    };
  }
  return {
    status: "release",
    version,
    effectiveBump: effective,
    breaking: bump === "breaking",
    usedReservation: compareVersions(version, reserved) === 0,
    consumedIntent: Boolean(activeIntent),
  };
}

/**
 * Plans all units from already-collected repository facts.
 *
 * `units[id]` supplies `{ published, baselineRef, reserved, intent,
 * bootstrap, commits, changes, pendingBump }`:
 * - `commits`: non-merge commits since the unit's baseline, with
 *   release-irrelevant file changes already normalized away (`files`).
 * - `changes`: pending change files naming this unit, `{ file, bump }`.
 * - `pendingBump`: the bump of a release that was prepared (change files
 *   consumed, version written) but never published, so a failed publish is
 *   retried at the same level on the next run.
 *
 * Each unit gets the largest of its commit floors, change-file bumps, and
 * pending bump.
 */
export function planRelease({ units }) {
  const result = {};
  for (const id of UNIT_IDS) {
    const facts = units[id];
    if (!facts) continue;
    const relevant = [];
    let unknownPaths = [];
    for (const commit of facts.commits) {
      let affects = false;
      for (const file of commit.files) {
        const owner = unitsForPath(file);
        if (owner.units.includes(id)) {
          affects = true;
          if (owner.unknown) unknownPaths.push(file);
        }
      }
      if (affects) relevant.push(commit);
    }
    unknownPaths = [...new Set(unknownPaths)].sort();
    const changes = facts.changes ?? [];
    const floor = resolveUnitBump(relevant);
    const bump = maxBump(
      floor.bump,
      ...changes.map((change) => change.bump),
      facts.pendingBump ?? "none",
    );
    const base = {
      published: facts.published,
      baselineRef: facts.baselineRef,
      reserved: facts.reserved,
      commits: relevant.map((commit) => commit.sha),
      changes: changes.map((change) => change.file),
      unknownPaths,
      breakingCommits: floor.breaking,
    };
    if (facts.bootstrap && bump !== "none" && !facts.intent) {
      result[id] = {
        ...base,
        status: "hold",
        reason: `first ${id} release needs an explicit intent (.release/intents/${id}.json)`,
      };
      continue;
    }
    result[id] = {
      ...base,
      bump,
      ...allocateVersion({
        published: facts.published,
        reserved: facts.reserved,
        bump,
        intent: facts.intent,
      }),
    };
  }
  return result;
}
