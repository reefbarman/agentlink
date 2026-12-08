import {
  consumeChanges,
  findMissingChangeFiles,
  readChanges,
  renderChangeNote,
} from "./release-changes.mjs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";

function withChanges(files, run) {
  const root = mkdtempSync(path.join(os.tmpdir(), "release-changes-"));
  try {
    const dir = path.join(root, ".release/changes");
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(path.join(dir, name), text);
    }
    run(root, dir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("reads every change file except the README and rejects bad ones", () => {
  withChanges(
    {
      "README.md": "# How to write these\n",
      "b.md": "---\ncli: patch\n---\n\nFix B.\n",
      "a.md": "---\nvscode: minor\ndesktop: minor\n---\n\nAdd A.\n",
      "notes.txt": "ignored",
    },
    (root, dir) => {
      const changes = readChanges(root);
      assert.deepEqual(
        changes.map((change) => change.file),
        [".release/changes/a.md", ".release/changes/b.md"],
      );
      assert.deepEqual(changes[0].units, { vscode: "minor", desktop: "minor" });
      writeFileSync(path.join(dir, "c.md"), "---\nweb: minor\n---\n\nX.\n");
      assert.throws(() => readChanges(root), /c\.md: unknown unit "web"/u);
    },
  );
});

test("renders a change as a changelog bullet and marks breaking units", () => {
  const change = {
    units: { vscode: "minor", sdk: "breaking" },
    body: "First line.\n\nSecond paragraph.",
  };
  assert.equal(
    renderChangeNote(change, "vscode"),
    "- First line.\n\n  Second paragraph.",
  );
  assert.equal(
    renderChangeNote(change, "sdk"),
    "- **Breaking:** First line.\n\n  Second paragraph.",
  );
  assert.equal(
    renderChangeNote(
      { units: { cli: "patch" }, body: "- One.\n- Two." },
      "cli",
    ),
    "- One.\n- Two.",
  );
});

test("consumes only the units that released", () => {
  withChanges(
    {
      "both.md": "---\nvscode: minor\ncli: patch\n---\n\nBoth.\n",
      "vscode.md": "---\nvscode: patch\n---\n\nVS Code only.\n",
      "sdk.md": "---\nsdk: minor\n---\n\nSDK only.\n",
    },
    (root, dir) => {
      consumeChanges(readChanges(root), ["vscode", "sdk"], root);
      assert.equal(existsSync(path.join(dir, "vscode.md")), false);
      assert.equal(existsSync(path.join(dir, "sdk.md")), false);
      assert.equal(
        readFileSync(path.join(dir, "both.md"), "utf8"),
        "---\ncli: patch\n---\n\nBoth.\n",
        "the held CLI keeps its note for its own release",
      );
    },
  );
});

test("flags feat and fix commits that ship code without a change file", () => {
  const commit = (subject, files, extra = {}) => ({
    sha: subject,
    subject,
    body: "",
    files,
    changeFiles: [],
    ...extra,
  });
  const missing = findMissingChangeFiles([
    commit("feat(chat): add X", ["src/agent/x.ts"]),
    commit("fix!: break Y", ["apps/cli/src/y.ts"]),
    commit("fix: with note", ["src/a.ts", ".release/changes/a.md"], {
      changeFiles: [".release/changes/a.md"],
    }),
    commit("fix: internal", ["src/a.ts"], {
      body: "Details.\n\nRelease-note: none",
    }),
    commit("fix(evals): script only", ["scripts/eval.mjs"]),
    commit("fix: test only", ["src/a.test.ts"]),
    commit("chore: tidy", ["src/a.ts"]),
    commit("docs: guide", ["README.md"]),
  ]);
  assert.deepEqual(
    missing.map((entry) => entry.subject),
    ["feat(chat): add X", "fix!: break Y"],
  );
});
