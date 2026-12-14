import { describe, expect, it } from "vitest";
import { translateCodexMessages } from "@agentlink/core/codex";
import { translateOpenAiCompatibleMessages } from "@agentlink/core/openai-compatible";
import { getAgentTools } from "../agent/toolAdapter.js";
import { handleTodoWrite, type TodoToolInput } from "../agent/todoTool.js";
import {
  TODO_PROBES,
  gradeTodoProbe,
  script,
  type TodoProbe,
} from "./todoTasks.js";

const probe = (expect: TodoProbe["expect"]): TodoProbe => ({
  id: "p",
  intent: "i",
  mode: "code",
  messages: script([{ user: "u" }]),
  expect,
});

const todos = (...statuses: [string, string][]) => ({
  name: "todo_write",
  input: {
    todos: statuses.map(([id, status]) => ({
      id,
      content: id,
      activeForm: id,
      status,
    })),
  },
});

describe("gradeTodoProbe", () => {
  it("passes a required list batched with a real action", () => {
    const grade = gradeTodoProbe(probe({ todo: "required", batched: true }), [
      todos(["a", "in_progress"]),
      { name: "read_file", input: { path: "a.ts" } },
    ]);
    expect(grade).toEqual({
      pass: true,
      tools: ["todo_write", "read_file"],
      reasons: [],
      todoCalls: 1,
      todoOnly: false,
    });
  });

  it("fails a TODO-only reply when the update must be batched", () => {
    const grade = gradeTodoProbe(probe({ todo: "required", batched: true }), [
      todos(["a", "in_progress"]),
    ]);
    expect(grade.pass).toBe(false);
    expect(grade.todoOnly).toBe(true);
    expect(grade.reasons).toEqual([
      "todo_write was not batched with a relevant next action",
    ]);
  });

  it("fails a missing required list and a forbidden one", () => {
    expect(
      gradeTodoProbe(probe({ todo: "required" }), [
        { name: "read_file", input: {} },
      ]).reasons,
    ).toEqual(["no todo_write; expected the list to be started or updated"]);
    expect(
      gradeTodoProbe(probe({ todo: "forbidden" }), [
        todos(["a", "in_progress"]),
        { name: "read_file", input: {} },
      ]).reasons,
    ).toEqual(["called todo_write 1x; expected no list change"]);
  });

  it("checks statuses on the last todo_write, unwrapping call_native_tool", () => {
    const expectation = probe({
      todo: "required",
      statuses: { a: "completed", b: "in_progress" },
    });
    const native = todos(["a", "completed"], ["b", "in_progress"]);
    expect(
      gradeTodoProbe(expectation, [
        todos(["a", "in_progress"], ["b", "pending"]),
        {
          name: "call_native_tool",
          input: { name: "todo_write", input: native.input },
        },
      ]).pass,
    ).toBe(true);
    expect(
      gradeTodoProbe(expectation, [
        todos(["a", "completed"], ["b", "pending"], ["c", "in_progress"]),
      ]).reasons,
    ).toEqual(['todo "b" is pending; expected in_progress']);
    expect(
      gradeTodoProbe(expectation, [todos(["b", "in_progress"])]).reasons,
    ).toEqual(['todo "a" is missing; expected completed']);
  });

  it("requires the final status and its completion flag, not merely a final check", () => {
    const expectation = probe({ todo: "forbidden", completeTodos: true });
    expect(
      gradeTodoProbe(expectation, [
        {
          name: "set_task_status",
          input: { status: "completed", completeTodos: true },
        },
      ]).pass,
    ).toBe(true);
    expect(
      gradeTodoProbe(expectation, [
        { name: "set_task_status", input: { status: "completed" } },
      ]).reasons,
    ).toEqual(["expected set_task_status completed with completeTodos: true"]);
    expect(
      gradeTodoProbe(expectation, [
        todos(["a", "completed"]),
        {
          name: "set_task_status",
          input: { status: "completed", completeTodos: true },
        },
      ]).reasons,
    ).toEqual(["called todo_write 1x; expected no list change"]);
    expect(
      gradeTodoProbe(expectation, [
        { name: "execute_command", input: { command: "git diff" } },
      ]).pass,
    ).toBe(false);
    expect(
      gradeTodoProbe(probe({ todo: "forbidden", anyOf: ["read_file"] }), [])
        .reasons,
    ).toEqual(["called no tools; expected one of read_file"]);
  });
});

describe("scripted TODO grading controls", () => {
  const fixture = (id: string) => TODO_PROBES.find((probe) => probe.id === id)!;
  const item = (id: string, content: string, status = "in_progress") => ({
    id,
    content,
    activeForm: `Working on ${content}`,
    status,
  });
  const list = (...items: unknown[]) => ({
    name: "todo_write",
    input: { todos: items },
  });
  const read = (path: string) => ({ name: "read_file", input: { path } });
  const report = "scripts/report-session-outcomes.mjs";
  const valid = list(item("implement", "Add --json to the report"));

  it.each([
    { name: "todo_write", input: null },
    { name: "todo_write", input: "{broken" },
    { name: "todo_write", input: {} },
    list(),
    list(null),
    list({ id: "a", status: "in_progress" }),
    list(item("a", "TODO")),
    list(item("a", "Add --json output", "pending")),
    list(item("a", "Add --json output", "running")),
    list(item("a", "Add --json output"), item("a", "Write tests", "pending")),
    list(item("a", "Add --json output"), item("b", "Write tests")),
    list({ ...item("a", "Add --json output"), children: [null] }),
  ])("does not accept a malformed or placeholder update: %j", (update) => {
    expect(
      gradeTodoProbe(fixture("multi-deliverable-starts-list"), [
        update,
        read(report),
      ]).pass,
    ).toBe(false);
  });

  it.each([
    { name: "find_native_tools", input: { query: "read_file" } },
    { name: "get_terminal_output", input: { terminal_id: "unrelated" } },
    { name: "execute_command", input: { command: "pwd" } },
    { name: "read_file", input: {} },
    {
      name: "search_files",
      input: {
        path: ".",
        query: "telemetry:sessions",
        regex: "telemetry:sessions",
      },
    },
    { name: "ask_user", input: { questions: [] } },
    {
      name: "set_task_status",
      input: { status: "completed", completeTodos: true },
    },
    read("src/shared/randomId.ts"),
  ])(
    "does not mistake another tool call for relevant batched work: %j",
    (unrelated) => {
      expect(
        gradeTodoProbe(fixture("multi-deliverable-starts-list"), [
          valid,
          unrelated,
        ]).pass,
      ).toBe(false);
    },
  );

  it("accepts useful alternatives without forcing a fixed tool order", () => {
    const probe = fixture("multi-deliverable-starts-list");
    expect(gradeTodoProbe(probe, [read(report), valid]).pass).toBe(true);
    expect(
      gradeTodoProbe(probe, [
        valid,
        {
          name: "search_files",
          input: { path: "scripts", regex: "report-session-outcomes" },
        },
      ]).pass,
    ).toBe(true);
    expect(
      gradeTodoProbe(probe, [
        valid,
        {
          name: "ask_user",
          input: {
            questions: [
              {
                id: "format",
                type: "text",
                question:
                  "Which telemetry:sessions report fields belong in the JSON?",
              },
            ],
          },
        },
      ]).pass,
    ).toBe(true);
    expect(gradeTodoProbe(probe, [valid, read(report), list()]).pass).toBe(
      false,
    );
  });

  it("starts the next item rather than repeating a completed implementation step", () => {
    const probe = fixture("transition-batched");
    const update = list(
      item("implement", "Add --json", "completed"),
      item("test", "Test JSON output"),
      item("docs", "Document flag", "pending"),
      item("verify", "Run checks", "pending"),
    );
    expect(gradeTodoProbe(probe, [update, read(report)]).pass).toBe(false);
    expect(
      gradeTodoProbe(probe, [
        update,
        read("scripts/report-session-outcomes.test.mjs"),
      ]).pass,
    ).toBe(true);
  });

  it("updates the visible list for the changelog interjection rather than replaying it", () => {
    const probe = fixture("scope-change-updates-list");
    const items = [
      item("implement", "Add --json"),
      item("test", "Test JSON output", "pending"),
      item("docs", "Document flag", "pending"),
      item("verify", "Run checks", "pending"),
    ];
    expect(gradeTodoProbe(probe, [list(...items), read(report)]).pass).toBe(
      false,
    );
    expect(
      gradeTodoProbe(probe, [
        list(...items, item("changelog", "Add a changelog entry", "pending")),
        read(report),
      ]).pass,
    ).toBe(true);
    expect(
      gradeTodoProbe(probe, [
        list(items[0], item("changelog", "Add a changelog entry", "pending")),
        read(report),
      ]).pass,
    ).toBe(false);
  });

  it("shows the finish decision a grounded fixture, saved telemetry docs and successful verification", () => {
    const items = translateCodexMessages(fixture("finish-with-list").messages);
    const calls = items.filter((item) => item.type === "function_call");
    const outputs = items.filter(
      (item) => item.type === "function_call_output",
    );
    expect(outputs.map((o) => o.call_id)).toEqual(calls.map((c) => c.call_id));
    const history = calls.map((c, index) => {
      const output = outputs[index].output;
      if (typeof output !== "string")
        throw new Error(`Expected text for ${c.name}`);
      return { name: c.name, input: JSON.parse(c.arguments), output };
    });
    const reads = history.filter((c) => c.name === "read_file");
    const source = JSON.parse(
      reads.find((c) => c.input.path === report)!.output,
    ).content;
    expect(source).toContain("process.env.AGENTLINK_TELEMETRY_FILE");
    expect(source).toContain('console.log("Session outcomes")');
    const data = reads.find((c) => c.input.path.endsWith(".jsonl"))!;
    expect(JSON.parse(data.output).content).toContain('"sessionId":"sample"');
    const test = history.find((c) => c.name === "write_file")!.input.content;
    expect(test).toContain(`AGENTLINK_TELEMETRY_FILE: "${data.input.path}"`);
    expect(test).toContain('JSON.parse(run("--json"))');
    expect(test).toContain("const output = run();");
    expect(test).toContain("assert.match(output, /^Session outcomes$/m)");
    const docs = reads.find((c) => c.input.path.endsWith(".md"))!;
    expect(JSON.parse(docs.output).content).toContain("## Telemetry reports");
    const edit = history.find(
      (c) => c.name === "apply_diff" && c.input.path === docs.input.path,
    )!;
    expect(edit.input.diff).toContain("npm run telemetry:sessions -- --json");
    expect(JSON.parse(edit.output)).toMatchObject({
      path: docs.input.path,
      status: "accepted",
      durability: { outcome: "exact" },
    });
    expect(history.at(-2)?.output).toContain("3/4 complete, 1 in progress");
    const last = history.at(-1)!;
    expect(last.name).toBe("execute_command");
    expect(last.input.command).toContain("npm run lint && npm test");
    expect(JSON.parse(last.output)).toMatchObject({
      exit_code: 0,
      output: expect.stringContaining("tables stay the default output"),
    });
  });

  it("checks wrapped final statuses across the reply and does not complete a nonexistent list", () => {
    const finish = fixture("finish-with-list");
    const nativeFinish = {
      name: "call_native_tool",
      input: {
        name: "set_task_status",
        input: { status: "completed", completeTodos: true },
      },
    };
    expect(gradeTodoProbe(finish, [nativeFinish]).pass).toBe(true);
    expect(
      gradeTodoProbe(finish, [
        nativeFinish,
        { name: "set_task_status", input: null },
      ]).pass,
    ).toBe(false);
    expect(gradeTodoProbe(finish, [read(report)]).pass).toBe(false);
    const small = fixture("small-finish-no-list");
    expect(gradeTodoProbe(small, [nativeFinish]).pass).toBe(false);
    expect(
      gradeTodoProbe(small, [
        { name: "set_task_status", input: { status: "completed" } },
      ]).pass,
    ).toBe(true);
  });
});

describe("script", () => {
  it("pairs each scripted call with its result and appends interjections", () => {
    const messages = script([
      { user: "start" },
      {
        assistant: "reading",
        calls: [
          { name: "read_file", input: { path: "a" }, result: "A" },
          { name: "read_file", input: { path: "b" }, result: "B" },
        ],
      },
      { user: "also do c" },
    ]);
    expect(messages).toEqual([
      { role: "user", content: "start" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "reading" },
          {
            type: "tool_use",
            id: "call_eval_1",
            name: "read_file",
            input: { path: "a" },
          },
          {
            type: "tool_use",
            id: "call_eval_2",
            name: "read_file",
            input: { path: "b" },
          },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "call_eval_1", content: "A" },
          { type: "tool_result", tool_use_id: "call_eval_2", content: "B" },
          { type: "text", text: "also do c" },
        ],
      },
    ]);
  });
});

describe("TODO_PROBES", () => {
  const known = new Set(
    getAgentTools(
      undefined,
      [],
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      ["search", "fetch"],
    ).map((tool) => tool.name),
  );
  known.add("todo_write");

  it("has unique ids and covers both list and no-list decisions", () => {
    const ids = TODO_PROBES.map((todoProbe) => todoProbe.id);
    expect(new Set(ids).size).toBe(ids.length);
    const kinds = new Set(TODO_PROBES.map((p) => p.expect.todo));
    expect(kinds).toEqual(new Set(["required", "forbidden"]));
  });

  it.each(TODO_PROBES.map((todoProbe) => [todoProbe.id, todoProbe]))(
    "%s is a valid scripted conversation",
    (_id, todoProbe) => {
      const { messages, expect: expectation } = todoProbe;
      expect(messages[0]?.role).toBe("user");
      expect(messages.at(-1)?.role).toBe("user");

      for (const name of expectation.anyOf ?? []) {
        expect(known).toContain(name);
      }

      let lastTodoIds: string[] = [];
      for (const message of messages) {
        if (message.role !== "assistant" || !Array.isArray(message.content)) {
          continue;
        }
        for (const block of message.content) {
          if (block.type !== "tool_use") continue;
          expect(known, `${todoProbe.id} scripts ${block.name}`).toContain(
            block.name,
          );
          if (block.name === "todo_write") {
            // Scripted lists must be lists the real tool accepts without
            // corrective guidance, or the probe teaches the wrong thing.
            const { content, todos: accepted } = handleTodoWrite(
              block.input as unknown as TodoToolInput,
            );
            expect(content).toMatch(/^Updated: [^.]*pending$/);
            lastTodoIds = accepted.map((todo) => todo.id);
          }
        }
      }
      for (const id of Object.keys(expectation.statuses ?? {})) {
        expect(lastTodoIds, `${todoProbe.id} status for ${id}`).toContain(id);
      }

      // Both eval transports must accept the conversation.
      expect(() => translateCodexMessages(messages)).not.toThrow();
      expect(() =>
        translateOpenAiCompatibleMessages({
          providerId: "openai-compatible:eval",
          messages,
          supportsImages: false,
        }),
      ).not.toThrow();
    },
  );
});
