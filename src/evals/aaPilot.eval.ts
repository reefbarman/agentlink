import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { runLivePilot } from "./aaCampaign.js";
import { makeProbeClient } from "./evalModelClient.js";

it.runIf(process.env.AGENTLINK_AA_LIVE === "confirm-48")(
  "runs the bounded shipping A/A pilot once",
  { retry: 0, timeout: 1800000 },
  async () => {
    const token = process.env.AGENTLINK_EVAL_API_KEY;
    const account = process.env.AGENTLINK_EVAL_CODEX_ACCOUNT_ID;
    delete process.env.AGENTLINK_EVAL_API_KEY;
    delete process.env.AGENTLINK_EVAL_CODEX_ACCOUNT_ID;
    delete process.env.AGENTLINK_AA_LIVE;
    if (!token || !homedir().includes("agentlink-test-home-"))
      throw new Error("Missing Codex login or isolated home");
    const proposal = JSON.parse(
      readFileSync("scripts/model-bench/aa.proposed.json", "utf8"),
    );
    const run = await runLivePilot(
      proposal,
      mkdtempSync(join(homedir(), "synthetic-")),
      "telemetry-reports/aa-live",
      () => makeProbeClient(token, account),
    );
    console.log(
      run.dir,
      run.requests,
      "requests",
      run.stopReason ?? "complete",
    );
    let eligible = true;
    for (const suite of ["routing", "todos"]) {
      const result = spawnSync(
        process.execPath,
        [
          "scripts/model-bench/bench.mjs",
          "compare-probes",
          run.files[`A1/${suite}`]!,
          run.files[`A2/${suite}`]!,
        ],
        { encoding: "utf8" },
      );
      writeFileSync(join(run.dir, `${suite}.json`), result.stdout);
      if (result.status !== 0) eligible = false;
    }
    if (run.stopReason || !eligible)
      throw new Error("Pilot stopped or ineligible; review reports");
  },
);
