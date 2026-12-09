import {
  buildDeterministicFallbackSummary,
  CONDENSE_SUMMARY_SECTIONS,
  extractCondenseResumeAnchor,
  renderDeterministicSections,
} from "./condensePrompt.js";
import { describe, expect, it } from "vitest";

describe("extractCondenseResumeAnchor", () => {
  it("uses the latest user message and pending task", () => {
    expect(
      extractCondenseResumeAnchor({
        userMessages: ["Investigate the issue", "Apply the fix"],
        pendingTasks: ["Inspect logs", "Run validation"],
      }),
    ).toEqual({
      latestUserMessage: "Apply the fix",
      currentTask: "Run validation",
    });
  });

  it("uses the existing unknown fallback for empty inputs", () => {
    expect(
      extractCondenseResumeAnchor({ userMessages: [], pendingTasks: [] }),
    ).toEqual({
      latestUserMessage: "Unknown from transcript",
      currentTask: "Unknown from transcript",
    });
  });
});

describe("renderDeterministicSections", () => {
  it("renders the complete populated resume context", () => {
    expect(
      renderDeterministicSections({
        userMessages: ["Investigate the issue", "Apply the fix"],
        pendingTasks: ["Run validation"],
        resumeAnchor: {
          latestUserMessage: "Apply the fix",
          currentTask: "Run validation",
        },
        preservedContext: {
          toolNames: ["read_file", "execute_command"],
          mcpServerNames: ["linear"],
          activeSkills: ["conventional-commits"],
          todos: [
            {
              id: "inspect",
              content: "Inspect the failure",
              activeForm: "Inspecting the failure",
              status: "completed",
            },
            {
              id: "validate",
              content: "Run validation",
              activeForm: "Running validation",
              status: "in_progress",
            },
          ],
        },
      }),
    ).toBe(`<system-reminder>
## Resume Anchor (deterministic)
- Latest user message: "Apply the fix"
- Continue from this task: "Run validation"

## Canonical User Messages (deterministic)
1. "Investigate the issue"
2. "Apply the fix"

## Pending Tasks (deterministic heuristic)
- Run validation

## Session Transcript Recall
The full current-session transcript, including original messages retired by condensing, is searchable with \`search_session_history\`. Use it to recover exact historical evidence before relying on memory or re-deriving prior work.

### Retired-window recall anchors (deterministic, bounded)
- None extracted

## Preserved Runtime Context (reattached outside transcript)
### Available tool names
- read_file
- execute_command

### MCP servers with exposed tools
- linear

### Active loaded skills
- conventional-commits

### Current structured TODO state (authoritative)
Treat this exact list as the authoritative task-tracking starting point. Preserve every item and completed progress, then reconcile statuses against the checkpoint summary and current workspace before continuing. Repair stale statuses with \`todo_write\`; do not redo completed work merely because an item still says pending or in_progress. When calling \`todo_write\`, include the complete list because that tool replaces all prior TODO state.
<todo-state>
[
  {
    "id": "inspect",
    "content": "Inspect the failure",
    "activeForm": "Inspecting the failure",
    "status": "completed"
  },
  {
    "id": "validate",
    "content": "Run validation",
    "activeForm": "Running validation",
    "status": "in_progress"
  }
]
</todo-state>
</system-reminder>`);
  });

  it("renders the existing empty-value markers", () => {
    expect(
      renderDeterministicSections({
        userMessages: [],
        pendingTasks: [],
        resumeAnchor: {
          latestUserMessage: "Unknown from transcript",
          currentTask: "Unknown from transcript",
        },
      }),
    ).toBe(`<system-reminder>
## Resume Anchor (deterministic)
- Latest user message: "Unknown from transcript"
- Continue from this task: "Unknown from transcript"

## Canonical User Messages (deterministic)
1. None

## Pending Tasks (deterministic heuristic)
- None explicitly identified

## Session Transcript Recall
The full current-session transcript, including original messages retired by condensing, is searchable with \`search_session_history\`. Use it to recover exact historical evidence before relying on memory or re-deriving prior work.

### Retired-window recall anchors (deterministic, bounded)
- None extracted

## Preserved Runtime Context (reattached outside transcript)
### Available tool names
- Unknown

### MCP servers with exposed tools
- None

### Active loaded skills
- None

### Current structured TODO state (authoritative)
Not captured for this checkpoint.
</system-reminder>`);
  });
});

describe("buildDeterministicFallbackSummary", () => {
  it("uses the fixed checkpoint sections with quoted user messages", () => {
    expect(
      buildDeterministicFallbackSummary({
        userMessages: ["Investigate the issue", "Apply the fix"],
        pendingTasks: ["Run validation"],
        resumeAnchor: {
          latestUserMessage: "Apply the fix",
          currentTask: "Run validation",
        },
      }),
    ).toBe(`### Objective
Continue the active work captured in the latest user message and pending task anchor. User messages in this window:
- "Investigate the issue"
- "Apply the fix"

### User Directives
Unknown from transcript; rely on the canonical user messages above.

### Important Details
Unknown from transcript.

### Work State
- Completed: Unknown from transcript.
- Active: "Run validation"
- Blocked: Unknown from transcript.

### Pending Next Steps
- Run validation

### Relevant Files
Unknown from transcript.`);
  });

  it("emits every fixed section in order", () => {
    const output = buildDeterministicFallbackSummary({
      userMessages: ["Go"],
      pendingTasks: [],
      resumeAnchor: { latestUserMessage: "Go", currentTask: "Go" },
      priorSummary: "Earlier checkpoint text",
    });
    const headings = [...output.matchAll(/^### (.+)$/gm)].map((m) => m[1]);
    expect(headings).toEqual([...CONDENSE_SUMMARY_SECTIONS]);
    expect(output).toContain("Earlier checkpoint text");
  });

  it("preserves fallback markers for empty lists", () => {
    const output = buildDeterministicFallbackSummary({
      userMessages: [],
      pendingTasks: [],
      resumeAnchor: {
        latestUserMessage: "Unknown from transcript",
        currentTask: "Unknown from transcript",
      },
    });

    expect(output).toContain("User messages in this window:\n- None");
    expect(output).toContain(
      "### Pending Next Steps\n- None explicitly identified",
    );
  });
});
