import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const AGENTLINK_RESULT_RUN_PREFIX = "agentlink-results-";

/** Directory-name prefixes AgentLink passes to mkdtemp under os.tmpdir(). */
const TMPDIR_ARTIFACT_DIR_PREFIXES = [
  AGENTLINK_RESULT_RUN_PREFIX,
  "agentlink-output-",
  "agentlink-proposals-",
] as const;

function trimTrailingSeparators(value: string): string {
  return value.replace(/[/\\]+$/, "");
}

function addPathAliases(paths: Set<string>, value: string): void {
  paths.add(value);

  if (process.platform !== "darwin") return;

  if (value.startsWith("/var/")) {
    paths.add(`/private${value}`);
  } else if (value.startsWith("/private/var/")) {
    paths.add(value.slice("/private".length));
  } else if (value === "/var") {
    paths.add("/private/var");
  } else if (value === "/private/var") {
    paths.add("/var");
  }
}

function addParentVariants(
  out: Set<string>,
  parent: string,
  childPrefix: string,
): void {
  const parents = new Set<string>();
  const literalParent = trimTrailingSeparators(parent);
  addPathAliases(parents, literalParent);

  try {
    addPathAliases(parents, trimTrailingSeparators(fs.realpathSync(parent)));
  } catch {
    // Parent may not exist in tests or constrained environments; aliases of the
    // literal parent still cover the emitted path shape.
  }

  for (const parentVariant of parents) {
    out.add(parentVariant + path.sep + childPrefix);
  }
}

// AgentLink-written temp artifacts that are safe to read without outside-
// workspace approval because the extension created them itself.
//
// - AgentEngine stores legacy truncated tool results under /tmp/agentlink-results/.
// - ToolResultArtifactManager stores private run artifacts under
//   <os.tmpdir()>/agentlink-results-<rand>/.
// - outputFilter.saveOutputTempFile stores terminal output under
//   <os.tmpdir()>/agentlink-output-<rand>/output.txt.
// - approvedProposalArtifacts stores approved edit proposals under
//   <os.tmpdir()>/agentlink-proposals-<rand>/.
//
// Include literal, realpath, and macOS /var ↔ /private/var aliases because the
// emitted path and resolveAndValidatePath's canonical path may differ.
export const AGENTLINK_TMP_ARTIFACT_PREFIXES: readonly string[] = (() => {
  const out = new Set<string>();
  addParentVariants(out, "/tmp", "agentlink-results/");
  for (const prefix of TMPDIR_ARTIFACT_DIR_PREFIXES) {
    addParentVariants(out, os.tmpdir(), prefix);
  }
  return [...out];
})();

export function isAgentlinkTmpArtifact(filePath: string): boolean {
  const normalizedPath = trimTrailingSeparators(filePath);
  return AGENTLINK_TMP_ARTIFACT_PREFIXES.some(
    (prefix) =>
      filePath.startsWith(prefix) ||
      (prefix.endsWith(path.sep) &&
        normalizedPath === trimTrailingSeparators(prefix)),
  );
}

/**
 * A path that names an AgentLink temp artifact but does not exist, usually
 * because the model miscopied the random temp folder name.
 */
export class MissingAgentlinkTmpArtifactError extends Error {
  readonly code = "ENOENT";

  constructor(
    readonly path: string,
    /** The same artifact in the real temp folder, when it exists there. */
    readonly suggestion?: string,
  ) {
    super(
      `File not found: ${path}. ` +
        (suggestion
          ? `Did you mean ${suggestion}?`
          : "It looks like an AgentLink temporary output path, but no matching output exists. Recheck the path or rerun the tool that produced it."),
    );
    this.name = "MissingAgentlinkTmpArtifactError";
  }
}

/** Only a definite "not there" counts; an unreadable path may still exist. */
function isDefinitelyMissing(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

/**
 * Detect a nonexistent path shaped like an AgentLink temp artifact, so callers
 * can report it as missing instead of asking the user to approve it.
 *
 * This grants no access: callers must return the error, not read the path. A
 * suggested path still goes through the normal access checks when requested.
 */
export function findMissingAgentlinkTmpArtifact(
  filePath: string,
): MissingAgentlinkTmpArtifactError | undefined {
  const segments = filePath.split(path.sep);
  const artifactIndex = segments.findIndex((segment) =>
    TMPDIR_ARTIFACT_DIR_PREFIXES.some(
      (prefix) => segment.length > prefix.length && segment.startsWith(prefix),
    ),
  );
  if (artifactIndex === -1 || !isDefinitelyMissing(filePath)) return undefined;

  const candidate = path.join(os.tmpdir(), ...segments.slice(artifactIndex));
  return new MissingAgentlinkTmpArtifactError(
    filePath,
    fs.existsSync(candidate) ? candidate : undefined,
  );
}

/** Throw the not-found error above; call before requesting read approval. */
export function assertNotMissingAgentlinkTmpArtifact(filePath: string): void {
  const missing = findMissingAgentlinkTmpArtifact(filePath);
  if (missing) throw missing;
}
