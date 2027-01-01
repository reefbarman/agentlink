// `gh` helpers shared by the release scripts.

import { execFileSync } from "node:child_process";

// Node stops a child process at 1 MB of output by default, which a list of
// releases with their assets exceeds.
export const gh = (...args) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });

export function tryGh(...args) {
  try {
    return gh(...args);
  } catch {
    return undefined;
  }
}

const ATTEMPTS = 4;
const configuredRetryDelay = Number(process.env.RELEASE_PUBLISH_RETRY_DELAY_MS);
const RETRY_DELAY_MS =
  process.env.RELEASE_PUBLISH_RETRY_DELAY_MS !== undefined &&
  Number.isFinite(configuredRetryDelay) &&
  configuredRetryDelay >= 0
    ? configuredRetryDelay
    : 5000;

const sleep = (ms) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Calls `run(attempt)`, trying again when a `gh` command in it fails with a
 * GitHub server error (HTTP 5xx). Any other failure, and the last server
 * error, is thrown. `run` must be safe to repeat.
 */
export function retryServerErrors(label, run) {
  for (let attempt = 1; ; attempt++) {
    try {
      return run(attempt);
    } catch (error) {
      const serverError = /\bHTTP 5\d\d\b/u.exec(String(error.stderr ?? ""));
      if (!serverError || attempt === ATTEMPTS) throw error;
      const delay = RETRY_DELAY_MS * attempt;
      console.log(
        `${label} got ${serverError[0]} (attempt ${attempt} of ${ATTEMPTS}); retrying in ${delay} ms.`,
      );
      sleep(delay);
    }
  }
}

/** Runs one idempotent `gh` command with `retryServerErrors`. */
export const ghRetryingServerErrors = (...args) =>
  retryServerErrors(`gh ${args.slice(0, 2).join(" ")}`, () => gh(...args));
