import {
  MAX_HOST_TERMINAL_TASKS_FILE_BYTES,
  composeHostTerminalTaskCommand,
  createHostTerminalTasksRevision,
  parseHostTerminalTasks,
  pinnedHostTerminalTasks,
  quoteHostShellArgument,
} from "./hostTerminalTasks.js";
import { describe, expect, it } from "vitest";

import { Buffer } from "node:buffer";
import { MAX_TERMINAL_INPUT_BYTES } from "@agentlink/protocol/terminal-surface";

describe("hostTerminalTasks", () => {
  it("rejects commands containing terminal control keys", () => {
    const parse = (command: string) =>
      parseHostTerminalTasks(
        JSON.stringify({ tasks: [{ label: "Test", command }] }),
      );
    for (const key of ["\u0010", "\t", "\r", "\u001b", "\u007f"]) {
      expect(parse(`npm test${key}`)).toEqual({
        tasks: [],
        errors: ["Task 1 has a tab or control character in its command"],
      });
    }
    expect(parse("npm run build\nnpm test").tasks).toHaveLength(1);
  });

  it("parses valid tasks and skips invalid entries", () => {
    expect(
      parseHostTerminalTasks(
        JSON.stringify({
          tasks: [
            { label: "Build", command: "npm run build" },
            { label: "Tests", command: "npm test", cwd: "packages/app" },
            { label: "", command: "false" },
          ],
        }),
      ),
    ).toEqual({
      tasks: [
        { id: "task-0", label: "Build", command: "npm run build" },
        {
          id: "task-1",
          label: "Tests",
          command: "npm test",
          cwd: "packages/app",
        },
      ],
      errors: ["Task 3 has an invalid label"],
    });
  });

  it("keeps a task runnable when its icon or pinned value is invalid", () => {
    expect(
      parseHostTerminalTasks(
        JSON.stringify({
          tasks: [
            { label: "Play", command: "dev", icon: "play", pinned: true },
            { label: "Bad", command: "bad", icon: 'x" onload', pinned: "yes" },
            { label: "Menu", command: "menu", pinned: false },
          ],
        }),
      ),
    ).toEqual({
      tasks: [
        {
          id: "task-0",
          label: "Play",
          command: "dev",
          icon: "play",
          pinned: true,
        },
        { id: "task-1", label: "Bad", command: "bad" },
        { id: "task-2", label: "Menu", command: "menu" },
      ],
      errors: [
        "Task 2 has an invalid icon",
        "Task 2 has an invalid pinned value",
      ],
    });
  });

  it("limits toolbar tasks and says so", () => {
    const parsed = parseHostTerminalTasks(
      JSON.stringify({
        tasks: Array.from({ length: 6 }, (_, index) => ({
          label: `Task ${index}`,
          command: "true",
          pinned: true,
        })),
      }),
    );
    expect(parsed.tasks).toHaveLength(6);
    expect(pinnedHostTerminalTasks(parsed.tasks).map(({ id }) => id)).toEqual([
      "task-0",
      "task-1",
      "task-2",
      "task-3",
      "task-4",
    ]);
    expect(parsed.errors).toEqual([
      "Only the first 5 pinned tasks appear in the toolbar",
    ]);
  });

  it("allows comments and trailing commas without changing commands", () => {
    const parsed = parseHostTerminalTasks(`{
      // Everyday commands
      "tasks": [
        {
          "label": "Open", // the local site
          "command": "open http://localhost:3000 /* not a comment */ '[a,]'",
        },
        /* { "label": "Old", "command": "npm run old" }, */
      ],
    }`);

    expect(parsed).toEqual({
      tasks: [
        {
          id: "task-0",
          label: "Open",
          command: "open http://localhost:3000 /* not a comment */ '[a,]'",
        },
      ],
      errors: [],
    });
  });

  it("rejects invalid and oversized files", () => {
    expect(parseHostTerminalTasks("{").errors).toEqual([
      "tasks.json is not valid JSON",
    ]);
    expect(parseHostTerminalTasks(JSON.stringify({})).errors).toEqual([
      'tasks.json must contain a "tasks" array',
    ]);
    expect(
      parseHostTerminalTasks("x".repeat(MAX_HOST_TERMINAL_TASKS_FILE_BYTES + 1))
        .errors,
    ).toEqual(["tasks.json exceeds the 256 KB limit"]);
  });

  it("changes revisions when an existing label's command changes", () => {
    const first = [{ id: "task-0", label: "Build", command: "npm run build" }];
    const second = [{ id: "task-0", label: "Build", command: "npm run lint" }];
    expect(createHostTerminalTasksRevision("/workspace", first)).not.toBe(
      createHostTerminalTasksRevision("/workspace", second),
    );
  });

  it("quotes shell arguments and bounds the final composed command", () => {
    expect(quoteHostShellArgument("/it's here")).toBe("'/it'\"'\"'s here'");
    expect(
      composeHostTerminalTaskCommand(
        { id: "task-0", label: "Test", command: "npm test" },
        "/workspace/it's here",
      ),
    ).toBe("(cd '/workspace/it'\"'\"'s here' && npm test)");

    const command = "x".repeat(MAX_TERMINAL_INPUT_BYTES - 1);
    expect(
      Buffer.byteLength(
        composeHostTerminalTaskCommand({
          id: "task-0",
          label: "Large",
          command,
        }) ?? "",
        "utf8",
      ),
    ).toBe(MAX_TERMINAL_INPUT_BYTES - 1);
    expect(
      composeHostTerminalTaskCommand(
        { id: "task-0", label: "Large", command },
        "/workspace",
      ),
    ).toBeUndefined();
  });
});
