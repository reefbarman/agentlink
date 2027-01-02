import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  McpAuthCoordinator,
  McpClientHub,
  SecretClipboard,
  type McpHubHost,
} from "@agentlink/node-host";

import { SecretToolHost } from "../tools/secretTools.js";
import { AgentEngine } from "./AgentEngine.js";
import { AgentSession } from "./AgentSession.js";
import { ProviderRegistry } from "./providers/index.js";
import type {
  ModelCapabilities,
  ModelProvider,
  StreamRequest,
} from "./providers/types.js";
import {
  createAgentToolRuntime,
  type ToolDispatchContext,
} from "./toolAdapter.js";
import type { AgentEvent } from "./types.js";

const MODEL = "claude-sonnet-4-6";
const CAPABILITIES = {
  supportsThinking: false,
  supportsCaching: false,
  supportsImages: false,
  supportsToolUse: true,
  contextWindow: 200_000,
  maxOutputTokens: 8192,
} as unknown as ModelCapabilities;

type Call = { name: string; input: Record<string, unknown> };

const SECRET_MCP_SERVER = path.resolve(
  __dirname,
  "../../packages/node-host/test-fixtures/secretMcpServer.mjs",
);

/**
 * Runs scripted tool calls through the real engine, runtime, handlers and
 * child processes. The value is random, so a match anywhere is a leak.
 */
describe.skipIf(process.platform === "win32")("secret canary", () => {
  let cwd: string;
  beforeEach(async () => {
    cwd = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "secret-canary-")),
    );
  });
  afterEach(() => fs.rm(cwd, { recursive: true, force: true }));

  async function runCalls(
    calls: readonly Call[],
    context: Partial<ToolDispatchContext> = {},
  ) {
    const observed = {
      requests: [] as string[],
      events: [] as AgentEvent[],
      approvals: [] as unknown[],
      telemetry: [] as unknown[],
      hookResults: [] as unknown[],
      logs: [] as unknown[],
    };
    for (const method of ["log", "warn", "error", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        observed.logs.push(args);
      });
    }
    let stored: string | undefined;
    const clipboard = new SecretClipboard({
      get: async () => stored,
      set: async (value) => {
        stored = value;
      },
      delete: async () => {
        stored = undefined;
      },
    });
    let turn = 0;
    const provider = {
      id: "mock",
      displayName: "Mock",
      condenseModel: MODEL,
      isAuthenticated: async () => true,
      getCapabilities: () => CAPABILITIES,
      listModels: () => [
        {
          id: MODEL,
          displayName: "Mock",
          provider: "mock",
          capabilities: CAPABILITIES,
        },
      ],
      complete: async () => ({ text: "" }),
      countTokens: async () => 1,
      stream: async function* (request: StreamRequest) {
        observed.requests.push(
          JSON.stringify({
            system: request.systemPrompt,
            messages: request.messages,
          }),
        );
        const call = calls[turn++];
        yield {
          type: "content_blocks",
          blocks: call
            ? [{ type: "tool_use", id: `call_${turn}`, ...call }]
            : [{ type: "text", text: "done" }],
        };
        yield { type: "usage", inputTokens: 1, outputTokens: 1 };
        yield { type: "done" };
      },
    } as unknown as ModelProvider;
    const registry = new ProviderRegistry();
    registry.register(provider);
    const session = await AgentSession.createForLegacyCwd({
      mode: "code",
      config: {
        model: MODEL,
        maxTokens: 8192,
        thinkingBudget: 0,
        showThinking: false,
        autoCondense: false,
        autoCondenseThreshold: 0.9,
      },
      cwd,
    });
    session.addUserMessage("move the key");

    const record = (...args: unknown[]) => observed.telemetry.push(args);
    const engine = new AgentEngine(registry);
    engine.setToolRuntime(
      createAgentToolRuntime({
        approvalManager: {
          isPathTrusted: () => true,
          isBuiltInToolApproved: () => true,
        },
        approvalPanel: {},
        sessionId: session.id,
        projectRoot: cwd,
        extensionUri: { fsPath: cwd },
        secretTools: new SecretToolHost({
          clipboard,
          isEnabled: () => true,
          promptForSecret: async () => undefined,
        }),
        onApprovalRequest: async (request: unknown) => {
          observed.approvals.push(request);
          return "accept";
        },
        hookRuntime: {
          preToolUse: async () => ({ additionalContext: [] }),
          postToolUse: async (input: unknown) => {
            observed.hookResults.push(input);
            return { additionalContext: [], feedback: [] };
          },
        },
        toolUsageTelemetry: {
          recordRequest: record,
          recordInvocation: record,
          recordCompose: record,
          record,
        },
        ...context,
      } as unknown as ToolDispatchContext),
    );
    for await (const event of engine.run(session)) observed.events.push(event);
    vi.restoreAllMocks();
    return { observed, session, clipboard };
  }

  it("masks the detail of other tools' approval cards", async () => {
    const value = "synthetic-value-beside-an-edit";
    const clipboard = new SecretClipboard({
      get: async () => undefined,
      set: async () => undefined,
      delete: async () => undefined,
    });
    await clipboard.put({ name: "k", value, source: "s" });
    const host = new SecretToolHost({
      clipboard,
      isEnabled: () => true,
      promptForSecret: async () => undefined,
    });
    const details: unknown[] = [];
    // A stand-in tool whose card quotes the file around an edit.
    vi.spyOn(host, "execute").mockImplementation(
      async (_tool, _params, context) => {
        await context.onApprovalRequest!(
          { kind: "write", title: "Modify?", detail: value, choices: [] },
          "s",
        );
        return { content: [{ type: "text", text: "{}" }] };
      },
    );
    const runtime = createAgentToolRuntime({
      approvalManager: {},
      approvalPanel: {},
      sessionId: "s",
      extensionUri: { fsPath: cwd },
      secretTools: host,
      onApprovalRequest: async (request: { detail?: string }) => {
        details.push(request.detail);
        return "reject";
      },
    } as unknown as ToolDispatchContext);
    await runtime.executeTool({
      name: "secret_list",
      input: {},
      context: { sessionId: "s", mode: "code" },
    } as unknown as Parameters<typeof runtime.executeTool>[0]);
    expect(details).toEqual(["[secret:k]"]);
  });

  it("reaches its destination and nothing else", async () => {
    const secrets = (as: string, env_name?: string) => [
      { name: "canary/key", as, ...(env_name ? { env_name } : {}) },
    ];
    const { observed, session, clipboard } = await runCalls([
      {
        name: "secret_capture",
        input: { name: "canary/key", source: "generate" },
      },
      {
        name: "secret_send",
        input: {
          sends: [
            { command: "cat > from-stdin", secrets: secrets("stdin") },
            {
              command: 'printf %s "$K" > from-env',
              secrets: secrets("env", "K"),
            },
            {
              command: 'cp "$KEY_FILE" from-file',
              secrets: secrets("file", "KEY_FILE"),
            },
          ],
        },
      },
      // Careless commands that print the value plainly and encoded.
      {
        name: "secret_send",
        input: {
          sends: [
            {
              command:
                'cat; printf "user:%s" "$K" | base64; printf %s "$K" | od -An -tx1 | tr -d " \\n" >&2; exit 1',
              secrets: [...secrets("stdin"), ...secrets("env", "K")],
            },
          ],
        },
      },
      {
        name: "secret_capture",
        input: {
          name: "canary/copy",
          source: "command",
          command: "cat from-stdin",
        },
      },
      { name: "secret_list", input: {} },
      // An ordinary tool that reads the destination.
      { name: "read_file", input: { path: path.join(cwd, "from-stdin") } },
    ]);

    const value = (await clipboard.read("canary/key"))!.value;
    for (const name of ["from-stdin", "from-env", "from-file"]) {
      expect(await fs.readFile(path.join(cwd, name), "utf8")).toBe(value);
    }

    const everything = JSON.stringify({
      ...observed,
      transcript: session.getAllMessages(),
    });
    // Six calls, the closing text, and the engine's final-status reminder.
    expect(observed.requests).toHaveLength(8);
    // Proves the careless command and read_file really did return the value.
    const results = observed.events.filter(
      (event) => event.type === "tool_result",
    );
    expect(results).toHaveLength(6);
    expect(JSON.stringify(results[2])).toContain("[secret:canary/key]");
    expect(JSON.stringify(results[5])).toMatch(
      /\[secret:canary\/(?:key|copy)\]/,
    );
    expect(JSON.stringify(results[4])).toContain("same value as");
    expect(observed.hookResults).toHaveLength(6);
    expect(observed.telemetry.length).toBeGreaterThan(0);

    const bytes = Buffer.from(value);
    for (const form of [
      value,
      bytes.toString("base64").replace(/=+$/, ""),
      // The middle of `user:<value>` in base64, which starts mid-group.
      Buffer.from(`user:${value}`).toString("base64").slice(8, 48),
      bytes.toString("hex"),
    ]) {
      expect(everything).not.toContain(form);
    }
  });

  it("applies MCP access rules and always asks before an MCP capture", async () => {
    const callTool = vi.fn(async () => ({
      content: [{ type: "text", text: "synthetic-mcp-value" }],
      mcpMeta: { content: [] },
    }));
    let command = "first";
    let onCard = () => {};
    let cards = 0;
    const capture = async (
      context: Record<string, unknown> = {},
      server = "keys",
    ) => {
      const runtime = createAgentToolRuntime({
        // Always-allowed MCP tools must still show the capture card.
        approvalManager: { isMcpApproved: () => true },
        approvalPanel: {},
        sessionId: "s",
        extensionUri: { fsPath: cwd },
        secretTools: new SecretToolHost({
          clipboard: new SecretClipboard(undefined),
          isEnabled: () => true,
          promptForSecret: async () => undefined,
        }),
        mcpToolInvocationProvider: {
          getToolDefs: () => [
            { name: "keys__create" },
            { name: "keys___create" },
          ],
          getServerConfig: () => ({ toolPolicy: "allow", command }),
          callTool,
        },
        onApprovalRequest: async () => {
          cards++;
          onCard();
          return "accept";
        },
      } as unknown as ToolDispatchContext);
      const result = await runtime.executeTool({
        name: "secret_capture",
        input: { name: "k", source: "mcp", server, tool: "create" },
        context: { sessionId: "s", mode: "code", ...context },
      } as unknown as Parameters<typeof runtime.executeTool>[0]);
      return JSON.stringify(result.content);
    };

    expect(await capture({ mcpServerScope: new Set(["other"]) })).toContain(
      "tool_not_in_mode",
    );
    expect(await capture({ skillAllowedTools: ["secret_capture"] })).toContain(
      "not allowed by the active skill",
    );
    expect(await capture({}, "keys__create")).toContain("without '__'");
    expect(await capture({}, "absent")).toContain("MCP tool not found");
    // Would show "keys_" on the card but call "_create" on "keys".
    expect(await capture({}, "keys_")).toContain("MCP tool not found");
    expect(cards).toBe(0);

    onCard = () => {
      command = "second";
    };
    expect(await capture()).toContain("changed_since_approval");
    expect(callTool).not.toHaveBeenCalled();

    expect(await capture()).toContain("held");
    expect(cards).toBe(2);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("holds keys from a real MCP server without showing any of its results", async () => {
    const issuedFile = path.join(cwd, "issued");
    const hub = new McpClientHub(
      {
        authorizeNativeConnection: () => true,
        notify: async () => undefined,
        baseEnvironment: () => ({ PATH: process.env.PATH ?? "" }),
        buildPluginEnvironment: (base) => base,
        fetch: globalThis.fetch,
        createNativeFetch: (_config, baseFetch) => baseFetch,
        createPluginFetch: (_url, _headers, baseFetch) => baseFetch,
        createPluginSseTransport: () => {
          throw new Error("not used");
        },
        createSchemaValidator: async () => {
          const { AjvJsonSchemaValidator } =
            await import("@modelcontextprotocol/client/validators/ajv");
          return new AjvJsonSchemaValidator();
        },
      } satisfies McpHubHost,
      "test",
      {
        authCoordinator: new McpAuthCoordinator({
          stateDirectory: path.join(cwd, "mcp-auth"),
        }),
      },
    );
    const hubLogs: string[] = [];
    hub.onLog = (message) => hubLogs.push(message);
    try {
      await hub.connect([
        {
          name: "keys",
          command: process.execPath,
          args: [SECRET_MCP_SERVER],
          env: { FIXTURE_ISSUED: issuedFile },
        },
      ]);
      const capture = (name: string, reply: string, json_field?: string) => ({
        name: "secret_capture",
        input: {
          name,
          source: "mcp",
          server: "keys",
          tool: "create_key",
          input: { label: name, reply },
          ...(json_field ? { json_field } : {}),
        },
      });
      const { observed, session, clipboard } = await runCalls(
        [
          capture("json", "json", "data.token"),
          capture("structured", "structured", "data.token"),
          capture("missing", "json", "data.secret"),
          capture("prose", "prose"),
          capture("failed", "error", "data.token"),
          {
            name: "secret_send",
            input: {
              sends: [{ command: "cat > sent", secrets: [{ name: "json" }] }],
            },
          },
          // Recovers the key from the whole result without calling again.
          {
            name: "secret_capture",
            input: {
              name: "recovered",
              source: "command",
              command: "cat",
              secrets: [{ name: "missing" }],
              json_field: "data.token",
            },
          },
        ],
        { mcpHub: hub as unknown as ToolDispatchContext["mcpHub"] },
      );

      const issued = (await fs.readFile(issuedFile, "utf8")).trim().split("\n");
      expect(issued).toHaveLength(5);
      const held = async (name: string) => (await clipboard.read(name))?.value;
      expect(await held("json")).toBe(issued[0]);
      expect(await held("structured")).toBe(issued[1]);
      expect(await held("missing")).toBe(
        JSON.stringify({ data: { id: "missing", token: issued[2] } }),
      );
      expect(await held("recovered")).toBe(issued[2]);
      expect(await held("prose")).toBe(`Your new key is ${issued[3]}`);
      expect(await held("failed")).toBeUndefined();
      expect(await fs.readFile(path.join(cwd, "sent"), "utf8")).toBe(issued[0]);

      const results = observed.events.filter(
        (event) => event.type === "tool_result",
      );
      expect(JSON.stringify(results[2])).toContain("field_not_found");
      expect(JSON.stringify(results[4])).toContain("not_held");
      expect(observed.hookResults).toHaveLength(7);
      const everything = JSON.stringify({
        ...observed,
        hubLogs,
        transcript: session.getAllMessages(),
      });
      // The failed call's key was never held, so masking cannot have hidden it.
      for (const token of issued) expect(everything).not.toContain(token);
      expect(everything).not.toContain("Could not save");
      expect(everything).not.toContain("Your new key");
    } finally {
      await hub.disconnectAll();
    }
  });
});
