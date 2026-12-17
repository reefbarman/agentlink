import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

import { loadGlobalInstructionBlocks } from "./instructionDiscovery.js";

let home: string;

async function putGlobal(filename: string, content: string): Promise<void> {
  await mkdir(path.join(home, ".agentlink"), { recursive: true });
  await writeFile(path.join(home, ".agentlink", filename), content);
}

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "instruction-discovery-"));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe("global AgentLink instructions", () => {
  it("loads ~/.agentlink/AGENTS.md", async () => {
    await putGlobal("AGENTS.md", "GLOBAL AGENTS");

    await expect(
      loadGlobalInstructionBlocks({ homeDir: home }),
    ).resolves.toEqual([
      { source: "~/.agentlink/AGENTS.md", content: "GLOBAL AGENTS" },
    ]);
  });

  it("prefers ~/.agentlink/AGENTS.md over the legacy CLAUDE.md", async () => {
    await putGlobal("AGENTS.md", "GLOBAL AGENTS");
    await putGlobal("CLAUDE.md", "GLOBAL CLAUDE");

    await expect(
      loadGlobalInstructionBlocks({ homeDir: home }),
    ).resolves.toEqual([
      { source: "~/.agentlink/AGENTS.md", content: "GLOBAL AGENTS" },
    ]);
  });

  it("falls back to ~/.agentlink/CLAUDE.md when AGENTS.md is missing or empty", async () => {
    await putGlobal("CLAUDE.md", "GLOBAL CLAUDE");
    await expect(
      loadGlobalInstructionBlocks({ homeDir: home }),
    ).resolves.toEqual([
      { source: "~/.agentlink/CLAUDE.md", content: "GLOBAL CLAUDE" },
    ]);

    await putGlobal("AGENTS.md", "  \n");
    await expect(
      loadGlobalInstructionBlocks({ homeDir: home }),
    ).resolves.toEqual([
      { source: "~/.agentlink/CLAUDE.md", content: "GLOBAL CLAUDE" },
    ]);
  });
});
