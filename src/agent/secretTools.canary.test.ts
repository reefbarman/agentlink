import { randomUUID } from "crypto";
import * as fs from "fs/promises";
import { createServer } from "http";
import type { AddressInfo } from "net";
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

const BROWSER_SERVERS = [
  {
    browser: "the fixture browser",
    args: [
      path.resolve(
        __dirname,
        "../../packages/node-host/test-fixtures/browserMcpServer.mjs",
      ),
    ],
  },
  // Set to the chrome-devtools-mcp entry file to repeat this in real Chrome,
  // headless and with a temporary profile.
  ...(process.env.AGENTLINK_TEST_CHROME_DEVTOOLS_MCP
    ? [
        {
          browser: "real Chrome",
          args: [
            process.env.AGENTLINK_TEST_CHROME_DEVTOOLS_MCP,
            "--headless",
            "--isolated",
            "--no-usage-statistics",
          ],
        },
      ]
    : []),
];

const BROWSER_PAGE = `<!doctype html><title>Token settings</title>
<form>
  <label>API key <input name="api_key"></label>
  <label>Shouting <input oninput="this.value = this.value.toUpperCase()"></label>
</form>
<button onclick="out.hidden = false; out.textContent = document.querySelector('input').value">Reveal</button>
<button onclick="out.hidden = true">Hide</button>
<p id="out" aria-hidden="true"></p>`;

/** Keys come from the server, as they do on a real dashboard. */
const capturePage = (field: string) => `<!doctype html><title>Keys</title>
<label>Signing secret <input type="password" value="${field}"></label>
<button onclick="load('created', (key) => show('\`' + key + '\`'))">Create key</button>
<button onclick="load('copied', (key) => navigator.clipboard.writeText(key))">Copy key</button>
<button onclick="load('first', (key) => { show(key); load('second', (other) => show('Recovery key: ' + other + '.')); })">Create pair</button>
<div id="keys"></div>
<script>
  function load(name, use) {
    const request = new XMLHttpRequest();
    request.open("GET", "/" + name);
    request.onload = () => use(request.responseText);
    request.send();
  }
  function show(key) {
    const code = document.createElement("code");
    code.textContent = key;
    keys.append(code);
  }
</script>`;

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

  function createHub() {
    return new McpClientHub(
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
  }

  it.each(BROWSER_SERVERS)(
    "fills a field in $browser and keeps the value out of later reads and pictures",
    async ({ args }) => {
      const picturesFile = path.join(cwd, "pictures");
      const web = createServer((_request, response) => {
        response.setHeader("content-type", "text/html");
        response.end(BROWSER_PAGE);
      });
      await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(web.address() as AddressInfo).port}/`;
      const hub = createHub();
      const hubLogs: string[] = [];
      hub.onLog = (message) => hubLogs.push(message);
      try {
        await hub.connect([
          {
            name: "browser",
            command: process.execPath,
            args,
            env: { FIXTURE_PICTURES: picturesFile },
            toolPolicy: "allow",
          },
        ]);
        const direct = async (tool: string, input: Record<string, unknown>) => {
          const [block] = (await hub.callTool(`browser__${tool}`, input))
            .content;
          return block?.type === "text" ? block.text : "";
        };
        const pages = await direct("new_page", { url });
        const pageId = Number(/^(\d+): .*127\.0\.0\.1/m.exec(pages)![1]);
        const before = await direct("take_snapshot", { pageId });
        const uid = (name: string) =>
          new RegExp(`uid=(\\S+) (?:textbox|button) "${name}`).exec(
            before,
          )![1]!;

        const browse = (tool: string, input: Record<string, unknown> = {}) => ({
          name: "call_mcp_tool",
          input: { server: "browser", tool, input: { pageId, ...input } },
        });
        const fill = (field: string) => ({
          name: "secret_send",
          input: {
            sends: [
              {
                browser_field: {
                  server: "browser",
                  page_id: pageId,
                  uid: uid(field),
                  secret: "canary/key",
                },
              },
            ],
          },
        });
        const { observed, session, clipboard } = await runCalls(
          [
            {
              name: "secret_capture",
              input: { name: "canary/key", source: "generate" },
            },
            fill("API key"),
            browse("take_snapshot"),
            browse("evaluate_script", {
              function: "() => document.querySelector('input').value",
            }),
            browse("take_screenshot"),
            browse("click", { uid: uid("Reveal") }),
            browse("take_screenshot"),
            browse("click", { uid: uid("Hide") }),
            browse("take_screenshot"),
            fill("Shouting"),
            browse("take_snapshot"),
            // The ordinary way to send to an MCP tool would not cover it.
            {
              name: "secret_send",
              input: {
                sends: [
                  {
                    server: "browser",
                    tool: "fill",
                    input: {
                      pageId,
                      uid: uid("API key"),
                      value: "{{secret:canary/key}}",
                    },
                  },
                ],
              },
            },
            { name: "secret_list", input: {} },
            {
              name: "secret_capture",
              input: {
                name: "canary/picture",
                source: "mcp",
                server: "browser",
                tool: "take_screenshot",
                input: { pageId },
              },
            },
          ],
          { mcpHub: hub as unknown as ToolDispatchContext["mcpHub"] },
        );

        const { value } = (await clipboard.read("canary/key"))!;
        expect(
          await direct("evaluate_script", {
            pageId,
            function: "() => document.querySelector('input').value",
          }),
        ).toContain(value);

        const results = observed.events
          .filter((event) => event.type === "tool_result")
          .map((event) => JSON.stringify(event));
        expect(results).toHaveLength(14);
        expect(results[1]).toContain("succeeded");
        // Proves that page reads really did return the value.
        expect(results[2]).toContain("[secret:canary/key]");
        expect(results[3]).toContain("[secret:canary/key]");
        expect(results[4]).toContain("image/png");
        expect(results[6]).toContain("secret_may_be_visible");
        expect(results[6]).not.toContain("image/png");
        expect(results[8]).toContain("image/png");
        expect(results[9]).toContain("did not keep the exact value");
        expect(results[11]).toContain("use browser_field");
        expect(results[12]).toMatch(/sent\W+false/);
        expect(results[13]).toContain("cannot be held as secrets");

        expect(observed.approvals).toHaveLength(2);
        const card = JSON.stringify(observed.approvals[0]);
        expect(card).toContain(`Page: ${url}`);
        expect(card).toContain("API key");

        const everything = JSON.stringify({
          ...observed,
          hubLogs,
          transcript: session.getAllMessages(),
        });
        expect(everything).not.toContain(value);
        // The page's own reformatted copy, which masking would not recognize.
        expect(everything).not.toContain(value.toUpperCase());
        const pictures = await fs
          .readFile(picturesFile, "utf8")
          .catch(() => undefined);
        // Only the fixture records what its pictures show.
        if (pictures !== undefined) {
          expect(pictures.trim().split("\n")).toHaveLength(2);
          expect(pictures).toContain("•".repeat(value.length));
          expect(pictures).not.toContain(value);
        }
      } finally {
        await hub.disconnectAll();
        web.closeAllConnections();
        web.close();
      }
    },
  );

  it.each(BROWSER_SERVERS)(
    "takes keys from a page in $browser and keeps them out of everything else",
    async ({ args }) => {
      const picturesFile = path.join(cwd, "pictures");
      const key = (name: string) => `${name}-${randomUUID()}`;
      const keys: Record<string, string> = {
        field: key("field"),
        created: key("created"),
        copied: key("copied"),
        first: key("first"),
        second: key("second"),
      };
      const web = createServer((request, response) => {
        const value = keys[request.url!.slice(1)];
        response.setHeader("content-type", value ? "text/plain" : "text/html");
        response.end(value ?? capturePage(keys.field!));
      });
      await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
      const url = `http://127.0.0.1:${(web.address() as AddressInfo).port}/`;
      const hub = createHub();
      const hubLogs: string[] = [];
      hub.onLog = (message) => hubLogs.push(message);
      try {
        await hub.connect([
          {
            name: "browser",
            command: process.execPath,
            args,
            env: { FIXTURE_PICTURES: picturesFile },
            toolPolicy: "allow",
          },
        ]);
        const direct = async (tool: string, input: Record<string, unknown>) => {
          const [block] = (await hub.callTool(`browser__${tool}`, input))
            .content;
          return block?.type === "text" ? block.text : "";
        };
        const pages = await direct("new_page", { url });
        const pageId = Number(/^(\d+): .*127\.0\.0\.1/m.exec(pages)![1]);
        const before = await direct("take_snapshot", { pageId });
        const uid = (name: string) =>
          new RegExp(`uid=(\\S+) (?:textbox|button) "${name}`).exec(
            before,
          )![1]!;

        const browse = (tool: string, input: Record<string, unknown> = {}) => ({
          name: "call_mcp_tool",
          input: { server: "browser", tool, input: { pageId, ...input } },
        });
        const take = (
          name: string,
          browser: Record<string, unknown>,
          timeout_seconds = 10,
        ) => ({
          name: "secret_capture",
          input: {
            name: `canary/${name}`,
            source: "browser",
            browser: { server: "browser", page_id: pageId, ...browser },
            timeout_seconds,
          },
        });
        const cards: { title: string; detail: string }[] = [];
        let confirmations = 0;
        const { observed, session, clipboard } = await runCalls(
          [
            take("created", { click_uid: uid("Create key") }),
            browse("take_snapshot", { verbose: true }),
            browse("take_screenshot"),
            take("copied", { click_uid: uid("Copy key") }),
            take("field", { value_uid: uid("Signing secret") }),
            browse("evaluate_script", {
              function:
                "() => document.querySelector('input').value + document.body.innerHTML",
            }),
            // Two new keys, so AgentLink cannot tell which one was meant.
            take("pair", { click_uid: uid("Create pair") }, 2),
            browse("take_snapshot"),
            browse("take_snapshot"),
          ],
          {
            mcpHub: hub as unknown as ToolDispatchContext["mcpHub"],
            onApprovalRequest: (async (request: (typeof cards)[number]) => {
              cards.push(request);
              if (!request.title.includes("clear of secrets")) return "accept";
              if (++confirmations === 1) return "reject";
              // The user removes the keys from the page, then confirms.
              await direct("evaluate_script", {
                pageId,
                function: "() => { keys.textContent = ''; }",
              });
              return "accept";
            }) as unknown as ToolDispatchContext["onApprovalRequest"],
          },
        );

        for (const name of ["created", "copied", "field"]) {
          expect((await clipboard.read(`canary/${name}`))?.value).toBe(
            keys[name],
          );
        }
        const results = observed.events
          .filter((event) => event.type === "tool_result")
          .map((event) => JSON.stringify(event));
        expect(results).toHaveLength(9);
        expect(results[0]).toContain("browser tools work again");
        expect(results[1]).toContain("[secret:canary/created]");
        expect(results[2]).toContain("image/png");
        expect(results[3]).toContain("browser tools work again");
        expect(results[4]).toContain("browser tools work again");
        expect(results[4]).not.toContain("exposure");
        expect(results[5]).toContain("[secret:canary/field]");
        expect(results[6]).toContain("More than one possible value");
        expect(results[7]).toContain("browser_reads_paused");
        expect(results[8]).toContain("Latest page snapshot");

        expect(cards).toHaveLength(6);
        expect(cards[0]!.detail).toContain(`Page: ${url}`);
        expect(cards[0]!.detail).toContain('Clicks: "Create key"');
        expect(cards[4]!.detail).toContain(`Page: ${url}`);

        const pictures = await fs
          .readFile(picturesFile, "utf8")
          .catch(() => undefined);
        const everything = JSON.stringify({
          ...observed,
          cards,
          hubLogs,
          pictures,
          transcript: session.getAllMessages(),
        });
        for (const value of Object.values(keys)) {
          expect(everything).not.toContain(value);
        }
        // Only the fixture records what its pictures show.
        if (pictures !== undefined) {
          expect(pictures).toContain("[secret:canary/created]");
          expect(pictures).not.toContain("clipboard");
        }
      } finally {
        await hub.disconnectAll();
        web.closeAllConnections();
        web.close();
      }
    },
  );

  /** A real hub connected to the fixture server as `keys`. */
  async function connectFixture() {
    const issuedFile = path.join(cwd, "issued");
    const storedFile = path.join(cwd, "stored");
    const hub = createHub();
    const hubLogs: string[] = [];
    hub.onLog = (message) => hubLogs.push(message);
    const hubStatuses: string[] = [];
    hub.onStatusChange = (servers) => hubStatuses.push(JSON.stringify(servers));
    await hub.connect([
      {
        name: "keys",
        command: process.execPath,
        args: [SECRET_MCP_SERVER],
        env: { FIXTURE_ISSUED: issuedFile, FIXTURE_STORED: storedFile },
      },
    ]);
    const context = { mcpHub: hub as unknown as ToolDispatchContext["mcpHub"] };
    return { hub, hubLogs, hubStatuses, issuedFile, storedFile, context };
  }

  it("sends a held key to a real MCP server and shows it nowhere else", async () => {
    const { hub, hubLogs, hubStatuses, storedFile, context } =
      await connectFixture();
    try {
      const store = (label: string, outcome = "stored") => ({
        server: "keys",
        tool: "store_key",
        input: {
          label,
          headers: ["plain", "Bearer {{secret:canary/key}}"],
          outcome,
        },
      });
      const { observed, session, clipboard } = await runCalls(
        [
          {
            name: "secret_capture",
            input: { name: "canary/key", source: "generate" },
          },
          {
            name: "secret_send",
            input: {
              sends: [
                {
                  command: "cat > sent",
                  secrets: [{ name: "canary/key" }],
                },
                store("{{secret:canary/key}}"),
              ],
            },
          },
          { name: "secret_send", input: { sends: [store("again", "error")] } },
          { name: "secret_send", input: { sends: [store("last", "crash")] } },
        ],
        context,
      );

      const { value } = (await clipboard.read("canary/key"))!;
      const headers = ["plain", `Bearer ${value}`];
      const stored = (await fs.readFile(storedFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown);
      expect(stored).toEqual([
        { label: value, headers, outcome: "stored" },
        { label: "again", headers, outcome: "error" },
        { label: "last", headers, outcome: "crash" },
      ]);
      expect(await fs.readFile(path.join(cwd, "sent"), "utf8")).toBe(value);

      const results = observed.events
        .filter((event) => event.type === "tool_result")
        .map((event) => JSON.stringify(event));
      expect(results[1]).toContain("succeeded");
      // Proves the server really did repeat the value.
      expect(results[1]).toContain("Bearer [secret:canary/key]");
      expect(results[1]).toContain("Withheld because");
      expect(results[2]).toContain("incomplete");
      expect(results[2]).toContain("Bearer [secret:canary/key]");
      expect(results[3]).toContain("unknown");
      expect(observed.approvals).toHaveLength(3);
      const cards = JSON.stringify(observed.approvals);
      expect(cards).toContain("Bearer {{secret:canary/key}}");
      // The hub reports a crash with the server's error output.
      await vi.waitFor(() =>
        expect(hubLogs.join("\n")).toContain("MCP process closed"),
      );

      const everything = JSON.stringify({
        ...observed,
        hubLogs,
        hubStatuses,
        transcript: session.getAllMessages(),
      });
      expect(everything).not.toContain(value);
      // The middle of the value in the server's base64 copy, at any alignment.
      for (const padding of ["", "x", "xx"]) {
        expect(everything).not.toContain(
          Buffer.from(`${padding}${value}`).toString("base64").slice(8, 48),
        );
      }
    } finally {
      await hub.disconnectAll();
    }
  });

  it("applies MCP access rules and always asks before an MCP send", async () => {
    const callTool = vi.fn(async () => ({
      content: [{ type: "text", text: "ok" }],
      mcpMeta: { content: [] },
    }));
    const clipboard = new SecretClipboard(undefined);
    await clipboard.put({ name: "k", value: "synthetic-value", source: "s" });
    const hooks: unknown[][] = [];
    let command = "first";
    let onCard = () => {};
    let cards = 0;
    const send = async (
      context: Record<string, unknown> = {},
      server = "keys",
    ) => {
      const runtime = createAgentToolRuntime({
        approvalManager: { isMcpApproved: () => true },
        approvalPanel: {},
        sessionId: "s",
        extensionUri: { fsPath: cwd },
        secretTools: new SecretToolHost({
          clipboard,
          isEnabled: () => true,
          promptForSecret: async () => undefined,
        }),
        mcpToolInvocationProvider: {
          getToolDefs: () => [{ name: "keys__store" }],
          getServerConfig: () => ({ toolPolicy: "allow", command }),
          callTool,
        },
        hookRuntime: {
          preToolUse: async (...args: unknown[]) => {
            hooks.push(args);
            return { additionalContext: [] };
          },
          postToolUse: async () => ({ additionalContext: [], feedback: [] }),
        },
        onApprovalRequest: async () => {
          cards++;
          onCard();
          return "accept";
        },
      } as unknown as ToolDispatchContext);
      const input = { value: "{{secret:k}}" };
      const result = await runtime.executeTool({
        name: "secret_send",
        input: { sends: [{ server, tool: "store", input }] },
        context: { sessionId: "s", mode: "code", ...context },
      } as unknown as Parameters<typeof runtime.executeTool>[0]);
      return JSON.stringify(result.content);
    };

    expect(await send({ mcpServerScope: new Set(["other"]) })).toContain(
      "tool_not_in_mode",
    );
    expect(await send({ skillAllowedTools: ["secret_send"] })).toContain(
      "not allowed by the active skill",
    );
    expect(await send({}, "absent")).toContain("MCP tool not found");
    expect(cards).toBe(0);

    onCard = () => {
      command = "second";
    };
    expect(await send()).toContain("not_run");
    expect(callTool).not.toHaveBeenCalled();

    expect(await send()).toContain("succeeded");
    expect(await send()).toContain("succeeded");
    expect(cards).toBe(3);
    expect(callTool).toHaveBeenLastCalledWith(
      expect.objectContaining({
        toolName: "keys__store",
        input: { value: "synthetic-value" },
      }),
    );
    // Hooks that match MCP calls run, and see only the placeholder.
    expect(hooks.at(-1)).toContainEqual(["call_mcp_tool"]);
    expect(JSON.stringify(hooks)).not.toContain("synthetic-value");
  });

  it("holds keys from a real MCP server without showing any of its results", async () => {
    const { hub, hubLogs, issuedFile, context } = await connectFixture();
    try {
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
        context,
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
