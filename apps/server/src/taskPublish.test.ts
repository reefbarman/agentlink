import { describe, expect, it } from "vitest";

import { pullRequestBody, pullRequestTitle } from "./taskPublish.js";
import type { TaskRun } from "./taskStore.js";

const HEAD = "c".repeat(40);
const task: TaskRun = {
  id: "cc50b5a79ea3",
  projectId: "task-cc50b5a79ea3",
  repository: "https://github.com/reefbarman/agentlink",
  objective:
    "Fix a false rejection in src/util/interactiveValidator.ts. Work only in that file and its test, and do not publish.",
  branch: "agentlink/fix-cc50b5a79ea3",
  workspace: "/srv/projects/.tasks/cc50b5a79ea3/agentlink",
  state: "ready",
  attempts: 1,
  headCommit: HEAD,
  summary: "The build ran out of memory, so I changed nothing.",
  followUps: [{ instructions: "Now update the docs.", at: 1 }],
  evidence: [
    {
      kind: "validation",
      commit: HEAD,
      at: 1,
      passed: true,
      commands: [
        {
          command: "npm test",
          exitCode: 0,
          timedOut: false,
          durationMs: 1_500,
          outputTail: "",
        },
      ],
    },
    {
      kind: "review",
      commit: HEAD,
      at: 2,
      model: "claude/sonnet",
      sessionId: "r1",
      verdict: "approve",
      findings: [],
    },
  ],
  effects: [],
  createdAt: 0,
  updatedAt: 0,
};

const MESSAGE = `fix(tools): allow git revert without committing

\`git revert --no-commit\` was refused as interactive,
although it never opens an editor.

- Accept \`--no-commit\` and \`-n\`,
  also when combined.
- Thanks @someone <!-- hidden

\`\`\`sh
git revert -n HEAD
git status
\`\`\`

Co-authored-by: Tristan <tristan@example.com>`;

describe("the pull request's text", () => {
  it("comes from the commit, not the instructions or the chat's last message", () => {
    expect(pullRequestTitle(task, [MESSAGE])).toBe(
      "fix(tools): allow git revert without committing",
    );
    const body = pullRequestBody(task, [MESSAGE]);
    expect(body)
      .toBe(`\`git revert --no-commit\` was refused as interactive, although it never opens an editor.

- Accept \`--no-commit\` and \`-n\`, also when combined.
- Thanks @\u200bsomeone &lt;!-- hidden

\`\`\`sh
git revert -n HEAD
git status
\`\`\`

### Checks

- \`npm test\`: passed (1.5 s)

### Review

Approved by \`claude/sonnet\`.

---
Opened by AgentLink Assistant for task \`cc50b5a79ea3\` at \`${HEAD.slice(0, 12)}\`. The checks above ran on that exact commit.`);
  });

  it("keeps the first commit's title and lists the fixes after it", () => {
    const messages = [MESSAGE, "test: cover -n\n\nWhy it matters."];
    expect(pullRequestTitle(task, messages)).toBe(
      "fix(tools): allow git revert without committing",
    );
    const body = pullRequestBody(task, messages);
    expect(body).toContain(
      "### Commits\n\n- fix(tools): allow git revert without committing\n- test: cover -n\n",
    );
    expect(body).not.toContain("Why it matters");
  });

  it("keeps the answers when the final commit was not reviewed", () => {
    const body = pullRequestBody(
      {
        ...task,
        evidence: [],
        suggestionAnswers: [
          {
            review: "r0",
            finding: { severity: "suggestion", reason: "Name it." },
            fixed: true,
          },
        ],
      },
      [MESSAGE],
    );
    expect(body).toContain("Not reviewed");
    expect(body).toContain("- **Fixed:** Name it.");
  });

  it("says what became of each suggestion", () => {
    const finding = { severity: "suggestion" as const, file: "a.ts", line: 3 };
    const body = pullRequestBody(
      {
        ...task,
        suggestionAnswers: [
          {
            review: "r0",
            finding: { ...finding, reason: "Name it." },
            fixed: true,
            note: "Named, thanks @someone",
          },
          {
            review: "r0",
            finding: { ...finding, reason: "Rewrite it." },
            fixed: false,
            note: "Out of scope",
          },
        ],
        evidence: task.evidence.map((entry) =>
          entry.kind === "review"
            ? { ...entry, findings: [{ ...finding, reason: "New one." }] }
            : entry,
        ),
      },
      [MESSAGE],
    );
    expect(body).toContain(
      "- **Fixed:** a.ts:3: Name it. (Implementer: Named, thanks @\u200bsomeone)\n- **Not done:** a.ts:3: Rewrite it. (Implementer: Out of scope)",
    );
    expect(body).toContain(
      "Not acted on, for you to judge:\n\n- [suggestion] a.ts:3: New one.",
    );
  });

  it("never falls back to the instructions without a message", () => {
    expect(pullRequestTitle(task, [""])).toBe("AgentLink task cc50b5a79ea3");
    expect(pullRequestTitle(task, ["", "test: cover -n"])).toBe(
      "test: cover -n",
    );
    expect(pullRequestBody(task, [""])).toMatch(/^### Checks/u);
  });
});
