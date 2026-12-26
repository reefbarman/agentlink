import { expect, it } from "vitest";
import {
  findingScopeProblem,
  MAX_FINDING_CHANGED_FILES,
  MAX_FINDING_CHANGED_LINES,
} from "./findingScope.js";

const files = (...paths: string[]) => paths.map((path) => ({ path, lines: 5 }));

it("allows tests and test helpers only for a test finding", () => {
  expect(
    findingScopeProblem(
      "test",
      files(
        "src/a.test.ts",
        "src/webview/B.test.tsx",
        "src/__snapshots__/a.test.ts.snap",
        "src/testing/helper.ts",
        "apps/server/src/testSupport.ts",
        "scripts/run.test.mjs",
      ),
    ),
  ).toBeUndefined();
  for (const path of [
    "src/a.ts",
    "src/latest/a.ts",
    "src/contest.ts",
    "package.json",
    ".github/workflows/ci.yml",
  ])
    expect(findingScopeProblem("test", files("src/a.test.ts", path))).toContain(
      path,
    );
});

it("allows source code only for a refactor", () => {
  expect(
    findingScopeProblem(
      "refactor",
      files("src/a.ts", "src/a.test.ts", "src/B.tsx", "src/c.css"),
    ),
  ).toBeUndefined();
  for (const path of [
    "package.json",
    "package-lock.json",
    "apps/server/vitest.config.ts",
    "README.md",
    ".release/changes/x.md",
    ".github/workflows/ci.yml",
  ])
    expect(findingScopeProblem("refactor", files(path))).toContain(path);
});

it.each(["bug", "performance"] as const)(
  "allows source code and what a %s fix documents",
  (finding) => {
    expect(
      findingScopeProblem(
        finding,
        files(
          "src/a.ts",
          "src/a.test.ts",
          "apps/server/README.md",
          "resources/builtin-skills/documentation/references/capabilities.md",
          ".release/changes/x.md",
        ),
      ),
    ).toBeUndefined();
    for (const path of [
      "package.json",
      "package-lock.json",
      "apps/server/vitest.config.ts",
      ".github/workflows/ci.yml",
      // These instruct the agents that work on the repository.
      "AGENTS.md",
      ".agents/skills/x/SKILL.md",
      "resources/builtin-skills/documentation/SKILL.md",
    ])
      expect(findingScopeProblem(finding, files("src/a.ts", path))).toContain(
        path,
      );
  },
);

it("refuses binary files and anything that is not small", () => {
  const path = "src/a.test.ts";
  expect(findingScopeProblem("test", [{ path }])).toContain(path);
  const lines = MAX_FINDING_CHANGED_LINES;
  expect(findingScopeProblem("test", [{ path, lines }])).toBeUndefined();
  expect(findingScopeProblem("test", [{ path, lines: lines + 1 }])).toContain(
    `${lines + 1} lines`,
  );
  const many = Array.from(
    { length: MAX_FINDING_CHANGED_FILES + 1 },
    (_, index) => ({ path: `src/${index}.test.ts`, lines: 1 }),
  );
  expect(findingScopeProblem("test", many)).toContain(`${many.length} files`);
});
