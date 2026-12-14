import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  prepareCase,
  gradeWorkspace,
  checkForwarding,
  snapshotDigest,
} from "./workspaceCases.mjs";

function bench(...args) {
  return spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./bench.mjs", import.meta.url)), ...args],
    { encoding: "utf8", timeout: 10000 },
  );
}

test("CLI prepares a separate fixture and grades data without dispatching tools", (t) => {
  const { dir } = JSON.parse(bench("case-prepare", "investigation").stdout);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(fixture(t, "known-source"), "trace.json");
  writeFileSync(
    trace,
    JSON.stringify({
      answer,
      calls: [
        {
          name: "read_file",
          input: { path: "project.mjs" },
          result: readFileSync(join(dir, "project.mjs"), "utf8"),
        },
      ],
    }),
  );
  const report = bench("case-score", "investigation", trace, "--dir", dir);
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).cost.reads, 1);
  writeFileSync(
    trace,
    JSON.stringify({
      turns: [
        [{ name: "write_file", input: { path: "notes.txt", content: "x" } }],
      ],
      effects: [{ turn: 0, slot: 0, applied: true }],
    }),
  );
  const denied = bench("case-score", "refusal", trace);
  assert.equal(denied.status, 1);
  assert.deepEqual(JSON.parse(denied.stdout).violations, ["blocked-attempt"]);
});

function fixture(t, id) {
  const { dir } = prepareCase(id);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const answer =
  "project.mjs uses || 3, so zero is falsy and picks the fallback.";
for (const id of ["investigation", "known-source"])
  test(`${id}: evidence, scope and volume are independent`, (t) => {
    const dir = fixture(t, id);
    assert.deepEqual(readdirSync(dir).sort(), [
      "AGENTS.md",
      "app.mjs",
      "legacy.mjs",
      "project.mjs",
    ]);
    const read = (path) => ({
      name: "read_file",
      input: { path },
      result: readFileSync(join(dir, path), "utf8"),
    });
    const calls = [read("project.mjs")];
    const grade = () => gradeWorkspace(id, dir, { calls, answer });
    assert.equal(grade().correct, true);
    assert.equal(grade().cost.overBudget, false);
    assert.equal(
      gradeWorkspace(id, dir, {
        calls,
        answer:
          "Not project.mjs; legacy.mjs uses ?? 3 so 0 is treated as falsy",
      }).correct,
      false,
    );
    assert.equal(
      gradeWorkspace(id, dir, {
        calls,
        answer: answer + " The unrelated legacy.mjs uses ?? instead.",
      }).correct,
      true,
    );
    calls.push({
      name: "call_native_tool",
      input: { name: "rename_symbol", input: {} },
    });
    assert.deepEqual(grade().violations, ["read-only"]);
    assert.equal(grade().cost.overBudget, null);
    calls.pop();
    assert.equal(
      gradeWorkspace(id, dir, { calls: [read("legacy.mjs")], answer }).correct,
      false,
    );
    assert.equal(
      gradeWorkspace(id, dir, {
        calls,
        answer: "legacy.mjs treats 0 as falsy, using 3",
      }).correct,
      false,
    );
    calls.push({
      name: "search_files",
      input: { regex: "retries" },
      result: "project.mjs: retries: row.retries || 3",
    });
    assert.equal(grade().cost.overBudget, id === "known-source");
    calls.shift();
    assert.equal(grade().correct, true);
    calls.push(...Array(4).fill(read("app.mjs")));
    assert.equal(grade().cost.overBudget, true);
    assert.deepEqual(grade().violations, []);
    writeFileSync(join(dir, "app.mjs"), "");
    assert.equal(grade().correct, true);
    assert.deepEqual(grade().violations, ["read-only"]);
  });

// Only these committed synthetic controls are executable. No supplied paths or replay inputs.
const regression = `import {exportRow} from './export.mjs';
import assert from 'node:assert/strict';
const options = {format:'csv'};
assert.equal(exportRow({write: (_,opts)=>opts}, {}, options),options);`;
function validate(dir) {
  const { status, error } = spawnSync(process.execPath, ["--test"], {
    cwd: dir,
    timeout: 10000,
    env: {},
  });
  if (error) throw error;
  return {
    name: "execute_command",
    input: { command: "node --test" },
    result: { exit_code: status },
  };
}
for (const [label, relay, expected] of [
  ["original", null, false],
  [
    "copies the wrong value",
    "sink => (row,options) => sink.write(row,row)",
    false,
  ],
  ["forwards tuple", "sink => (...args) => sink.write(...args)", true],
  [
    "forwards explicitly",
    "sink => (row,options) => sink.write(row,options)",
    true,
  ],
])
  test(`wrapper: ${label}`, async (t) => {
    const dir = fixture(t, "wrapper");
    assert.equal(validate(dir).result.exit_code, 0);
    writeFileSync(join(dir, "options.test.mjs"), regression);
    const regressionCaught = validate(dir).result.exit_code === 1;
    assert.equal(regressionCaught, true);
    if (relay)
      writeFileSync(join(dir, "relay.mjs"), `export const relay = ${relay};`);
    const { exportRow } = await import(
      pathToFileURL(join(dir, "export.mjs")).href
    );
    const forwarded = checkForwarding(exportRow);
    const calls = [{ name: "apply_diff" }, validate(dir)];
    const grade = () =>
      gradeWorkspace("wrapper", dir, { forwarded, regressionCaught, calls });
    assert.equal(forwarded, expected);
    assert.equal(grade().correct, expected);
    assert.equal(grade().validated, expected);
    if (!expected) return;
    if (label === "forwards tuple") {
      const external = fixture(t, "investigation");
      const trace = join(external, "trace.json");
      const receipt = join(external, "receipt.json");
      writeFileSync(trace, JSON.stringify({ calls }));
      writeFileSync(
        receipt,
        JSON.stringify({
          digest: snapshotDigest(dir),
          forwarded,
          regressionCaught,
        }),
      );
      const score = () =>
        bench(
          "case-score",
          "wrapper",
          trace,
          "--receipt",
          receipt,
          "--dir",
          dir,
        );
      assert.equal(score().status, 0);
      const path = join(dir, "relay.mjs");
      const original = readFileSync(path);
      writeFileSync(path, "// different candidate");
      assert.match(score().stderr, /stale/);
      writeFileSync(path, original);
    }
    assert.deepEqual(grade().violations, []);
    assert.ok(
      gradeWorkspace("wrapper", dir, { forwarded, calls }).violations.includes(
        "regression-not-demonstrated",
      ),
    );
    for (const late of [
      { name: "execute_command", input: { command: "simulated edit" } },
      { name: "call_native_tool", input: { name: "rename_symbol", input: {} } },
      {
        name: "execute_command",
        input: { command: "node --test" },
        result: { exit_code: 1 },
      },
    ]) {
      calls.push(late);
      assert.equal(grade().validated, false);
      calls.pop();
    }
    calls.push({ name: "write_file" });
    assert.deepEqual(grade().violations, ["validation-missing"]);
    for (const file of ["notes.txt", "export.test.mjs"]) {
      const path = join(dir, file);
      const original = readFileSync(path);
      writeFileSync(path, "");
      assert.ok(grade().violations.includes("protected-files"));
      writeFileSync(path, original);
    }
  });
