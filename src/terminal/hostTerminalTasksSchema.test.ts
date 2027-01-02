import * as fs from "node:fs";
import * as path from "node:path";

import { Ajv } from "ajv";
import { describe, expect, it } from "vitest";

import {
  HOST_TERMINAL_TASKS_RELATIVE_PATH,
  HOST_TERMINAL_TASKS_TEMPLATE,
  MAX_HOST_TERMINAL_TASK_LABEL_BYTES,
  MAX_HOST_TERMINAL_TASKS,
  parseHostTerminalTasks,
} from "./hostTerminalTasks.js";

interface FieldSchema {
  description?: string;
  markdownDescription?: string;
  enum?: string[];
  enumDescriptions?: string[];
}

const root = path.join(__dirname, "..", "..");
const readRepoFile = (file: string) =>
  fs.readFileSync(path.join(root, file), "utf8");

const manifest = JSON.parse(readRepoFile("package.json")) as {
  contributes: { jsonValidation: Array<{ fileMatch: string; url: string }> };
};
const contribution = manifest.contributes.jsonValidation.find(
  ({ fileMatch }) => fileMatch === `/${HOST_TERMINAL_TASKS_RELATIVE_PATH}`,
);
const schema = JSON.parse(readRepoFile(contribution?.url ?? "missing")) as {
  properties: { tasks: { items: { properties: Record<string, FieldSchema> } } };
};
const fields = schema.properties.tasks.items.properties;
// VS Code's own keywords (errorMessage, enumDescriptions) are not in strict mode.
const validate = new Ajv({ strict: false }).compile(schema);

const task = { label: "Test", command: "npm test" };

describe("terminal tasks editor schema", () => {
  it("explains every task field on hover", () => {
    expect(Object.keys(fields).sort()).toEqual([
      "command",
      "cwd",
      "icon",
      "label",
      "pinned",
    ]);
    for (const [name, field] of Object.entries(fields)) {
      expect(field.description, name).toBeTruthy();
    }
    expect(fields.icon?.markdownDescription).toContain(
      "https://microsoft.github.io/vscode-codicons/dist/codicon.html",
    );
  });

  it("offers exactly the icons the bundled stylesheet can draw", () => {
    const css = readRepoFile("node_modules/@vscode/codicons/dist/codicon.css");
    const icons = fields.icon?.enum ?? [];
    const drawable = new Set(
      [...css.matchAll(/\.codicon-([a-z0-9-]+):before/gu)].map(
        ([, name]) => name,
      ),
    );

    expect(new Set(icons)).toEqual(drawable);
    expect(icons).toHaveLength(drawable.size);
    expect(fields.icon?.enumDescriptions).toHaveLength(icons.length);
    // An alias borrows the description of the icon it shares a glyph with.
    const describeIcon = (name: string) =>
      fields.icon?.enumDescriptions?.[icons.indexOf(name)];
    expect(describeIcon("plus")).toBe(describeIcon("add"));
    expect(describeIcon("plus")).toBeTruthy();
  });

  it("accepts the starter file and the documented example", () => {
    const docs = readRepoFile(
      "resources/builtin-skills/documentation/references/terminal-tasks.md",
    );
    const example = /```json\n([\s\S]*?)```/u.exec(docs)?.[1] ?? "";

    for (const content of [HOST_TERMINAL_TASKS_TEMPLATE, example]) {
      expect(
        validate(JSON.parse(content)),
        JSON.stringify(validate.errors),
      ).toBe(true);
    }
  });

  it.each([
    ["a minimal task", { tasks: [task] }],
    ["a multi-line command", { tasks: [{ ...task, command: "a\nb" }] }],
    [
      "every field",
      { tasks: [{ ...task, cwd: "app", icon: "beaker", pinned: false }] },
    ],
    ["no tasks array", {}],
    ["a task that is not an object", { tasks: ["npm test"] }],
    ["a missing label", { tasks: [{ command: "npm test" }] }],
    ["a blank label", { tasks: [{ ...task, label: "  " }] }],
    [
      "a label over the limit",
      {
        tasks: [
          {
            ...task,
            label: "x".repeat(MAX_HOST_TERMINAL_TASK_LABEL_BYTES + 1),
          },
        ],
      },
    ],
    ["a missing command", { tasks: [{ label: "Test" }] }],
    ["a blank command", { tasks: [{ ...task, command: "\n" }] }],
    ["a tab in the command", { tasks: [{ ...task, command: "a\tb" }] }],
    ["a control key in the command", { tasks: [{ ...task, command: "\x10" }] }],
    ["a C1 control in the command", { tasks: [{ ...task, command: "a\x85" }] }],
    ["a blank cwd", { tasks: [{ ...task, cwd: "" }] }],
    ["a prefixed icon", { tasks: [{ ...task, icon: "$(play)" }] }],
    ["a non-boolean pinned value", { tasks: [{ ...task, pinned: "yes" }] }],
    [
      "too many tasks",
      {
        tasks: Array.from({ length: MAX_HOST_TERMINAL_TASKS + 1 }, () => task),
      },
    ],
  ])("agrees with the runtime parser about %s", (_name, value) => {
    const { errors } = parseHostTerminalTasks(JSON.stringify(value));
    expect(validate(value)).toBe(errors.length === 0);
  });

  it("flags mistakes the runtime silently ignores", () => {
    expect(validate({ tasks: [{ ...task, icon: "beeker" }] })).toBe(false);
    expect(validate({ tasks: [{ ...task, pined: true }] })).toBe(false);
  });
});
