/**
 * What a code review finding may change without the owner. The finding's
 * type is a model's claim, so the server measures the commit itself before
 * it opens a pull request nobody asked for.
 */

/** The types that may be built without asking, with that permission. */
export const BUILDABLE_FINDINGS = ["test", "refactor"] as const;
export type BuildableFinding = (typeof BUILDABLE_FINDINGS)[number];
export function isBuildableFinding(type: unknown): type is BuildableFinding {
  return BUILDABLE_FINDINGS.some((buildable) => buildable === type);
}

/** Files, and lines added plus removed, that still count as small. */
export const MAX_FINDING_CHANGED_FILES = 10;
export const MAX_FINDING_CHANGED_LINES = 500;

export interface ChangedFile {
  readonly path: string;
  /** Added plus removed; undefined for a binary file, link or submodule. */
  readonly lines?: number;
}

const CODE = /\.(?:[cm]?[jt]sx?|css)$/u;
/** Settings for checks and builds, whatever they are written in. */
const CONFIG = /\.config\.[cm]?[jt]s$/u;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?(?:\.snap)?$/u;
const TEST_FOLDER =
  /(?:^|\/)(?:tests?|testing|testSupport|__tests__|__mocks__|__fixtures__|__snapshots__)\//u;
const TEST_SUPPORT = /(?:^|\/)testSupport\.[cm]?[jt]sx?$/u;

function isTestPath(path: string): boolean {
  return (
    TEST_FILE.test(path) || TEST_FOLDER.test(path) || TEST_SUPPORT.test(path)
  );
}

/** Why the owner has to publish this change, or undefined when it fits. */
export function findingScopeProblem(
  finding: BuildableFinding,
  files: readonly ChangedFile[],
): string | undefined {
  const outside = files.find(
    ({ path, lines }) =>
      lines === undefined ||
      CONFIG.test(path) ||
      (finding === "test" ? !isTestPath(path) : !CODE.test(path)),
  );
  if (outside) {
    return `It changes ${outside.path}, which is not ${finding === "test" ? "a test file" : "source code"}.`;
  }
  const lines = files.reduce((sum, file) => sum + (file.lines ?? 0), 0);
  return files.length > MAX_FINDING_CHANGED_FILES ||
    lines > MAX_FINDING_CHANGED_LINES
    ? `It changes ${files.length} files and ${lines} lines; at most ${MAX_FINDING_CHANGED_FILES} files and ${MAX_FINDING_CHANGED_LINES} lines are published without asking.`
    : undefined;
}
