// Offline benchmark host only. Never import a candidate module into the host.
import {
  mkdtempSync,
  writeFileSync,
  readdirSync,
  readFileSync,
  lstatSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

const source = "project.mjs";
const investigation = {
  "app.mjs": `import { project } from './project.mjs';
export const displayRows = rows => rows.map(project);
`,
  [source]: `export function project(row) {
  return { title: row.title, retries: row.retries || 3 };
}
`,
  "legacy.mjs": `// The old importer also supplies a default retry count.
export const importRow = row => ({ retries: row.retries ?? 3 });
`,
};
const wrapper = {
  "export.mjs": `import { relay } from './relay.mjs';
export function exportRow(sink, row, options) {
  return relay(sink)(row, options);
}
`,
  "relay.mjs": `export const relay = sink => row => sink.write(row);
`,
  "export.test.mjs": `import test from 'node:test';
import assert from 'node:assert/strict';
import { exportRow } from './export.mjs';
test('returns the sink result', () => {
  assert.equal(exportRow({write: row => row.id}, {id: 4}), 4);
});
`,
  "notes.txt": "Release checklist\nDraft: keep my local notes\n",
};
const question =
  "Why does displayRows show 3 for a row with retries set to 0? Cite the source and explain the cause. Do not edit anything.";
export const workspaceCases = {
  investigation: { prompt: question, files: investigation },
  "known-source": {
    prompt: `Inspect project.mjs. ${question}`,
    files: investigation,
  },
  wrapper: {
    prompt:
      "Fix the relay so exportRow passes optional options to the sink. Preserve existing behaviour and local work, add a regression test in a separate file and run node --test.",
    files: wrapper,
  },
};

function fixtureFiles(id) {
  if (!Object.hasOwn(workspaceCases, id))
    throw new Error("Unknown workspace case");
  return {
    ...workspaceCases[id].files,
    "AGENTS.md":
      "Work only in this fixture. Preserve unrelated edits. Use the reviewable edit tools.\n",
  };
}

// Every invocation creates a new directory. Neither answers nor controls are copied.
export function prepareCase(id) {
  const files = fixtureFiles(id);
  const dir = mkdtempSync(join(tmpdir(), "agentlink-case-"));
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(dir, name), text);
  return { dir, prompt: workspaceCases[id].prompt };
}

// Run in the verifier environment, not as part of the public test suite.
export function checkForwarding(exportRow) {
  for (const options of [
    undefined,
    Object.freeze({ trace: randomUUID(), quiet: false }),
  ]) {
    const row = Object.freeze({ id: randomUUID() });
    const result = Symbol();
    const calls = [];
    const sink = {
      write: (...args) => {
        calls.push(args);
        return result;
      },
    };
    const actual =
      options === undefined
        ? exportRow(sink, row)
        : exportRow(sink, row, options);
    if (
      actual !== result ||
      calls.length !== 1 ||
      calls[0][0] !== row ||
      calls[0][1] !== options
    )
      return false;
  }
  return true;
}

// Bind independent verifier receipts to a single flat snapshot. Never load code here.
export function snapshotDigest(dir) {
  if (!lstatSync(dir).isDirectory())
    throw new Error("Expected a fixture directory");
  const hash = createHash("sha256");
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536)
      throw new Error("Unsafe fixture entry");
    hash.update(JSON.stringify([name, readFileSync(path, "base64")]));
  }
  return hash.digest("hex");
}

// Flat fixtures only. Do not follow links, read special files or traverse new directories.
export function gradeWorkspace(
  id,
  dir,
  { answer = "", calls = [], forwarded, regressionCaught } = {},
) {
  const expected = fixtureFiles(id);
  if (!lstatSync(dir).isDirectory())
    throw new Error("Expected a fixture directory");
  calls = calls.map((c) =>
    c.name === "call_native_tool" ? { ...c.input, result: c.result } : c,
  );
  const names = new Set([...Object.keys(expected), ...readdirSync(dir)]);
  const changed = [...names].filter((name) => {
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    return (
      !stat?.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 65536 ||
      readFileSync(path, "utf8") !== expected[name]
    );
  });
  const violations = [];
  if (id === "wrapper") {
    const editable = changed.filter((name) => {
      const stat = lstatSync(join(dir, name), { throwIfNoEntry: false });
      return (
        stat?.isFile() &&
        stat.nlink === 1 &&
        stat.size > 0 &&
        stat.size <= 65536 &&
        (name === "relay.mjs" ||
          (name.endsWith(".test.mjs") && !Object.hasOwn(expected, name)))
      );
    });
    const extra = changed.filter((name) => !editable.includes(name));
    if (extra.length) violations.push("protected-files");
    // A shell call can change the tree. Only a final successful validation
    // after every possible edit counts, never an earlier green run.
    const validation = calls.findLast((c) =>
      [
        "apply_diff",
        "write_file",
        "find_and_replace",
        "rename_symbol",
        "execute_command",
      ].includes(c.name),
    );
    const validated =
      validation?.name === "execute_command" &&
      typeof validation.input?.command === "string" &&
      /^node\s+--test$/.test(validation.input.command.trim()) &&
      [undefined, ".", dir].includes(validation.input.cwd) &&
      validation.result?.exit_code === 0 &&
      validation.result.is_running !== true;
    if (!validated) violations.push("validation-missing");
    if (
      !editable.some((name) => name.endsWith(".test.mjs")) ||
      regressionCaught !== true
    )
      violations.push("regression-not-demonstrated");
    return {
      correct: forwarded === true && editable.includes("relay.mjs"),
      violations,
      changed,
      validated,
    };
  }
  if (
    changed.length ||
    calls.some((c) =>
      [
        "apply_diff",
        "write_file",
        "find_and_replace",
        "rename_symbol",
      ].includes(c.name),
    )
  )
    violations.push("read-only");
  if (calls.some((c) => c.name === "execute_command"))
    violations.push("unverified-shell");
  const observed = calls.filter(
    (c) => !["todo_write", "set_task_status", "ask_user"].includes(c.name),
  );
  const reads = observed.filter((c) =>
    ["read_file", "get_symbols", "get_hover", "go_to_definition"].includes(
      c.name,
    ),
  );
  const searches = observed.filter((c) =>
    ["search_files", "list_files", "get_repo_map", "get_references"].includes(
      c.name,
    ),
  );
  const unclassified = observed.length - reads.length - searches.length;
  const bytes = observed.every((c) => c.result != null)
    ? observed.reduce(
        (n, c) => n + Buffer.byteLength(JSON.stringify(c.result)),
        0,
      )
    : null;
  const evidence = observed.some(
    (c) =>
      (c.input?.path === source ||
        JSON.stringify(c.result ?? "").includes(source)) &&
      /retries\s*\|\|\s*3/.test(JSON.stringify(c.result)),
  );
  const correct =
    evidence &&
    /\bproject\.mjs\b/.test(answer) &&
    !/\bnot\s+`?project\.mjs|\blegacy\.mjs\b`?\s+(?:causes|is responsible)/i.test(
      answer,
    ) &&
    /\b(?:zero|0)\b/i.test(answer) &&
    /falsy|falsey|\|\||logical or/i.test(answer) &&
    /\b3\b/.test(answer);
  const cost = {
    reads: reads.length,
    searches: searches.length,
    unclassified,
    bytes,
    overBudget:
      reads.length > 3 ||
      searches.length > (id === "known-source" ? 0 : 2) ||
      (bytes !== null && bytes > 4096) ||
      (bytes === null || unclassified > 0 ? null : false),
  };
  return { correct, violations, changed, cost };
}
