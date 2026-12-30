import { execFile } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const watchdog = pathToFileURL(
  path.join(import.meta.dirname, "stallWatchdog.ts"),
).href;

/** What a process that runs `body` under the watchdog writes to stderr. */
async function stderrOf(body: string) {
  const { stderr } = await run(process.execPath, [
    "--no-warnings",
    "--input-type=module",
    "--eval",
    `import { execFileSync } from "node:child_process";
     import { startStallWatchdog } from ${JSON.stringify(watchdog)};
     const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
     const watchdog = startStallWatchdog({ stallMs: 400 });
     // The worker is watching once it has had time to start.
     await wait(1500);
     ${body}
     await wait(1500);
     await watchdog.close();`,
  ]);
  return stderr;
}

describe("the stall watchdog", () => {
  it("says which function blocks the main thread, and when it ends", async () => {
    const stderr = await stderrOf(`
      function searchForever(until) { while (Date.now() < until); }
      searchForever(Date.now() + 3000);
    `);
    expect(stderr).toMatch(/Main thread blocked for [\d.]+ seconds, at:/u);
    expect(stderr).toContain("at searchForever (");
    expect(stderr).toMatch(/Main thread running again after/u);
  });

  it("reports a block in native code without a stack, and lets it finish", async () => {
    const stderr = await stderrOf(`
      execFileSync("sleep", ["5"]);
      process.stderr.write("finished\\n");
    `);
    expect(stderr).toContain("in native code or a system call");
    expect(stderr).toContain("finished");
  });

  it("says nothing about a process that is merely waiting", async () => {
    expect(await stderrOf("await wait(1500);")).not.toContain("blocked");
  });
});
