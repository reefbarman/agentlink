import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MAX_CONDENSE_DEBUG_DUMPS,
  pruneCondenseDebugDumps,
  truncateDebugText,
} from "./condenseDebugArtifacts.js";

describe("truncateDebugText", () => {
  it("returns short text unchanged", () => {
    expect(truncateDebugText("hello", 100)).toBe("hello");
  });

  it("keeps the head and tail of long text and reports the omission", () => {
    const text = "H".repeat(500) + "M".repeat(1_000) + "T".repeat(500);
    const result = truncateDebugText(text, 400);

    expect(result.startsWith("H".repeat(300))).toBe(true);
    expect(result.endsWith("T".repeat(100))).toBe(true);
    expect(result).toContain("[1,600 characters omitted]");
    expect(result).not.toContain("M");
  });
});

describe("pruneCondenseDebugDumps", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-condense-prune-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function makeDump(name: string, mtimeSeconds: number): void {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "transcript.md"), name);
    fs.utimesSync(dir, mtimeSeconds, mtimeSeconds);
  }

  it("keeps only the newest dumps by modification time", () => {
    for (let i = 0; i < 5; i++) {
      makeDump(`dump-${i}`, 1_000 + i);
    }
    fs.writeFileSync(path.join(root, "stray.txt"), "not a dump");

    const result = pruneCondenseDebugDumps(root, 2);

    expect(result.errors).toEqual([]);
    expect(result.removed.sort()).toEqual(["dump-0", "dump-1", "dump-2"]);
    expect(fs.readdirSync(root).sort()).toEqual([
      "dump-3",
      "dump-4",
      "stray.txt",
    ]);
  });

  it("removes nothing when at or under the default limit", () => {
    for (let i = 0; i < MAX_CONDENSE_DEBUG_DUMPS; i++) {
      makeDump(`dump-${i}`, 1_000 + i);
    }

    expect(pruneCondenseDebugDumps(root).removed).toEqual([]);
    expect(fs.readdirSync(root)).toHaveLength(MAX_CONDENSE_DEBUG_DUMPS);
  });

  it("reports a missing root instead of throwing", () => {
    const result = pruneCondenseDebugDumps(path.join(root, "missing"));
    expect(result.removed).toEqual([]);
    expect(result.errors).toHaveLength(1);
  });
});
