/**
 * What a code review finding may change without the owner. The finding's
 * type is a model's claim, so the server checks the commit's files itself
 * before it opens a pull request nobody asked for. Its size is not limited:
 * the owner's merge is the gate.
 */

/** The types that may be built without asking, with that permission. */
export const BUILDABLE_FINDINGS = [
  "test",
  "refactor",
  "bug",
  "performance",
] as const;
export type BuildableFinding = (typeof BUILDABLE_FINDINGS)[number];
export function isBuildableFinding(type: unknown): type is BuildableFinding {
  return BUILDABLE_FINDINGS.some((buildable) => buildable === type);
}

/** A backlog finding that a task does along with others. */
export interface BundledFinding {
  readonly id: string;
  readonly type: BuildableFinding;
}
export function isBundle(value: unknown): value is readonly BundledFinding[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: Partial<BundledFinding> | null) =>
        typeof item?.id === "string" && isBuildableFinding(item.type),
    )
  );
}

export interface ChangedFile {
  readonly path: string;
  /** Added plus removed; undefined for a binary file, link or submodule. */
  readonly lines?: number;
}

const CODE = /\.(?:[cm]?[jt]sx?|css)$/u;
/** Settings for checks and builds, whatever they are written in. */
const CONFIG = /\.config\.[cm]?[jt]s$/u;
/**
 * What a fix has to update besides code. Not all Markdown: AGENTS.md and
 * skills instruct the agents that work here.
 */
const FIX_NOTES =
  /^(?:\.release\/changes\/[^/]+|(?:.+\/)?README|resources\/builtin-skills\/documentation\/references\/[^/]+)\.md$/u;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?(?:\.snap)?$/u;
const TEST_FOLDER =
  /(?:^|\/)(?:tests?|testing|testSupport|__tests__|__mocks__|__fixtures__|__snapshots__)\//u;
const TEST_SUPPORT = /(?:^|\/)testSupport\.[cm]?[jt]sx?$/u;

function isTestPath(path: string): boolean {
  return (
    TEST_FILE.test(path) || TEST_FOLDER.test(path) || TEST_SUPPORT.test(path)
  );
}

/** Which files each type may change, and how to say that it did not. */
const ALLOWED: Record<
  BuildableFinding,
  { readonly fits: (path: string) => boolean; readonly what: string }
> = {
  test: { fits: isTestPath, what: "a test file" },
  refactor: { fits: (path) => CODE.test(path), what: "source code" },
  bug: { fits: isFixPath, what: "source code or documentation" },
  performance: { fits: isFixPath, what: "source code or documentation" },
};

function isFixPath(path: string): boolean {
  return CODE.test(path) || FIX_NOTES.test(path);
}

/**
 * Why the owner has to publish this change, or undefined when it fits. With
 * several findings in one task, each file has to fit one of them.
 */
export function findingScopeProblem(
  findings: readonly BuildableFinding[],
  files: readonly ChangedFile[],
): string | undefined {
  const allowed = [...new Set(findings)].map((finding) => ALLOWED[finding]);
  const outside = files.find(
    ({ path, lines }) =>
      lines === undefined ||
      CONFIG.test(path) ||
      !allowed.some(({ fits }) => fits(path)),
  );
  const what = [...new Set(allowed.map((item) => item.what))].join(" or ");
  return outside && `It changes ${outside.path}, which is not ${what}.`;
}
