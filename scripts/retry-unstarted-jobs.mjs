// Re-runs a workflow run whose only problem is that GitHub never gave some of
// its jobs a machine. Used by .github/workflows/retry-unstarted-jobs.yml.
//
//   GH_TOKEN=... GITHUB_REPOSITORY=owner/repo \
//     node scripts/retry-unstarted-jobs.mjs <run-id>
//
// macOS runners are scarce: a job that waits about 15 minutes without getting
// one is cancelled, which fails the run although nothing ran. A job that did
// start and failed is never retried here, so real failures stay visible.

import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Attempts per run, counting the first. Each can wait about 15 minutes. */
export const MAX_ATTEMPTS = 5;

const NEVER_STARTED = /not acquired by Runner/i;

/**
 * Decides whether to re-run. `jobs` are the latest attempt's jobs, each with
 * `annotations` (messages) when it was cancelled. `latestRunId` is the newest
 * run of the same workflow on the branch.
 */
export function retryDecision({ run, jobs, latestRunId }) {
  if (run.conclusion === "success") {
    return { retry: false, reason: "the run succeeded" };
  }
  if (run.run_attempt >= MAX_ATTEMPTS) {
    return {
      retry: false,
      reason: `gave up after ${run.run_attempt} attempts`,
    };
  }
  // A newer release run plans again from the current main, including anything
  // this one left unpublished. Re-running this one could publish an older
  // version after it.
  if (latestRunId !== run.id) {
    return { retry: false, reason: `run ${latestRunId} is newer` };
  }
  const unstarted = [];
  for (const job of jobs) {
    if (job.conclusion === "success" || job.conclusion === "skipped") continue;
    const neverStarted =
      job.conclusion === "cancelled" &&
      (job.steps ?? []).length === 0 &&
      (job.annotations ?? []).some((message) => NEVER_STARTED.test(message));
    if (!neverStarted) {
      return { retry: false, reason: `"${job.name}" ended ${job.conclusion}` };
    }
    unstarted.push(job.name);
  }
  if (unstarted.length === 0) {
    return { retry: false, reason: "no job was left without a runner" };
  }
  return {
    retry: true,
    reason: `no runner for ${unstarted.map((name) => `"${name}"`).join(", ")}`,
  };
}

function api(...args) {
  return JSON.parse(
    execFileSync("gh", ["api", ...args], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
}

function main() {
  const runId = process.argv[2];
  const repository = process.env.GITHUB_REPOSITORY;
  if (!/^\d+$/u.test(runId ?? "") || !repository) {
    throw new Error("usage: GITHUB_REPOSITORY=owner/repo ... <run-id>");
  }
  const actions = `repos/${repository}/actions`;
  const run = api(`${actions}/runs/${runId}`);
  const jobs = api(
    "--paginate",
    "--slurp",
    `${actions}/runs/${runId}/jobs?filter=latest&per_page=100`,
  )
    .flatMap((page) => page.jobs)
    .map((job) =>
      job.conclusion === "cancelled"
        ? {
            ...job,
            annotations: api(
              `repos/${repository}/check-runs/${job.id}/annotations`,
            ).map((annotation) => annotation.message),
          }
        : job,
    );
  const branch = encodeURIComponent(run.head_branch);
  const [latest] = api(
    `${actions}/workflows/${run.workflow_id}/runs?branch=${branch}&per_page=1`,
  ).workflow_runs;
  const decision = retryDecision({ run, jobs, latestRunId: latest?.id });
  console.log(
    `${decision.retry ? "Re-running" : "Not re-running"} ${run.name} ${runId} (attempt ${run.run_attempt}): ${decision.reason}.`,
  );
  if (decision.retry) {
    execFileSync(
      "gh",
      ["run", "rerun", runId, "--failed", "--repo", repository],
      { stdio: "inherit" },
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main();
}
