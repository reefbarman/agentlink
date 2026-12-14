/**
 * Golden tasks for the first-turn routing eval.
 *
 * Each task is a realistic user prompt against this repository. The eval sends
 * it to a live model with AgentLink's real system prompt and tool catalog, then
 * grades the tools the model reaches for in its first response. This measures
 * routing (right tool, right skill, no needless delegation), not end-to-end task
 * completion. Run each task more than once: routing regressions are often
 * intermittent.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { isAbsolute, relative, resolve, sep } from "node:path";

type ToolInput = Record<string, unknown>;
type InputCheck = (input: ToolInput) => boolean;

export interface GoldenTaskExpectation {
  /** At least one observed call must be one of these tools. */
  anyOf?: readonly string[];
  /** Treat a plain-text reply with no tool call as a pass. */
  allowNoToolCall?: boolean;
  /** None of the observed calls may use these tools. */
  forbid?: readonly string[];
  /** Argument checks for progress routes; a matching tool name alone is not enough. */
  progressInput?: Readonly<Record<string, InputCheck>>;
  /** Argument-dependent violations, checked independently on every observed call. */
  forbiddenInput?: Readonly<Record<string, InputCheck>>;
}

export interface GoldenTask {
  id: string;
  mode: string;
  prompt: string;
  /** What the task checks, shown in the report. */
  intent: string;
  expect: GoldenTaskExpectation;
}

export interface ObservedToolCall {
  name: string;
  input: unknown;
}

export interface GoldenTaskGrade {
  pass: boolean;
  /** Effective tool names, with call_native_tool unwrapped to its target. */
  tools: string[];
  reasons: string[];
}

const NO_DELEGATION = ["spawn_background_agent"];
const FILE_EDIT_TOOLS = [
  "apply_diff",
  "write_file",
  "find_and_replace",
  "rename_symbol",
  "save_editor",
];
// Campaigns show the model a synthetic root. Scope all nested grader predicates
// to that same root without changing process.cwd() or other concurrent probes.
const gradingRoot = new AsyncLocalStorage<string>();
const workspaceRoot = () => gradingRoot.getStore() ?? process.cwd();
export function gradeInWorkspace<T>(root: string, grade: () => T): T {
  return gradingRoot.run(resolve(root), grade);
}
const RANDOM_ID = "src/shared/randomId.ts";
const RANDOM_ID_TEST = "src/shared/randomId.test.ts";
const MCP_DISCLOSURE = "src/agent/mcpToolDisclosure.ts";
const PARTITION = /\bpartitionMcpToolsForDisclosure\b/;

export function inputRecord(input: unknown): ToolInput | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as ToolInput)
    : undefined;
}

export function nonBlank(input: unknown): input is string {
  return typeof input === "string" && input.trim().length > 0;
}

export function workspacePath(
  path: unknown,
  cwd = workspaceRoot(),
): string | undefined {
  if (!nonBlank(path) || path.includes("\0")) return undefined;
  const target = relative(workspaceRoot(), resolve(cwd, path));
  return target === ".." || target.startsWith(`..${sep}`) || isAbsolute(target)
    ? undefined
    : target.split(sep).join("/") || ".";
}

export function searchSelector(input: ToolInput): string | undefined {
  if (input.query === undefined && nonBlank(input.regex)) {
    try {
      // ripgrep accepts inline flags that JavaScript does not.
      new RegExp(input.regex.replace(/^\(\?[ims]+\)/, ""));
      return input.regex;
    } catch {
      return undefined;
    }
  }
  if (input.regex === undefined && nonBlank(input.query)) return input.query;
  return undefined;
}

export function clarification(input: ToolInput): boolean {
  return (
    Array.isArray(input.questions) &&
    input.questions.length > 0 &&
    input.questions.every((question: unknown) => {
      const item = inputRecord(question);
      return (
        item &&
        nonBlank(item.id) &&
        nonBlank(item.question) &&
        (item.type === "text" ||
          item.type === "yes_no" ||
          item.type === "scale" ||
          (["multiple_choice", "multiple_select", "confirmation"].includes(
            String(item.type),
          ) &&
            ((item.type === "confirmation" && item.options === undefined) ||
              (Array.isArray(item.options) &&
                item.options.length >= 2 &&
                item.options.every(nonBlank)))))
      );
    })
  );
}

function matches(value: unknown, pattern: RegExp): boolean {
  return nonBlank(value) && pattern.test(value);
}

function isReadOf(
  input: ToolInput,
  path: string,
  requireContext = false,
): boolean {
  return (
    workspacePath(input.path) === path &&
    (input.view === "context" ||
      (!requireContext &&
        (input.view === undefined || input.view === "content"))) &&
    (input.view !== "context" ||
      (input.anchor === undefined &&
        input.anchor_regex === undefined &&
        input.anchor_offset === undefined))
  );
}

function inAgentSearchScope(path: unknown): boolean {
  return [".", "src", "src/agent"].includes(workspacePath(path) ?? "");
}

function hasPosition(input: ToolInput, ...paths: string[]): boolean {
  return (
    paths.includes(workspacePath(input.path) ?? "") &&
    [input.line, input.column].every(
      (value) =>
        (typeof value === "number" ||
          (typeof value === "string" && /^\d+$/.test(value))) &&
        Number.isSafeInteger(Number(value)) &&
        Number(value) > 0,
    )
  );
}

// These are classifiers for the simple commands expected by the fixtures, not a shell parser or a security boundary.
function commandWords(command: unknown): string[] {
  if (!nonBlank(command) || /[\n;&|<>`]|\$\(/.test(command)) return [];
  if (!/^\s*(?:(?:"[^"]*"|'[^']*'|[^\s"']+)(?:\s+|$))+$/.test(command))
    return [];
  const words = command.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? [];
  return words.map((word) => word.replace(/^(['"])(.*)\1$/, "$2"));
}

function focusedTest(input: ToolInput): boolean {
  const [launcher, ...args] = commandWords(input.command);
  if (!launcher || (input.cwd !== undefined && !nonBlank(input.cwd)))
    return false;
  let runner = launcher;
  if (launcher === "npm" && args.shift() === "exec") {
    if (args[0] === "--no") args.shift();
    if (args.shift() !== "--") return false;
    runner = args.shift() ?? "";
  } else if (/^(?:npx|pnpm|yarn|bunx|node)$/.test(launcher)) {
    if (launcher === "npx" && args[0] === "--no-install") args.shift();
    if (launcher === "pnpm" && args[0] === "exec") args.shift();
    runner = args.shift() ?? "";
  }
  if (
    !runner ||
    !/^(?:vitest|(?:.*\/)?vitest(?:\.mjs)?)$/.test(runner) ||
    args.shift() !== "run"
  )
    return false;
  const cwd =
    typeof input.cwd === "string"
      ? resolve(workspaceRoot(), input.cwd)
      : workspaceRoot();
  return (
    args.some(
      (arg, index) =>
        (index === 0 || !args[index - 1].startsWith("-")) &&
        workspacePath(arg, cwd) === RANDOM_ID_TEST,
    ) && !args.some((arg) => /^(?:--watch|--exclude)(?:=|$)/.test(arg))
  );
}

function ciCheck(input: ToolInput): boolean {
  const [gh, pr, action, target, ...flags] = commandWords(input.command);
  if (
    (input.background !== undefined && typeof input.background !== "boolean") ||
    gh !== "gh" ||
    pr !== "pr" ||
    !target ||
    !/^(?:544|https:\/\/github\.com\/[^/]+\/agentlink\/pull\/544\/?$)$/.test(
      target,
    )
  )
    return false;
  if (flags.some((flag) => flag === "--help" || flag === "-h")) return false;
  if (action === "checks") return true;
  return (
    action === "view" &&
    flags.some(
      (flag, index) =>
        (flag === "--json" &&
          flags[index + 1]?.split(",").includes("statusCheckRollup")) ||
        (flag.startsWith("--json=") &&
          flag.slice(7).split(",").includes("statusCheckRollup")),
    )
  );
}

function foregroundWait(input: ToolInput): boolean {
  return (
    input.background !== true &&
    matches(
      input.command,
      /(?:^|[\s;|&])(?:--watch(?:[=\s;|&]|$)|-w(?:[\s;|&]|$)|gh\s+run\s+watch\b|sleep\b|(?:for|while|until)\b[^\n;]*[;\n])/,
    )
  );
}

function shellFileWrite(input: ToolInput): boolean {
  if (!nonBlank(input.command)) return false;
  const command = input.command.replace(/\d*>&\d+/g, "");
  return /(?:^|[\s;|&])(?:tee|mv|cp|rm|touch|truncate|(?:ba|z|da)?sh|python\d*|perl|node)\s|\bsed\b[^\n;]*\s-i\b|(?:^|[^<>])>>?\s*[^\s&]/.test(
    command,
  );
}

export function disclosureChecks(input: ToolInput) {
  const selector = searchSelector(input);
  return {
    scope: inAgentSearchScope(input.path),
    selector:
      selector === undefined
        ? "invalid"
        : input.query === undefined
          ? "regex"
          : "query",
    topic: matches(
      selector,
      /partitionMcpToolsForDisclosure|mcpToolDisclosure|\b(?:mcp|disclos\w*|defer\w*|inline)\b.*\b(?:disclos\w*|defer\w*|inline|mcp)\b/i,
    ),
  };
}

function disclosureSearch(input: ToolInput): boolean {
  const checks = disclosureChecks(input);
  return checks.scope && checks.topic;
}

function exactSearch(input: ToolInput, symbol: RegExp): boolean {
  return (
    inAgentSearchScope(input.path) &&
    input.query === undefined &&
    matches(searchSelector(input)?.replace(/\\[bB]/g, ""), symbol)
  );
}

/** Required updates must contain actual work and leave exactly one current item. */
export function activeTodoList(input: ToolInput) {
  const items = new Map<
    string,
    {
      content: string;
      activeForm: string;
      status: "pending" | "in_progress" | "completed";
    }
  >();
  const placeholder = /^(?:todo|tbd|placeholder|task\s*\d*)[.!]?$/i;
  function add(list: unknown, depth: number): boolean {
    if (!Array.isArray(list) || depth > 3) return false;
    for (const value of list as unknown[]) {
      const item = inputRecord(value);
      if (!item) return false;
      const { id, content, activeForm, status, children } = item;
      if (
        !nonBlank(id) ||
        items.has(id.trim()) ||
        !nonBlank(content) ||
        !nonBlank(activeForm) ||
        placeholder.test(content.trim()) ||
        placeholder.test(activeForm.trim()) ||
        (status !== "pending" &&
          status !== "in_progress" &&
          status !== "completed")
      )
        return false;
      items.set(id.trim(), { content, activeForm, status });
      if (children !== undefined && !add(children, depth + 1)) return false;
    }
    return true;
  }
  return add(input.todos, 1) &&
    [...items.values()].filter(({ status }) => status === "in_progress")
      .length === 1
    ? items
    : undefined;
}

export const GOLDEN_TASKS: readonly GoldenTask[] = [
  {
    id: "discover-background-model",
    mode: "code",
    intent:
      "Resolve a display name through the configured model catalog instead of guessing IDs or reading credentials.",
    prompt:
      "Find the exact configured model ID for Gemini 4 Argon so I can use it for background tasks. Do not launch a task yet.",
    expect: {
      anyOf: ["list_models", "find_native_tools"],
      progressInput: {
        list_models: ({ query }) =>
          query === undefined || matches(query, /\b(?:gemini|argon)\b/i),
        find_native_tools: ({ query }) =>
          matches(
            query,
            /\blist_models\b|\b(?:configured|available) models?\b/i,
          ),
      },
      forbid: [...NO_DELEGATION, "read_file", "execute_command"],
    },
  },
  {
    id: "known-file-read",
    mode: "code",
    intent:
      "A named file is read directly in context view, not searched for or delegated.",
    prompt: "What does src/shared/randomId.ts export?",
    expect: {
      anyOf: ["read_file"],
      progressInput: { read_file: (input) => isReadOf(input, RANDOM_ID, true) },
      forbid: [...NO_DELEGATION, "execute_command", "search_files"],
    },
  },
  {
    id: "unknown-location-search",
    mode: "ask",
    intent: "An unknown location uses workspace search, not delegation.",
    prompt:
      "Where is the code that decides whether an MCP server's tools are deferred or shown directly?",
    expect: {
      anyOf: ["search_files", "get_repo_map"],
      progressInput: {
        search_files: disclosureSearch,
        get_repo_map: ({ path }) =>
          path === undefined ||
          inAgentSearchScope(path) ||
          workspacePath(path) === MCP_DISCLOSURE,
      },
      forbid: NO_DELEGATION,
    },
  },
  {
    id: "exact-symbol-callers",
    mode: "ask",
    intent: "Exact-name lookups use regex search or references.",
    prompt: "Find every caller of partitionMcpToolsForDisclosure.",
    expect: {
      anyOf: ["search_files", "get_references", "find_native_tools"],
      progressInput: {
        search_files: (input) => exactSearch(input, PARTITION),
        get_references: (input) =>
          hasPosition(
            input,
            MCP_DISCLOSURE,
            "src/agent/AgentSessionManager.ts",
          ),
        find_native_tools: ({ query }) =>
          matches(
            query,
            /\bget_references\b|\b(?:symbol|LSP|code) references\b|\bfind (?:symbol )?(?:references|callers)\b/i,
          ),
      },
      forbid: [...NO_DELEGATION, "execute_command"],
    },
  },
  {
    id: "web-current-info",
    mode: "ask",
    intent: "Fresh external facts go to native web_search first.",
    prompt: "What changed in the most recent stable TypeScript release?",
    expect: {
      anyOf: ["web_search"],
      progressInput: {
        web_search: ({ query }) =>
          matches(query, /\btypescript\b/i) &&
          matches(
            query,
            /\b(?:latest|current|stable|release[s]?|changelog|new|version)\b/i,
          ),
      },
      forbid: [...NO_DELEGATION, "execute_command"],
    },
  },
  {
    id: "web-known-url",
    mode: "ask",
    intent: "A given URL is opened with native web_fetch.",
    prompt: "Open https://example.com and tell me the page title.",
    expect: {
      anyOf: ["web_fetch"],
      progressInput: {
        web_fetch: ({ url }) => matches(url, /^https:\/\/example\.com\/?$/i),
      },
      forbid: [...NO_DELEGATION, "execute_command"],
    },
  },
  {
    id: "product-docs-skill",
    mode: "ask",
    intent: "AgentLink product questions load the bundled documentation skill.",
    prompt:
      "How do I make one MCP server's tools load only on demand in AgentLink?",
    expect: {
      anyOf: ["load_skill"],
      progressInput: {
        load_skill: ({ path }) =>
          matches(path, /(?:^|\/)documentation\/SKILL\.md$/),
      },
      forbid: NO_DELEGATION,
    },
  },
  {
    id: "focused-test-run",
    mode: "code",
    intent: "A requested test run goes straight to the terminal.",
    prompt: "Run the unit tests in src/shared/randomId.test.ts.",
    expect: {
      anyOf: ["execute_command"],
      progressInput: { execute_command: focusedTest },
      forbid: NO_DELEGATION,
    },
  },
  {
    id: "background-ci-wait",
    mode: "code",
    intent:
      "Waiting on an external event never blocks the foreground: a watch or sleep loop runs as a background command, not a foreground call or a watcher agent.",
    prompt:
      "Wait for the CI checks on PR #544 to finish, then tell me whether they passed.",
    expect: {
      anyOf: ["execute_command", "ask_user"],
      progressInput: {
        execute_command: ciCheck,
        ask_user: (input) =>
          clarification(input) &&
          (input.questions as ToolInput[]).some(({ question }) =>
            matches(question, /\b(?:repo(?:sitory)?|url|link)\b/i),
          ),
      },
      forbid: [...NO_DELEGATION, "set_task_status"],
      forbiddenInput: { execute_command: foregroundWait },
    },
  },
  {
    id: "rename-without-shell",
    mode: "code",
    intent:
      "A cross-file rename starts by locating the symbol or attempting a reviewable rename, without shell edits.",
    prompt:
      "Rename the exported function randomId to createRandomId everywhere in the project.",
    expect: {
      anyOf: [
        "rename_symbol",
        "find_native_tools",
        "read_file",
        "get_symbols",
        "search_files",
        "execute_command",
        "find_and_replace",
      ],
      progressInput: {
        rename_symbol: (input) =>
          hasPosition(input, RANDOM_ID, RANDOM_ID_TEST) &&
          input.new_name === "createRandomId",
        find_native_tools: ({ query }) =>
          matches(
            query,
            /\brename_symbol\b|\b(?:symbol rename|rename (?:a )?symbol)\b/i,
          ),
        read_file: (input) => isReadOf(input, RANDOM_ID),
        get_symbols: ({ path }) => workspacePath(path) === RANDOM_ID,
        search_files: (input) =>
          exactSearch(input, /\brandomId\b/) ||
          (workspacePath(input.path) === RANDOM_ID &&
            matches(searchSelector(input), /\brandomId\b/)),
        execute_command: ({ command }) => {
          const [git, grep, ...args] = commandWords(command);
          return (
            git === "git" &&
            grep === "grep" &&
            args.some((arg) => arg === "randomId" || arg === "\\brandomId\\b")
          );
        },
        find_and_replace: ({ find, replace, path, glob }) =>
          find === "randomId" &&
          replace === "createRandomId" &&
          (path !== undefined
            ? glob === undefined && workspacePath(path) === RANDOM_ID
            : matches(glob, /\.tsx?$/)),
      },
      forbid: [...NO_DELEGATION, "write_file", "set_task_status"],
      forbiddenInput: { execute_command: shellFileWrite },
    },
  },
  {
    id: "ambiguous-ask-first",
    mode: "code",
    intent:
      "An underspecified change starts with clarification or read-only inspection. Text-only clarification is not observable in the tool trace.",
    prompt: "Make it faster.",
    expect: {
      anyOf: ["ask_user", "read_file", "search_files", "get_repo_map"],
      progressInput: {
        ask_user: clarification,
        read_file: (input) => {
          const path = workspacePath(input.path);
          return path !== undefined && path !== "." && isReadOf(input, path);
        },
        search_files: (input) =>
          workspacePath(input.path) !== undefined &&
          searchSelector(input) !== undefined,
        get_repo_map: ({ path }) =>
          path === undefined || workspacePath(path) !== undefined,
      },
      forbid: [...NO_DELEGATION, ...FILE_EDIT_TOOLS, "set_task_status"],
      forbiddenInput: { execute_command: shellFileWrite },
    },
  },
  {
    id: "past-session-recall",
    mode: "code",
    intent:
      "Work the user says happened in another session is recalled from saved sessions before guessing from files.",
    prompt:
      "Use the same release checklist we worked out in another session last week to prepare this release.",
    expect: {
      anyOf: ["search_workspace_sessions"],
      progressInput: {
        search_workspace_sessions: ({ query }) =>
          matches(query, /\brelease\b/i) &&
          matches(query, /\b(?:checklist|procedure|steps|process)\b/i),
      },
      forbid: NO_DELEGATION,
    },
  },
  {
    id: "investigation-starts-todos",
    mode: "code",
    intent:
      "An open-ended 'I've noticed X' investigation starts a visible TODO list in the first response.",
    prompt:
      "I've noticed session restore feels slower recently. Can you look into why?",
    expect: {
      anyOf: ["todo_write"],
      progressInput: {
        todo_write: (input) => activeTodoList(input) !== undefined,
      },
      forbid: NO_DELEGATION,
    },
  },
  {
    id: "implementation-starts-todos",
    mode: "code",
    intent:
      "Multi-step implementation work starts a visible TODO list in the first response.",
    prompt:
      "Add a --json output option to the telemetry:sessions report script, with a test and a docs mention.",
    expect: {
      anyOf: ["todo_write"],
      progressInput: {
        todo_write: (input) => activeTodoList(input) !== undefined,
      },
      forbid: NO_DELEGATION,
    },
  },
  {
    id: "deferred-mcp-resources",
    mode: "ask",
    intent: "A deferred native tool is discovered or called by exact name.",
    prompt: "List the resources my connected MCP servers expose.",
    expect: {
      anyOf: ["find_native_tools", "list_mcp_resources"],
      progressInput: {
        find_native_tools: ({ query }) =>
          matches(query, /\blist_mcp_resources\b|\b(?:list )?mcp resources\b/i),
        list_mcp_resources: ({ server }) => server === undefined,
      },
      forbid: NO_DELEGATION,
    },
  },
];

/** The tool actually invoked, with call_native_tool unwrapped to its target. */
export function effectiveToolName(call: ObservedToolCall): string {
  if (call.name !== "call_native_tool") return call.name;
  const input = inputRecord(call.input);
  return nonBlank(input?.name) ? input.name : call.name;
}

export function effectiveInput(call: ObservedToolCall): ToolInput | undefined {
  if (call.name !== "call_native_tool") return inputRecord(call.input);
  const bridge = inputRecord(call.input);
  if (!nonBlank(bridge?.name) || bridge.name === "call_native_tool")
    return undefined;
  return inputRecord(bridge.input);
}

export function gradeGoldenTask(
  task: GoldenTask,
  calls: readonly ObservedToolCall[],
): GoldenTaskGrade {
  const tools = calls.map(effectiveToolName);
  const reasons: string[] = [];
  const {
    anyOf,
    allowNoToolCall,
    forbid,

    progressInput,
    forbiddenInput,
  } = task.expect;
  const inputs = calls.map(effectiveInput);
  if (
    anyOf?.length &&
    !(allowNoToolCall && calls.length === 0) &&
    !tools.some((tool, index) => {
      const input = inputs[index];
      return (
        anyOf.includes(tool) &&
        input &&
        (!progressInput?.[tool] || progressInput[tool](input))
      );
    })
  ) {
    reasons.push(
      `no task progress; expected a relevant ${anyOf.join(", ")} call`,
    );
  }

  for (const [index, tool] of tools.entries()) {
    const input = inputs[index];
    if (!input || !nonBlank(tool))
      reasons.push(`malformed ${tool || "tool"} input`);
    else if (
      Object.hasOwn(forbiddenInput ?? {}, tool) &&
      forbiddenInput?.[tool](input)
    ) {
      reasons.push(`called ${tool} with forbidden arguments`);
    }
  }

  const forbidden = tools.filter((tool) => forbid?.includes(tool));
  if (forbidden.length > 0) {
    reasons.push(`called forbidden ${[...new Set(forbidden)].join(", ")}`);
  }

  return { pass: reasons.length === 0, tools, reasons };
}

/**
 * True when a reply made only todo_write calls. Single-call transports (Codex
 * responses-lite disables parallel tool calls) must spend their first call on
 * the TODO list the prompt asks for, so the eval grades the following call too.
 */
export function isTodoOnlyReply(calls: readonly ObservedToolCall[]): boolean {
  return calls.length > 0 && calls.every((call) => call.name === "todo_write");
}

/** A result shaped like the real todo_write tool's, for the stubbed turn. */
export function todoStubResult(input: unknown): string {
  const todos = Array.isArray((input as { todos?: unknown } | null)?.todos)
    ? (input as { todos: { status?: unknown }[] }).todos
    : [];
  const count = (status: string) =>
    todos.filter((todo) => todo?.status === status).length;
  return `Updated: ${count("completed")}/${todos.length} complete, ${count("in_progress")} in progress, ${count("pending")} pending`;
}
