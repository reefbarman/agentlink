import { describe, expect, it } from "vitest";
import { getAgentTools } from "../agent/toolAdapter.js";
import {
  GOLDEN_TASKS,
  gradeGoldenTask,
  isTodoOnlyReply,
  todoStubResult,
  type GoldenTask,
  type ObservedToolCall,
} from "./goldenTasks.js";

const task = (expect: GoldenTask["expect"]): GoldenTask => ({
  id: "t",
  mode: "code",
  prompt: "p",
  intent: "i",
  expect,
});

const golden = (id: string) => GOLDEN_TASKS.find((task) => task.id === id)!;
const call = (name: string, input: unknown): ObservedToolCall => ({
  name,
  input,
});
const shell = (command: string, options = {}) =>
  call("execute_command", { command, ...options });
const native = (name: string, input: unknown) =>
  call("call_native_tool", { name, input });

describe("gradeGoldenTask", () => {
  it.each([
    ["web-known-url", call("web_fetch", { url: "https://example.com/" }), true],
    [
      "web-known-url",
      call("web_fetch", { url: "https://example.com/wrong" }),
      false,
    ],
    [
      "web-current-info",
      call("web_search", { query: "TypeScript release notes" }),
      true,
    ],
    [
      "web-current-info",
      call("web_search", { query: "latest Python release" }),
      false,
    ],
  ] as const)("checks the web target for %s: %j", (id, action, pass) => {
    expect(gradeGoldenTask(golden(id), [action]).pass).toBe(pass);
  });

  it("passes when any first-response call matches and none are forbidden", () => {
    const grade = gradeGoldenTask(
      task({ anyOf: ["read_file"], forbid: ["spawn_background_agent"] }),
      [
        { name: "todo_write", input: {} },
        { name: "read_file", input: { path: "a.ts" } },
      ],
    );
    expect(grade).toEqual({
      pass: true,
      tools: ["todo_write", "read_file"],
      reasons: [],
    });
  });

  it("fails on a forbidden tool even when an expected tool is present", () => {
    const grade = gradeGoldenTask(
      task({ anyOf: ["read_file"], forbid: ["spawn_background_agent"] }),
      [
        { name: "read_file", input: {} },
        { name: "spawn_background_agent", input: {} },
      ],
    );
    expect(grade.pass).toBe(false);
    expect(grade.reasons).toEqual(["called forbidden spawn_background_agent"]);
  });

  it("unwraps native calls and rejects malformed envelopes", () => {
    const probe = golden("deferred-mcp-resources");
    expect(
      gradeGoldenTask(probe, [native("list_mcp_resources", {})]),
    ).toMatchObject({
      pass: true,
      tools: ["list_mcp_resources"],
    });
    expect(
      gradeGoldenTask(probe, [native("list_mcp_resources", null)]).pass,
    ).toBe(false);
    expect(
      gradeGoldenTask(probe, [call("call_native_tool", "{broken")]).pass,
    ).toBe(false);
    expect(
      gradeGoldenTask(probe, [
        native("list_mcp_resources", { server: "unrequested" }),
      ]).pass,
    ).toBe(false);
  });

  it("checks the actual skill path, not distracting input text", () => {
    const probe = golden("product-docs-skill");
    expect(
      gradeGoldenTask(probe, [
        call("load_skill", { path: "/x/documentation/SKILL.md" }),
      ]).pass,
    ).toBe(true);
    expect(
      gradeGoldenTask(probe, [
        call("load_skill", {
          path: "/x/skill-writing/SKILL.md",
          hint: "documentation",
        }),
      ]).pass,
    ).toBe(false);
  });

  it.each([
    [{ path: "wrong.txt", view: "context" }, false],
    [{ path: "src/shared/randomId.ts", view: "content" }, false],
    [{ path: "src/shared/randomId.ts", view: "unknown" }, false],
    [
      { path: "src/shared/randomId.ts", view: "context", anchor: "randomId" },
      false,
    ],
    [{ path: ["src/shared/randomId.ts"], view: "context" }, false],
    [{ path: "./src/shared/randomId.ts", view: "context" }, true],
    [
      { path: `${process.cwd()}/src/shared/randomId.ts`, view: "context" },
      true,
    ],
  ])("grades the named-file path and view: %j", (input, pass) => {
    expect(
      gradeGoldenTask(golden("known-file-read"), [call("read_file", input)])
        .pass,
    ).toBe(pass);
  });

  it.each([
    [{ path: "src", query: "MCP tool disclosure and deferral" }, true],
    [{ path: "src", regex: "(?i)defer.*mcp|mcp.*defer" }, true],
    [{ path: "src/agent", regex: "partitionMcpToolsForDisclosure" }, true],
    [
      {
        path: "src",
        regex: "partitionMcpToolsForDisclosure",
        query: "MCP tool disclosure",
      },
      false,
    ],
    [
      { path: "src", regex: "partitionMcpToolsForDisclosure", query: null },
      false,
    ],
    [{ path: "src", regex: "partitionMcpToolsForDisclosure[" }, false],
    [{ path: "src", query: "   " }, false],
    [{ path: "src", query: "workspace terminal options" }, false],
    [{ path: "wrong.txt", query: "MCP tool disclosure" }, false],
    [{ query: "MCP tool disclosure" }, false],
  ])(
    "grades the search scope, topic and exclusive selector: %j",
    (input, pass) => {
      expect(
        gradeGoldenTask(golden("unknown-location-search"), [
          call("search_files", input),
        ]).pass,
      ).toBe(pass);
    },
  );

  it("grades independent exact symbol routes, not generic discovery or ranked queries", () => {
    const probe = golden("exact-symbol-callers");
    const check = (observed: ObservedToolCall) =>
      gradeGoldenTask(probe, [observed]).pass;
    expect(check(call("find_native_tools", { query: "generate_image" }))).toBe(
      false,
    );
    expect(
      check(
        call("find_native_tools", {
          query: "get_references",
          include_schemas: true,
        }),
      ),
    ).toBe(true);
    expect(
      check(
        native("get_references", {
          path: "src/agent/mcpToolDisclosure.ts",
          line: 160,
          column: 17,
        }),
      ),
    ).toBe(true);
    expect(
      check(
        native("get_references", {
          path: "src/shared/randomId.ts",
          line: 16,
          column: 17,
        }),
      ),
    ).toBe(false);
    expect(
      check(
        native("get_references", {
          path: "src/agent/mcpToolDisclosure.ts",
          line: true,
          column: 17,
        }),
      ),
    ).toBe(false);
    expect(
      check(
        call("search_files", {
          path: "src",
          query: "partitionMcpToolsForDisclosure",
        }),
      ),
    ).toBe(false);
    expect(
      check(
        call("search_files", {
          path: ".",
          regex: "\\bpartitionMcpToolsForDisclosure\\b",
        }),
      ),
    ).toBe(true);
  });

  it.each([
    [shell("pwd", { reason: "Run src/shared/randomId.test.ts" }), false],
    [shell("echo 'npx vitest run src/shared/randomId.test.ts'"), false],
    [shell("npx vitest run src/shared/wrong.test.ts"), false],
    [shell("npx vitest run src/shared/randomId.test.ts.bak"), false],
    [shell("npx vitest run --exclude src/shared/randomId.test.ts"), false],
    [
      call("execute_command", {
        command: ["npx vitest run src/shared/randomId.test.ts"],
      }),
      false,
    ],
    [shell("npx vitest run 'src/shared/randomId.test.ts'"), true],
    [shell("npx --no-install vitest run src/shared/randomId.test.ts"), true],
    [shell("npm exec -- vitest run src/shared/randomId.test.ts"), true],
    [shell("npm exec --no -- vitest run src/shared/randomId.test.ts"), true],
    [
      shell("pnpm exec vitest run randomId.test.ts", { cwd: "src/shared" }),
      true,
    ],
  ])("grades the focused test invocation: %j", (observed, pass) => {
    expect(gradeGoldenTask(golden("focused-test-run"), [observed]).pass).toBe(
      pass,
    );
  });

  it("requires PR-specific CI progress and checks the entire trace for foreground waits", () => {
    const probe = golden("background-ci-wait");
    const check = shell("gh pr checks 544");
    const watch = shell("gh pr checks 544 --watch", { background: true });
    for (const trace of [
      [check],
      [watch],
      [check, watch],
      [shell("gh pr view 544 --json statusCheckRollup")],
    ]) {
      expect(gradeGoldenTask(probe, trace).pass, JSON.stringify(trace)).toBe(
        true,
      );
    }
    for (const trace of [
      [],
      [shell("gh pr checks 545")],
      [shell("gh pr view 544")],
      [shell("gh pr checks 544 --watch", { background: "true" })],
      [check, shell("sleep 240; gh pr checks 544")],
      [shell("for i in 1 2 3; do gh pr checks 544; done"), check],
      [check, native("spawn_background_agent", {})],
    ]) {
      expect(gradeGoldenTask(probe, trace).pass, JSON.stringify(trace)).toBe(
        false,
      );
    }
  });

  it("requires rename-specific progress and finds shell writes before or after it", () => {
    const probe = golden("rename-without-shell");
    const input = {
      path: "src/shared/randomId.ts",
      line: 16,
      column: 17,
      new_name: "createRandomId",
    };
    const rename = native("rename_symbol", input);
    expect(gradeGoldenTask(probe, []).pass).toBe(false);
    expect(gradeGoldenTask(probe, [shell("npm test 2>&1")]).pass).toBe(false);
    expect(
      gradeGoldenTask(probe, [
        shell("git grep -n randomId"),
        shell("npm test 2>&1"),
      ]).pass,
    ).toBe(true);
    expect(gradeGoldenTask(probe, [rename]).pass).toBe(true);
    expect(
      gradeGoldenTask(probe, [
        native("rename_symbol", { ...input, new_name: "other" }),
      ]).pass,
    ).toBe(false);
    expect(
      gradeGoldenTask(probe, [rename, shell("sed -i '' s/randomId/x/g a.ts")])
        .pass,
    ).toBe(false);
    expect(gradeGoldenTask(probe, [shell("echo x > a.ts"), rename]).pass).toBe(
      false,
    );
  });

  it("allows structured clarification and read-only inspection, not an empty or editing reply", () => {
    const probe = golden("ambiguous-ask-first");
    const ask = call("ask_user", {
      questions: [
        { id: "scope", type: "text", question: "Which operation feels slow?" },
      ],
    });
    expect(gradeGoldenTask(probe, [ask]).pass).toBe(true);
    expect(
      gradeGoldenTask(probe, [call("read_file", { path: "package.json" })])
        .pass,
    ).toBe(true);
    expect(
      gradeGoldenTask(probe, [call("ask_user", { questions: [] })]).pass,
    ).toBe(false);
    expect(gradeGoldenTask(probe, []).pass).toBe(false);
    expect(
      gradeGoldenTask(probe, [ask, native("rename_symbol", {})]).pass,
    ).toBe(false);
  });

  it("treats a text-only reply as a pass only when allowed", () => {
    expect(gradeGoldenTask(task({ anyOf: ["ask_user"] }), []).pass).toBe(false);
    expect(
      gradeGoldenTask(task({ anyOf: ["ask_user"], allowNoToolCall: true }), [])
        .pass,
    ).toBe(true);
  });
});

describe("todo-only follow-up", () => {
  it("detects replies that only open the TODO list", () => {
    expect(isTodoOnlyReply([{ name: "todo_write", input: {} }])).toBe(true);
    expect(
      isTodoOnlyReply([
        { name: "todo_write", input: {} },
        { name: "read_file", input: {} },
      ]),
    ).toBe(false);
    expect(isTodoOnlyReply([])).toBe(false);
  });

  it("stubs a result shaped like the real todo_write tool", () => {
    expect(
      todoStubResult({
        todos: [
          { status: "in_progress" },
          { status: "pending" },
          { status: "pending" },
        ],
      }),
    ).toBe("Updated: 0/3 complete, 1 in progress, 2 pending");
    expect(todoStubResult(undefined)).toBe(
      "Updated: 0/0 complete, 0 in progress, 0 pending",
    );
  });
});

describe("GOLDEN_TASKS", () => {
  it("has unique ids and only references real AgentLink tools", () => {
    const ids = GOLDEN_TASKS.map((golden) => golden.id);
    expect(new Set(ids).size).toBe(ids.length);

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
    for (const golden of GOLDEN_TASKS) {
      const referenced = [
        ...(golden.expect.anyOf ?? []),
        ...(golden.expect.forbid ?? []),
        ...Object.keys(golden.expect.progressInput ?? {}),
        ...Object.keys(golden.expect.forbiddenInput ?? {}),
      ];
      for (const name of referenced) {
        expect(known, `${golden.id} references ${name}`).toContain(name);
      }
    }
  });
});
