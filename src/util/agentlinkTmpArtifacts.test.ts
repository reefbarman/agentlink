import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import {
  AGENTLINK_RESULT_RUN_PREFIX,
  assertNotMissingAgentlinkTmpArtifact,
  findMissingAgentlinkTmpArtifact,
  isAgentlinkTmpArtifact,
} from "./agentlinkTmpArtifacts.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("findMissingAgentlinkTmpArtifact", () => {
  const MISTYPED_ROOT = "/private/var/folders/_1/mistyped0000gn/T";
  let artifactDir: string;
  let otherDir: string;

  beforeEach(() => {
    artifactDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-output-"));
    otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "tmp-artifact-test-"));
    fs.writeFileSync(path.join(artifactDir, "output.txt"), "output");
  });

  afterEach(() => {
    fs.rmSync(artifactDir, { recursive: true, force: true });
    fs.rmSync(otherDir, { recursive: true, force: true });
  });

  it("suggests the same artifact file or folder in the real temp folder", () => {
    const name = path.basename(artifactDir);
    const mistyped = path.join(MISTYPED_ROOT, name, "output.txt");
    const expected = path.join(artifactDir, "output.txt");

    const missing = findMissingAgentlinkTmpArtifact(mistyped);

    expect(missing).toMatchObject({
      code: "ENOENT",
      path: mistyped,
      suggestion: expected,
      message: `File not found: ${mistyped}. Did you mean ${expected}?`,
    });
    expect(isAgentlinkTmpArtifact(missing!.suggestion!)).toBe(true);
    expect(
      findMissingAgentlinkTmpArtifact(path.join(MISTYPED_ROOT, name)),
    ).toMatchObject({ suggestion: artifactDir });
    expect(() => assertNotMissingAgentlinkTmpArtifact(mistyped)).toThrow(
      "Did you mean",
    );
  });

  it.each(["agentlink-output-", "agentlink-results-", "agentlink-proposals-"])(
    "reports a missing %s artifact without a suggestion when none matches",
    (prefix) => {
      const missing = findMissingAgentlinkTmpArtifact(
        path.join(MISTYPED_ROOT, `${prefix}doesNotExist`, "file.txt"),
      );
      expect(missing).toBeDefined();
      expect(missing!.suggestion).toBeUndefined();
      expect(missing!.message).not.toContain("Did you mean");
    },
  );

  it("leaves existing lookalike paths to the normal approval", () => {
    const lookalike = path.join(otherDir, path.basename(artifactDir));
    fs.mkdirSync(lookalike);
    const file = path.join(lookalike, "output.txt");
    fs.writeFileSync(file, "private");
    const danglingLink = path.join(lookalike, "dangling");
    fs.symlinkSync(path.join(otherDir, "missing"), danglingLink);

    expect(findMissingAgentlinkTmpArtifact(file)).toBeUndefined();
    expect(findMissingAgentlinkTmpArtifact(danglingLink)).toBeUndefined();
  });

  it("ignores missing paths that are not shaped like an artifact", () => {
    for (const file of [
      "/missing/output.txt",
      "/missing/my-agentlink-output-abc/output.txt",
      "/missing/agentlink-output-/output.txt",
    ]) {
      expect(findMissingAgentlinkTmpArtifact(file)).toBeUndefined();
      expect(() => assertNotMissingAgentlinkTmpArtifact(file)).not.toThrow();
    }
  });
});

describe("isAgentlinkTmpArtifact", () => {
  it("recognizes terminal output files emitted under os.tmpdir", () => {
    const filePath = path.join(
      os.tmpdir(),
      "agentlink-output-abc123",
      "output.txt",
    );

    expect(isAgentlinkTmpArtifact(filePath)).toBe(true);
  });

  it("recognizes private run-scoped result artifacts under os.tmpdir", () => {
    const filePath = path.join(
      os.tmpdir(),
      `${AGENTLINK_RESULT_RUN_PREFIX}abc123`,
      "output.jsonl",
    );

    expect(isAgentlinkTmpArtifact(filePath)).toBe(true);
  });

  it("recognizes the AgentLink truncated-result root itself", () => {
    expect(isAgentlinkTmpArtifact("/tmp/agentlink-results")).toBe(true);
    expect(isAgentlinkTmpArtifact("/tmp/agentlink-results/")).toBe(true);
  });

  it.runIf(process.platform === "darwin")(
    "recognizes macOS /var and /private/var aliases for terminal output files",
    async () => {
      const varBase = "/var/folders/agentlink-test/T";
      vi.stubEnv("TMPDIR", varBase);
      vi.resetModules();
      try {
        const { isAgentlinkTmpArtifact } =
          await import("./agentlinkTmpArtifacts.js");
        const varPath = path.join(
          varBase,
          "agentlink-output-abc123",
          "output.txt",
        );
        const privateVarPath = `/private${varPath}`;

        expect(isAgentlinkTmpArtifact(varPath)).toBe(true);
        expect(isAgentlinkTmpArtifact(privateVarPath)).toBe(true);

        const resultPath = path.join(
          varBase,
          `${AGENTLINK_RESULT_RUN_PREFIX}abc123`,
          "output.jsonl",
        );
        expect(isAgentlinkTmpArtifact(resultPath)).toBe(true);
        expect(isAgentlinkTmpArtifact(`/private${resultPath}`)).toBe(true);
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    },
  );

  it("does not recognize unrelated temp files", () => {
    expect(isAgentlinkTmpArtifact("/tmp/not-agentlink-output/output.txt")).toBe(
      false,
    );
    expect(
      isAgentlinkTmpArtifact(
        path.join(os.tmpdir(), "agentlink-outputish", "output.txt"),
      ),
    ).toBe(false);
    expect(
      isAgentlinkTmpArtifact(
        path.join(os.tmpdir(), "agentlink-result-other", "output.jsonl"),
      ),
    ).toBe(false);
  });
});
