import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  readApprovedProposal,
  resetApprovedProposalsForTests,
  saveApprovedProposal,
} from "./approvedProposalArtifacts.js";
import { isAgentlinkTmpArtifact } from "./agentlinkTmpArtifacts.js";

describe("approvedProposalArtifacts", () => {
  const created: string[] = [];
  afterEach(() => {
    for (const file of created.splice(0)) {
      fs.rmSync(path.dirname(file), { recursive: true, force: true });
    }
    resetApprovedProposalsForTests();
  });

  const target = path.join(os.tmpdir(), "workspace", "src", "manager.js");

  it("round-trips a recorded proposal for its target file", async () => {
    const artifact = await saveApprovedProposal(target, "approved\n");
    created.push(artifact!);
    expect(isAgentlinkTmpArtifact(fs.realpathSync(artifact!))).toBe(true);
    await expect(readApprovedProposal(artifact!, target)).resolves.toEqual({
      ok: true,
      content: "approved\n",
    });
  });

  it("refuses unknown files, other targets and edited artifacts", async () => {
    const artifact = await saveApprovedProposal(target, "approved\n");
    created.push(artifact!);

    await expect(
      readApprovedProposal(`${artifact}.copy`, target),
    ).resolves.toMatchObject({ ok: false, reason: "restore_file_unknown" });
    await expect(
      readApprovedProposal(artifact!, `${target}.other`),
    ).resolves.toMatchObject({
      ok: false,
      reason: "restore_file_target_mismatch",
    });

    fs.writeFileSync(artifact!, "tampered\n");
    await expect(
      readApprovedProposal(artifact!, target),
    ).resolves.toMatchObject({ ok: false, reason: "restore_file_changed" });
  });
});
