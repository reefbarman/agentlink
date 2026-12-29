import * as fs from "fs/promises";
import * as mcpConfig from "./mcpConfig.js";
import * as os from "os";
import * as path from "path";
import type * as vscode from "vscode";

import type { CallToolResult, Tool } from "@modelcontextprotocol/client";
import {
  ProtocolError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  parseErrorResponse,
} from "@modelcontextprotocol/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MCP_SESSION_CONTEXT_EXTENSION } from "@agentlink/node-host";
import { McpClientHub } from "./McpClientHub.js";
import { McpOAuthProvider } from "./McpOAuthProvider.js";
import type { McpServerConfig } from "./mcpConfig.js";
import { PassThrough } from "node:stream";
import { createHash } from "crypto";
import { isWorkspaceMcpRuntimeConfigCurrent } from "./agentPluginMcpRuntime.js";

interface Page<T> {
  items: T[];
  nextCursor?: string;
}

const mocks = vi.hoisted(() => ({
  clientInfo: undefined as unknown,
  sseTransportOptions: undefined as
    | {
        fetch?: typeof globalThis.fetch;
        requestInit?: RequestInit;
      }
    | undefined,
  httpTransportOptions: undefined as
    | {
        authProvider?: McpOAuthProvider;
        fetch?: typeof globalThis.fetch;
        requestInit?: RequestInit;
      }
    | undefined,
  pluginSseUrl: undefined as URL | undefined,
  pluginSseTransportOptions: undefined as
    | {
        mcpFetch: typeof globalThis.fetch;
        oauthFetch: typeof globalThis.fetch;
      }
    | undefined,
  stdioTransportOptions: undefined as
    | {
        command?: string;
        args?: string[];
        env?: Record<string, string>;
        cwd?: string;
        stderr?: string;
      }
    | undefined,
  clientOptions: undefined as
    | {
        capabilities?: Record<string, unknown>;
        listChanged?: Record<
          string,
          { autoRefresh?: boolean; onChanged: (...args: unknown[]) => void }
        >;
      }
    | undefined,
  listTools: vi.fn(),
  listResources: vi.fn(),
  listPrompts: vi.fn(),
  getPrompt: vi.fn(),
  complete: vi.fn(),
  request: vi.fn(),
  callTool: vi.fn<(...args: unknown[]) => Promise<CallToolResult>>(
    async () => ({ content: [] }),
  ),
  connect: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  serverCapabilities: undefined as Record<string, unknown> | undefined,
  stdioTransports: [] as Array<{ onclose?: () => void; stderr: PassThrough }>,
  fetch: vi.fn<typeof fetch>(),
}));

vi.mock("../util/httpDispatcher.js", () => ({
  agentLinkLongPollingFetch: mocks.fetch,
}));

vi.mock("vscode", async () => {
  return vi.importActual<typeof import("../__mocks__/vscode.js")>(
    "../__mocks__/vscode.js",
  );
});

vi.mock("@modelcontextprotocol/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@modelcontextprotocol/client")>()),
  SSEClientTransport: class MockSseClientTransport {
    onclose?: () => void;

    constructor(
      _url: URL,
      options:
        | { fetch?: typeof globalThis.fetch; requestInit?: RequestInit }
        | undefined,
    ) {
      mocks.sseTransportOptions = options;
    }
  },
  StreamableHTTPClientTransport: class MockHttpClientTransport {
    onclose?: () => void;

    constructor(
      _url: URL,
      options:
        | { fetch?: typeof globalThis.fetch; requestInit?: RequestInit }
        | undefined,
    ) {
      mocks.httpTransportOptions = options;
    }
  },
  Client: class MockClient {
    constructor(info: unknown, options: typeof mocks.clientOptions) {
      mocks.clientInfo = info;
      mocks.clientOptions = options;
    }

    async connect(transport: unknown): Promise<void> {
      await mocks.connect.call(transport);
    }
    async close(): Promise<void> {
      await mocks.close();
    }
    // A 2025-era connection: no negotiated modern era or listen stream.
    getProtocolEra(): "legacy" {
      return "legacy";
    }
    getNegotiatedProtocolVersion(): string {
      return "2025-11-25";
    }
    getDiscoverResult(): undefined {
      return undefined;
    }
    getServerCapabilities(): Record<string, unknown> | undefined {
      return mocks.serverCapabilities;
    }
    readonly autoOpenedSubscription = undefined;
    async listTools(params?: { cursor?: string }): Promise<unknown> {
      return mocks.listTools(params);
    }
    async listResources(params?: { cursor?: string }): Promise<unknown> {
      return mocks.listResources(params);
    }
    async listPrompts(params?: { cursor?: string }): Promise<unknown> {
      return mocks.listPrompts(params);
    }
    async getPrompt(...args: unknown[]): Promise<unknown> {
      return mocks.getPrompt(...args);
    }
    async complete(...args: unknown[]): Promise<unknown> {
      return mocks.complete(...args);
    }
    async callTool(...args: unknown[]): Promise<unknown> {
      return mocks.callTool(...args);
    }
    async request(
      request: { method: string; params?: { cursor?: string } },
      ...rest: unknown[]
    ): Promise<unknown> {
      // The hub fetches catalog pages as raw one-argument list requests;
      // requests with an explicit result schema stay on mocks.request.
      if (rest.length === 0) {
        if (request.method === "tools/list")
          return mocks.listTools(request.params);
        if (request.method === "resources/list")
          return mocks.listResources(request.params);
        if (request.method === "prompts/list")
          return mocks.listPrompts(request.params);
      }
      return mocks.request(request, ...rest);
    }
    setRequestHandler(): void {}
    setNotificationHandler(): void {}
  },
}));

vi.mock("@modelcontextprotocol/client/stdio", () => ({
  StdioClientTransport: class MockStdioClientTransport {
    onclose?: () => void;
    stderr = new PassThrough();

    constructor(options: typeof mocks.stdioTransportOptions) {
      mocks.stdioTransportOptions = options;
      mocks.stdioTransports.push(this);
    }
  },
}));
vi.mock("./AgentPluginSseClientTransport.js", () => ({
  AgentPluginSseClientTransport: class MockAgentPluginSseClientTransport {
    onclose?: () => void;

    constructor(
      url: URL,
      options: {
        mcpFetch: typeof globalThis.fetch;
        oauthFetch: typeof globalThis.fetch;
      },
    ) {
      mocks.pluginSseUrl = url;
      mocks.pluginSseTransportOptions = options;
    }
  },
}));
class FakeMemento implements vscode.Memento {
  get<T>(_key: string): T | undefined;
  get<T>(_key: string, defaultValue: T): T;
  get<T>(_key: string, defaultValue?: T): T | undefined {
    return defaultValue;
  }
  async update(): Promise<void> {}
  keys(): readonly string[] {
    return [];
  }
}

const config: McpServerConfig = {
  name: "fixture",
  type: "stdio",
  command: "node",
  args: ["fixture.js"],
};

function tool(name: string): Tool {
  return { name, inputSchema: { type: "object", properties: {} } };
}

function resource(name: string) {
  return { name, uri: `file:///${name}` };
}

function prompt(name: string) {
  return { name };
}

function setCatalogPages<T>(
  mock: ReturnType<typeof vi.fn>,
  key: "tools" | "resources" | "prompts",
  pages: Record<string, Page<T>>,
): void {
  mock.mockImplementation(async (params?: { cursor?: string }) => {
    const page = pages[params?.cursor ?? "first"];
    if (!page) throw new Error(`Unexpected ${key} cursor ${params?.cursor}`);
    return { [key]: page.items, nextCursor: page.nextCursor };
  });
}

function nextConnected(hub: McpClientHub): Promise<void> {
  return new Promise((resolve) => {
    const previous = hub.onStatusChange;
    hub.onStatusChange = (infos) => {
      previous?.(infos);
      if (
        infos.length > 0 &&
        infos.every((info) => info.status === "connected")
      ) {
        hub.onStatusChange = previous;
        resolve();
      }
    };
  });
}

async function flushRefresh(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await vi.waitFor(() => {
    expect(mocks.listTools).not.toHaveBeenCalledTimes(1);
  });
}

describe("McpClientHub protocol correctness", () => {
  it("passes forced DCR through VS Code connect and reauthentication", async () => {
    const hub = new McpClientHub(new FakeMemento());
    const reauth = vi
      .spyOn(McpOAuthProvider.prototype, "forceReauth")
      .mockResolvedValue(undefined);
    try {
      await hub.connect([
        {
          name: "records",
          type: "http",
          url: "https://example.test/mcp",
          oauthForceDcr: true,
        },
      ]);
      const provider = mocks.httpTransportOptions?.authProvider;
      expect(provider).toBeInstanceOf(McpOAuthProvider);
      expect(provider?.clientMetadataUrl).toBeUndefined();

      await hub.reauthenticateServer("records");
      expect(reauth).toHaveBeenCalledOnce();
      expect(reauth.mock.contexts[0]).toHaveProperty(
        "clientMetadataUrl",
        undefined,
      );
    } finally {
      reauth.mockRestore();
      await hub.disconnectAll();
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.clientInfo = undefined;
    mocks.clientOptions = undefined;
    mocks.serverCapabilities = undefined;
    mocks.sseTransportOptions = undefined;
    mocks.httpTransportOptions = undefined;
    mocks.pluginSseUrl = undefined;
    mocks.pluginSseTransportOptions = undefined;
    mocks.stdioTransportOptions = undefined;
    mocks.stdioTransports.length = 0;
    mocks.connect.mockReset();
    mocks.connect.mockResolvedValue(undefined);
    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [] },
    });
    setCatalogPages(mocks.listResources, "resources", {
      first: { items: [] },
    });
    setCatalogPages(mocks.listPrompts, "prompts", {
      first: { items: [] },
    });
  });

  it("reports an incomplete server without blocking the valid ones", async () => {
    const hub = new McpClientHub(new FakeMemento());
    const incomplete: McpServerConfig = { name: "incomplete", type: "stdio" };
    const error = "Server 'incomplete' is stdio but missing 'command'";
    try {
      await hub.connect([incomplete, config]);
      expect(hub.getServerInfos()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "incomplete",
            status: "error",
            error,
          }),
          expect.objectContaining({ name: "fixture", status: "connected" }),
        ]),
      );

      await hub.reconnectServer("incomplete");
      expect(
        hub.getServerInfos().find((info) => info.name === "incomplete"),
      ).toMatchObject({ status: "error", error });
    } finally {
      await hub.disconnectAll();
    }
  });

  it.each([true, false])(
    "fetches user prompts and completes arguments, session extension=%s",
    async (extension) => {
      mocks.serverCapabilities = {
        prompts: {},
        completions: {},
        ...(extension
          ? { extensions: { [MCP_SESSION_CONTEXT_EXTENSION]: {} } }
          : {}),
      };
      setCatalogPages(mocks.listPrompts, "prompts", {
        first: { items: [prompt("ask")] },
      });
      mocks.getPrompt.mockResolvedValue({
        messages: [
          { role: "user", content: { type: "text", text: "Question marker" } },
          {
            role: "assistant",
            content: {
              type: "resource",
              resource: { uri: "test://data", text: "Resource marker" },
            },
          },
        ],
      });
      mocks.complete.mockResolvedValue({
        completion: { values: ["tab-2"], hasMore: false },
      });
      const hub = new McpClientHub(new FakeMemento(), "9.8.7");
      await hub.connect([config]);
      const sessionContext = {
        sessionId: "prompt-boundary-marker",
        label: "tab-1",
        kind: "foreground" as const,
      };
      expect(
        await hub.getPromptMessages(
          "fixture",
          "ask",
          { to: "tab-2" },
          { sessionContext },
        ),
      ).toMatchObject({
        ok: true,
        messages: [
          { role: "user", text: "Question marker" },
          { role: "assistant", text: "Resource marker" },
        ],
      });
      expect(
        await hub.completePromptArgument(
          "fixture",
          "ask",
          { name: "to", value: "tab" },
          { question: "marker" },
          { sessionContext },
        ),
      ).toEqual({ values: ["tab-2"], hasMore: false });
      const meta = extension
        ? { _meta: { [MCP_SESSION_CONTEXT_EXTENSION]: sessionContext } }
        : {};
      expect(mocks.getPrompt).toHaveBeenCalledWith({
        name: "ask",
        arguments: { to: "tab-2" },
        ...meta,
      });
      expect(mocks.complete).toHaveBeenCalledWith(
        {
          ref: { type: "ref/prompt", name: "ask" },
          argument: { name: "to", value: "tab" },
          context: { arguments: { question: "marker" } },
          ...meta,
        },
        { timeout: 5_000 },
      );
      await hub.disconnectAll();
    },
  );

  it("does not send completion requests without the capability or for unknown prompts", async () => {
    const hub = new McpClientHub(new FakeMemento(), "9.8.7");
    await hub.connect([config]);
    expect(
      await hub.completePromptArgument("fixture", "missing", {
        name: "to",
        value: "",
      }),
    ).toEqual({ values: [], hasMore: false });
    expect(await hub.getPromptMessages("fixture", "missing", {})).toMatchObject(
      { ok: false },
    );
    expect(mocks.complete).not.toHaveBeenCalled();
    expect(mocks.getPrompt).not.toHaveBeenCalled();
    await hub.disconnectAll();
  });

  it("uses installed identity, truthful capabilities, and complete paginated catalogs", async () => {
    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [tool("one")], nextCursor: "tools-2" },
      "tools-2": { items: [tool("two")] },
    });
    setCatalogPages(mocks.listResources, "resources", {
      first: { items: [resource("one")], nextCursor: "resources-2" },
      "resources-2": { items: [resource("two")] },
    });
    setCatalogPages(mocks.listPrompts, "prompts", {
      first: { items: [prompt("one")], nextCursor: "prompts-2" },
      "prompts-2": { items: [prompt("two")] },
    });

    const hub = new McpClientHub(new FakeMemento(), "9.8.7");
    await hub.connect([config]);

    expect(mocks.clientInfo).toEqual({
      name: "agentlink",
      title: "AgentLink",
      version: "9.8.7",
    });
    expect(mocks.clientOptions?.capabilities).toEqual({
      elicitation: { form: { applyDefaults: true }, url: {} },
      extensions: { [MCP_SESSION_CONTEXT_EXTENSION]: {} },
    });
    expect(mocks.clientOptions?.capabilities).not.toHaveProperty("roots");
    expect(mocks.clientOptions?.capabilities).not.toHaveProperty("sampling");
    expect(mocks.clientOptions?.listChanged).toEqual({
      tools: expect.objectContaining({ autoRefresh: false }),
      resources: expect.objectContaining({ autoRefresh: false }),
      prompts: expect.objectContaining({ autoRefresh: false }),
    });
    expect(mocks.listTools).toHaveBeenNthCalledWith(1, undefined);
    expect(mocks.listTools).toHaveBeenNthCalledWith(2, { cursor: "tools-2" });
    expect(mocks.listResources).toHaveBeenNthCalledWith(2, {
      cursor: "resources-2",
    });
    expect(mocks.listPrompts).toHaveBeenNthCalledWith(2, {
      cursor: "prompts-2",
    });
    expect(hub.getToolNames()).toEqual(["fixture__one", "fixture__two"]);
    expect(hub.getAllResources().map((item) => item.name)).toEqual([
      "one",
      "two",
    ]);
    expect(hub.getAllPrompts().map((item) => item.name)).toEqual([
      "one",
      "two",
    ]);
  });

  it("defers cache-cold mcp-remote until that server is used", async () => {
    const configDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-mcp-remote-cold-"),
    );
    const remoteConfig: McpServerConfig = {
      name: "datadog",
      type: "stdio",
      command: "npx",
      args: [
        "-y",
        "mcp-remote@latest",
        "https://mcp.datadoghq.com/api/unstable/mcp-server/mcp",
      ],
      env: { MCP_REMOTE_CONFIG_DIR: configDirectory },
    };
    const hub = new McpClientHub(new FakeMemento());

    try {
      await hub.connect([remoteConfig]);

      expect(mocks.connect).not.toHaveBeenCalled();
      expect(hub.getServerConfig("datadog")).toEqual(remoteConfig);
      expect(hub.getServerInfos()).toMatchObject([
        {
          name: "datadog",
          status: "disconnected",
          error: expect.stringContaining("uses this server"),
        },
      ]);

      expect(await hub.activatePendingServer("datadog")).toBe(true);
      expect(mocks.connect).toHaveBeenCalledTimes(1);
      expect(hub.getServerInfos()[0]?.status).toBe("connected");

      expect(await hub.activatePendingServer("datadog")).toBe(true);
      expect(mocks.connect).toHaveBeenCalledTimes(1);
    } finally {
      await hub.disconnectAll();
      await fs.rm(configDirectory, { recursive: true, force: true });
    }
  });

  it("starts cache-warm mcp-remote during background connection", async () => {
    const configDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), "agentlink-mcp-remote-warm-"),
    );
    const serverUrl = "https://mcp.example.test/service";
    const resource = "https://api.example.test/";
    const headers = { Authorization: "Bearer fixture", "X-Tenant": "demo" };
    const authorizeParams = { audience: "datadog", prompt: "consent" };
    const clientMetadataUrl = "https://client.example.test/metadata.json";
    const tokenEndpoint = "https://auth.example.test/token";
    const parts = [
      serverUrl,
      resource,
      JSON.stringify(authorizeParams, Object.keys(authorizeParams).sort()),
      JSON.stringify(headers, Object.keys(headers).sort()),
      clientMetadataUrl,
      tokenEndpoint,
    ];
    const serverHash = createHash("md5").update(parts.join("|")).digest("hex");
    const cacheDirectory = path.join(configDirectory, "mcp-remote-v1");
    await fs.mkdir(cacheDirectory);
    await fs.writeFile(
      path.join(cacheDirectory, `${serverHash}_tokens.json`),
      JSON.stringify({
        access_token: "cached-access",
        refresh_token: "cached-refresh",
        expires_at: Date.now() - 60_000,
      }),
    );
    const hub = new McpClientHub(new FakeMemento());

    try {
      await hub.connect([
        {
          name: "warm",
          type: "stdio",
          command: "mcp-remote",
          args: [
            serverUrl,
            "--resource",
            resource,
            "--authorize-param",
            "prompt=consent",
            "--authorize-param",
            "audience=datadog",
            "--header",
            "X-Tenant:demo",
            "--header",
            "Authorization: Bearer fixture",
            "--client-metadata-url",
            clientMetadataUrl,
            "--client-credentials",
            "--token-endpoint",
            tokenEndpoint,
          ],
          env: { MCP_REMOTE_CONFIG_DIR: configDirectory },
        },
      ]);

      expect(mocks.connect).toHaveBeenCalledTimes(1);
      expect(hub.getServerInfos()[0]?.status).toBe("connected");
    } finally {
      await hub.disconnectAll();
      await fs.rm(configDirectory, { recursive: true, force: true });
    }
  });

  it("pauses a failed mcp-remote startup without scheduling a retry", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    mocks.connect.mockImplementation(async function (this: {
      stderr: PassThrough;
    }) {
      this.stderr.write("upstream returned 503\nrefresh_token=split-");
      this.stderr.write(
        "credential\nhttps://auth.example.test/callback?code=private-code\n",
      );
      throw new Error("proxy startup failed");
    });

    try {
      await hub.connect(
        [
          {
            name: "remote",
            type: "stdio",
            command: "mcp-remote",
            args: ["https://mcp.example.test/service"],
          },
        ],
        { interactiveServerNames: new Set(["remote"]) },
      );

      expect(mocks.connect).toHaveBeenCalledTimes(1);
      expect(hub.getServerInfos()[0]).toMatchObject({
        status: "error",
        error: expect.stringContaining("Automatic startup retries are paused"),
      });
      const error = hub.getServerInfos()[0]?.error;
      expect(error).toContain("proxy startup failed");
      expect(error).toContain("upstream returned 503");
      expect(error).not.toContain("split-credential");
      expect(error).not.toContain("private-code");
      expect(mocks.stdioTransportOptions?.stderr).toBe("pipe");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(mocks.connect).toHaveBeenCalledTimes(1);
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it("omits oversized startup output rather than exposing partially captured credentials", async () => {
    const hub = new McpClientHub(new FakeMemento());
    mocks.connect.mockImplementation(async function (this: {
      stderr: PassThrough;
    }) {
      this.stderr.write("refresh_token=private-");
      this.stderr.write("credential".repeat(4000));
      throw new Error("Connection closed");
    });
    try {
      await hub.connect(
        [
          {
            name: "remote",
            command: "mcp-remote",
            args: ["https://mcp.example.test/service"],
          },
        ],
        {
          interactiveServerNames: new Set(["remote"]),
        },
      );
      const error = hub.getServerInfos()[0]?.error;
      expect(error).toContain("Connection closed");
      expect(error).toContain("output exceeded the diagnostic limit");
      expect(error).not.toContain("private-");
      expect(error?.length).toBeLessThan(9000);
    } finally {
      await hub.disconnectAll();
    }
  });

  it("reconnects mcp-remote after a previously healthy transport drops", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    const onLog = vi.fn();
    hub.onLog = onLog;

    try {
      await hub.connect(
        [
          {
            name: "remote",
            type: "stdio",
            command: "mcp-remote",
            args: ["https://mcp.example.test/service"],
          },
        ],
        { interactiveServerNames: new Set(["remote"]) },
      );
      expect(mocks.connect).toHaveBeenCalledTimes(1);

      mocks.stdioTransports[0]?.stderr.write(
        "runtime crashed: refresh_token=private-runtime-token",
      );
      mocks.stdioTransports[0]?.onclose?.();
      expect(hub.getServerInfos()[0]?.error).toContain("runtime crashed");
      expect(JSON.stringify(onLog.mock.calls)).toContain("runtime crashed");
      expect(JSON.stringify(onLog.mock.calls)).not.toContain(
        "private-runtime-token",
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => {
        expect(mocks.connect).toHaveBeenCalledTimes(2);
        expect(hub.getServerInfos()[0]?.status).toBe("connected");
      });
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it.each(["node", "mcp-remote"])(
    "bounds successful connect-then-crash loops for %s and allows manual recovery",
    async (command) => {
      vi.useFakeTimers();
      const hub = new McpClientHub(new FakeMemento());
      const onLog = vi.fn();
      hub.onLog = onLog;
      const crashConfig = {
        ...config,
        command,
        args:
          command === "mcp-remote"
            ? ["https://mcp.example.test/service"]
            : config.args,
      };
      try {
        await hub.connect([crashConfig], {
          interactiveServerNames: new Set([config.name]),
        });
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          mocks.stdioTransports.at(-1)?.onclose?.();
          const delay = 1_000 * 2 ** (attempt - 1);
          await vi.advanceTimersByTimeAsync(delay - 1);
          expect(mocks.connect).toHaveBeenCalledTimes(attempt);
          const connected = nextConnected(hub);
          await vi.advanceTimersByTimeAsync(1);
          await connected;
          expect(mocks.connect).toHaveBeenCalledTimes(attempt + 1);
          expect(hub.getServerInfos()[0]?.status).toBe("connected");
        }
        mocks.stdioTransports.at(-1)?.onclose?.();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(mocks.connect).toHaveBeenCalledTimes(6);
        expect(hub.getServerInfos()[0]?.status).toBe("disconnected");
        expect(JSON.stringify(onLog.mock.calls)).toContain(
          "automatic reconnect limit reached",
        );
        await hub.reconnectServer(config.name);
        expect(mocks.connect).toHaveBeenCalledTimes(7);
        mocks.stdioTransports.at(-1)?.onclose?.();
        const connected = nextConnected(hub);
        await vi.advanceTimersByTimeAsync(1_000);
        await connected;
        expect(mocks.connect).toHaveBeenCalledTimes(8);
      } finally {
        await hub.disconnectAll();
        vi.useRealTimers();
      }
    },
  );

  it("resets the reconnect budget only after a stable connection", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    try {
      await hub.connect([config]);
      mocks.stdioTransports.at(-1)?.onclose?.();
      const firstRecovery = nextConnected(hub);
      await vi.advanceTimersByTimeAsync(1_000);
      await firstRecovery;
      await vi.advanceTimersByTimeAsync(59_999);
      mocks.stdioTransports.at(-1)?.onclose?.();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(mocks.connect).toHaveBeenCalledTimes(2);
      const secondRecovery = nextConnected(hub);
      await vi.advanceTimersByTimeAsync(1);
      await secondRecovery;
      expect(mocks.connect).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      mocks.stdioTransports.at(-1)?.onclose?.();
      const thirdRecovery = nextConnected(hub);
      await vi.advanceTimersByTimeAsync(1_000);
      await thirdRecovery;
      expect(mocks.connect).toHaveBeenCalledTimes(4);
      expect(hub.getServerInfos()[0]?.status).toBe("connected");
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it.each(["disabled", "changed", "removed"])(
    "does not start a scheduled retry after the configuration is %s",
    async (change) => {
      vi.useFakeTimers();
      const workspaceProjects = [
        {
          projectId: "retry-project",
          displayName: "Retry project",
          rootPath: "/fixture/retry-project",
        },
      ];
      const loadConfigs = vi
        .spyOn(mcpConfig, "loadWorkspaceMcpConfigs")
        .mockResolvedValue([config]);
      const isConfigCurrent = vi.fn((candidate: McpServerConfig) =>
        isWorkspaceMcpRuntimeConfigCurrent(candidate, {
          workspaceProjects,
          requestingScope: {
            schemaVersion: 1,
            kind: "project",
            ...workspaceProjects[0]!,
            workspaceFolderUri: "file:///fixture/retry-project",
          },
        }),
      );
      const hub = new McpClientHub(new FakeMemento(), "unknown", {
        isConfigCurrent,
      });
      try {
        await hub.connect([config]);
        mocks.stdioTransports.at(-1)?.onclose?.();
        loadConfigs.mockResolvedValue(
          change === "removed"
            ? []
            : [
                {
                  ...config,
                  ...(change === "disabled"
                    ? { disabled: true }
                    : { command: "replacement" }),
                },
              ],
        );
        await vi.advanceTimersByTimeAsync(120_000);
        expect(isConfigCurrent).toHaveBeenCalledTimes(2);
        expect(loadConfigs).toHaveBeenLastCalledWith(workspaceProjects);
        expect(mocks.connect).toHaveBeenCalledTimes(1);
        expect(mocks.stdioTransports).toHaveLength(1);
        expect(hub.getServerInfos()).toEqual([]);
      } finally {
        await hub.disconnectAll();
        loadConfigs.mockRestore();
        vi.useRealTimers();
      }
    },
  );

  it("cancels a pending reconnect on disconnect", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    try {
      await hub.connect([config]);
      mocks.stdioTransports.at(-1)?.onclose?.();
      await hub.disconnectAll();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(mocks.connect).toHaveBeenCalledTimes(1);
      expect(hub.getServerInfos()).toEqual([]);
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it("logs a failed scheduled reconnect instead of leaving the rejection unhandled", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    const onLog = vi.fn();
    hub.onLog = onLog;

    try {
      await hub.connect(
        [
          {
            name: "remote",
            type: "stdio",
            command: "mcp-remote",
            args: ["https://mcp.example.test/service"],
          },
        ],
        { interactiveServerNames: new Set(["remote"]) },
      );
      // The CLI crashed when a timer retry was denied by host policy.
      vi.spyOn(
        hub as unknown as { performConnectServer: () => Promise<void> },
        "performConnectServer",
      ).mockRejectedValueOnce(
        new Error("MCP server 'remote' connection denied by host policy"),
      );
      mocks.stdioTransports[0]?.onclose?.();
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() =>
        expect(JSON.stringify(onLog.mock.calls)).toContain(
          "scheduled reconnect failed",
        ),
      );
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it.each(["sse", "streamable-http"] as const)(
    "uses the long-poll fetch for %s transports",
    async (type) => {
      const hub = new McpClientHub();
      await hub.connect([
        {
          name: "fixture",
          type,
          url: "https://example.test/mcp",
        },
      ]);

      const options =
        type === "sse" ? mocks.sseTransportOptions : mocks.httpTransportOptions;
      expect(options?.fetch).toEqual(expect.any(Function));
    },
  );

  it.each(["sse", "streamable-http"] as const)(
    "forwards caller and connection cancellation to the %s fetch consumer",
    async (type) => {
      const fetchMock = mocks.fetch.mockResolvedValue(new Response());
      const hub = new McpClientHub();
      try {
        await hub.connect([
          { name: "cancel-fetch", type, url: "https://mcp.example/cancel" },
        ]);
        const options =
          type === "sse"
            ? mocks.sseTransportOptions
            : mocks.httpTransportOptions;
        const caller = new AbortController();
        await options!.fetch!("https://mcp.example/cancel", {
          signal: caller.signal,
        });
        const firstSignal = fetchMock.mock.calls[0][1]!.signal!;
        expect(firstSignal.aborted).toBe(false);
        caller.abort();
        expect(firstSignal.aborted).toBe(true);
        await options!.fetch!("https://mcp.example/cancel");
        const secondSignal = fetchMock.mock.calls[1][1]!.signal!;
        expect(secondSignal.aborted).toBe(false);
        await hub.disconnectAll();
        expect(secondSignal.aborted).toBe(true);
      } finally {
        await hub.disconnectAll();
        fetchMock.mockReset();
      }
    },
  );

  it("passes a safe OAuth registration rejection through the configured HTTP fetch", async () => {
    const hub = new McpClientHub();
    const log = vi.fn();
    hub.onLog = log;
    await hub.connect([
      {
        name: "staff-admin-dev",
        type: "http",
        url: "https://mcp.example.test/admin-mcp",
      },
    ]);
    mocks.fetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "invalid_client_metadata",
          error_description:
            "Unsupported client authentication method, secret=hidden",
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      ),
    );

    const response = await mocks.httpTransportOptions!.fetch!(
      "https://auth.example.test/register?code=hidden",
      { method: "POST", headers: { "content-type": "application/json" } },
    );
    const error = await parseErrorResponse(response);
    expect(error.message).toContain("unsupported_client_authentication_method");
    expect(error.message).not.toContain("hidden");
    expect(log).toHaveBeenCalledWith(
      "[mcp:staff-admin-dev] oauth endpoint=registration status=400 error=invalid_client_metadata description=unsupported_client_authentication_method",
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("hidden");
    await hub.disconnectAll();
  });

  it("keeps native HTTP transports on the stock SDK path", async () => {
    const hub = new McpClientHub();
    await hub.connect([
      {
        name: "native-sse",
        type: "sse",
        url: "https://example.test/events",
        headers: { "X-Native": "sse" },
      },
      {
        name: "native-http",
        type: "streamable-http",
        url: "https://example.test/mcp",
        headers: { "X-Native": "http" },
      },
    ]);

    expect(mocks.sseTransportOptions).toMatchObject({
      fetch: expect.any(Function),
      requestInit: { headers: { "X-Native": "sse" } },
    });
    expect(mocks.httpTransportOptions).toMatchObject({
      fetch: expect.any(Function),
      requestInit: { headers: { "X-Native": "http" } },
    });
    expect(mocks.pluginSseTransportOptions).toBeUndefined();
  });

  it("uses the dedicated SSE transport and origin-bound fetches for plugin HTTP servers", async () => {
    const provenance = {
      kind: "agent-plugin" as const,
      scope: { kind: "global" as const },
      installInstanceId: "install-a",
      packageDigest: "a".repeat(64),
      portableServerName: "fixture",
      runtimeServerName: "fixture",
    };
    const hub = new McpClientHub();
    await hub.connect([
      {
        name: "plugin-sse",
        type: "sse",
        url: "https://example.test/events",
        headers: { "X-Plugin": "sse" },
        provenance,
      },
      {
        name: "plugin-http",
        type: "streamable-http",
        url: "https://example.test/mcp",
        headers: { "X-Plugin": "http" },
        provenance: {
          ...provenance,
          portableServerName: "http",
          runtimeServerName: "plugin-http",
        },
      },
    ]);

    expect(mocks.pluginSseUrl?.href).toBe("https://example.test/events");
    expect(mocks.pluginSseTransportOptions).toMatchObject({
      mcpFetch: expect.any(Function),
      oauthFetch: expect.any(Function),
    });
    expect(mocks.pluginSseTransportOptions?.mcpFetch).not.toBe(
      mocks.pluginSseTransportOptions?.oauthFetch,
    );
    expect(mocks.sseTransportOptions).toBeUndefined();
    expect(mocks.httpTransportOptions).toMatchObject({
      fetch: expect.any(Function),
      requestInit: undefined,
    });
  });

  it("isolates a plugin HTTP transport construction failure from sibling servers", async () => {
    const hub = new McpClientHub();
    await hub.connect([
      {
        name: "invalid-plugin",
        type: "streamable-http",
        url: "http://example.test/mcp",
        provenance: {
          kind: "agent-plugin",
          scope: { kind: "global" },
          installInstanceId: "install-a",
          packageDigest: "a".repeat(64),
          portableServerName: "invalid",
          runtimeServerName: "invalid-plugin",
        },
      },
      config,
    ]);

    expect(hub.getServerInfos()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "invalid-plugin",
          status: "error",
          error: expect.stringContaining("Plain HTTP is allowed only"),
        }),
        expect.objectContaining({ name: "fixture", status: "connected" }),
      ]),
    );
  });

  it("launches plugin stdio with its bounded environment and cwd", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([
      {
        ...config,
        env: { FIXTURE: "yes" },
        cwd: "/plugin/data/runtime",
        pluginRoot: "/plugin/package",
        pluginData: "/plugin/data",
        provenance: {
          kind: "agent-plugin",
          scope: { kind: "global" },
          installInstanceId: "install-a",
          packageDigest: "a".repeat(64),
          portableServerName: "fixture",
          runtimeServerName: "fixture",
        },
      },
    ]);

    expect(mocks.stdioTransportOptions).toMatchObject({
      command: "node",
      args: ["fixture.js"],
      cwd: "/plugin/data/runtime",
      env: {
        FIXTURE: "yes",
        PLUGIN_ROOT: "/plugin/package",
        PLUGIN_DATA: "/plugin/data",
      },
    });
  });

  it("redacts the actual plugin process environment from startup diagnostics", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    vi.spyOn(hub as any, "resolveStdioEnvironment").mockReturnValue({
      GH_PAT: "resolved-plugin-credential",
    });
    mocks.connect.mockImplementation(async function (this: {
      stderr: PassThrough;
    }) {
      this.stderr.write("plugin failed: resolved-plugin-credential");
      throw new Error("Connection closed");
    });
    try {
      await hub.connect([
        {
          ...config,
          pluginRoot: "/plugin/package",
          pluginData: "/plugin/data",
          provenance: {
            kind: "agent-plugin",
            scope: { kind: "global" },
            installInstanceId: "install-a",
            packageDigest: "a".repeat(64),
            portableServerName: "fixture",
            runtimeServerName: "fixture",
          },
        },
      ]);
      const error = hub.getServerInfos()[0]?.error;
      expect(error).toContain("plugin failed");
      expect(error).not.toContain("resolved-plugin-credential");
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it("fails plugin stdio closed without authorized root/data boundaries", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([
      {
        ...config,
        provenance: {
          kind: "agent-plugin",
          scope: { kind: "global" },
          installInstanceId: "install-a",
          packageDigest: "a".repeat(64),
          portableServerName: "fixture",
          runtimeServerName: "fixture",
        },
      },
    ]);

    expect(hub.getServerInfos()).toMatchObject([
      {
        name: "fixture",
        status: "error",
        error: expect.stringContaining("authorized root/data boundary"),
      },
    ]);
    expect(mocks.stdioTransportOptions).toBeUndefined();
  });

  it("reconnects only the edited server in each idle window and protects leased hubs", async () => {
    const { ProjectMcpHubRegistry } =
      await import("./ProjectMcpHubRegistry.js");
    const scope = {
      schemaVersion: 1,
      kind: "project",
      projectId: "fixture",
      workspaceFolderUri: "file:///workspace/fixture",
      displayName: "fixture",
      rootPath: "/workspace/fixture",
    } as const;
    let args = ["before.js"];
    const windows = [1, 2].map(
      () =>
        new ProjectMcpHubRegistry({
          loadConfigs: async () => [
            config,
            { ...config, name: "edited", args },
          ],
          createHub: () => new McpClientHub(),
        }),
    );
    try {
      const initial = await Promise.all(
        windows.map((w) => w.reload(scope, { trigger: "startup" })),
      );
      expect(mocks.connect).toHaveBeenCalledTimes(4);
      args = ["after.js"];
      for (const [index, registry] of windows.entries()) {
        await registry.reload(scope, {
          trigger: index ? "config-watcher" : "config-mutation",
        });
        await registry.reload(scope, { trigger: "config-watcher" });
        expect(
          registry.getCurrent(scope)?.hub.getServerConfig("edited")?.args,
        ).toEqual(args);
      }
      expect(mocks.connect).toHaveBeenCalledTimes(6);
      const lease = windows[0].acquire(scope);
      try {
        expect(lease.hub).toBe(initial[0].hub);
        args = ["third.js"];
        const next = await windows[0].reload(scope, {
          trigger: "config-watcher",
        });
        expect(next.hub).not.toBe(lease.hub);
        expect(lease.hub.getServerConfig("edited")?.args).toEqual(["after.js"]);
      } finally {
        lease.release();
      }
    } finally {
      await Promise.all(windows.map((w) => w.dispose()));
    }
  });

  it("does not advertise stale stdio tools in an existing chat after a failed HTTP refresh", async () => {
    const { ProjectMcpHubRegistry } =
      await import("./ProjectMcpHubRegistry.js");
    const { dispatchToolCall } = await import("./toolAdapter.js");
    const scope = {
      schemaVersion: 1,
      kind: "project",
      projectId: "fixture",
      workspaceFolderUri: "file:///workspace/fixture",
      displayName: "fixture",
      rootPath: "/workspace/fixture",
    } as const;
    let current = config;
    const loadConfigs = vi.fn(async () => [current]);
    const registry = new ProjectMcpHubRegistry({
      loadConfigs,
      createHub: () =>
        new McpClientHub(undefined, "unknown", {
          isConfigCurrent: async (candidate) => candidate.type === current.type,
        }),
    });
    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [tool("old_tool")] },
    });
    await registry.reload(scope);
    const chat = registry.acquire(scope);
    const discover = async () => {
      const result = await dispatchToolCall(
        "find_mcp_tools",
        { server: "fixture" },
        {
          sessionId: "existing-chat",
          projectRoot: scope.rootPath,
          approvalManager: {} as never,
          approvalPanel: {} as never,
          extensionUri: {} as never,
          terminalProvider: {} as never,
          onApprovalRequest: vi.fn(),
          mcpHub: chat.hub,
          acquireCurrentMcpHub: () => registry.acquire(scope),
        },
      );
      return JSON.parse((result.content[0] as { text: string }).text);
    };
    try {
      expect((await discover()).tools).toMatchObject([
        { name: "fixture__old_tool" },
      ]);
      current = {
        name: "fixture",
        type: "streamable-http",
        url: "https://example.test/mcp",
      };
      loadConfigs.mockRejectedValueOnce(new Error("refresh failed"));
      await expect(registry.reload(scope)).rejects.toThrow("refresh failed");
      expect(await discover()).toMatchObject({
        tools: [],
        servers: [
          {
            status: "error",
            error: expect.stringContaining("configuration changed"),
          },
        ],
      });
      expect(mocks.callTool).not.toHaveBeenCalled();
      setCatalogPages(mocks.listTools, "tools", {
        first: { items: [tool("request_access")] },
      });
      await registry.reload(scope);
      expect((await discover()).tools).toMatchObject([
        { name: "fixture__request_access" },
      ]);
    } finally {
      chat.release();
      await registry.dispose();
    }
  });

  it.each([false, true])(
    "publishes stale configuration errors and hides catalogs (plugin=%s)",
    async (plugin) => {
      setCatalogPages(mocks.listTools, "tools", {
        first: { items: [tool("write")] },
      });
      setCatalogPages(mocks.listResources, "resources", {
        first: { items: [resource("read")] },
      });
      setCatalogPages(mocks.listPrompts, "prompts", {
        first: { items: [prompt("ask")] },
      });
      const isConfigCurrent = vi.fn(async () => true);
      const onBeforeToolCall = vi.fn(async () => "allow" as const);
      const hub = new McpClientHub(new FakeMemento(), "unknown", {
        isConfigCurrent,
        onBeforeToolCall,
      });
      await hub.connect([
        plugin
          ? {
              name: "fixture",
              type: "streamable-http",
              url: "https://example.test/mcp",
              provenance: {
                kind: "agent-plugin",
                scope: { kind: "global" },
                installInstanceId: "install-a",
                packageDigest: "a".repeat(64),
                portableServerName: "fixture",
                runtimeServerName: "fixture",
              },
            }
          : config,
      ]);
      expect(hub.getToolDefs()).toHaveLength(1);
      expect(hub.getAllResources()).toHaveLength(1);
      expect(hub.getAllPrompts()).toHaveLength(1);
      const onStatusChange = vi.fn();
      hub.onStatusChange = onStatusChange;
      isConfigCurrent.mockResolvedValue(false);

      const result = await hub.callTool("fixture__write", {});

      expect(result).toMatchObject({
        isError: true,
        error: { kind: "mcp_catalog_changed" },
      });
      expect(hub.getServerInfos()).toMatchObject([
        {
          name: "fixture",
          status: "error",
          error: expect.stringContaining(
            plugin
              ? "no longer authorized"
              : "configuration changed or was disabled",
          ),
        },
      ]);
      expect(onStatusChange).toHaveBeenCalledExactlyOnceWith(
        hub.getServerInfos(),
      );
      expect(hub.getToolDefs()).toEqual([]);
      expect(hub.getReadOnlyToolDefs()).toEqual([]);
      expect(hub.getAllResources()).toEqual([]);
      expect(hub.getAllPrompts()).toEqual([]);
      expect(onBeforeToolCall).not.toHaveBeenCalled();
      expect(mocks.callTool).not.toHaveBeenCalled();
      await hub.disconnectAll();
    },
  );

  it("does not invalidate a replacement while checking the old connection", async () => {
    const isConfigCurrent = vi.fn(async () => true);
    const hub = new McpClientHub(new FakeMemento(), "unknown", {
      isConfigCurrent,
    });
    await hub.connect([config]);
    let rejectOld!: (current: boolean) => void;
    isConfigCurrent.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          rejectOld = resolve;
        }),
    );
    const staleCall = hub.callTool("fixture__write", {});
    await hub.connect([{ ...config, args: ["replacement.js"] }], {
      reconcileChangedServers: true,
    });
    expect(hub.getServerConfig("fixture")?.args).toEqual(["replacement.js"]);
    const onStatusChange = vi.fn();
    hub.onStatusChange = onStatusChange;
    rejectOld(false);

    expect(await staleCall).toMatchObject({
      isError: true,
      error: { kind: "mcp_catalog_changed" },
    });
    expect(hub.getServerInfos()).toMatchObject([
      { name: "fixture", status: "connected" },
    ]);
    expect(onStatusChange).not.toHaveBeenCalled();
    expect(mocks.callTool).not.toHaveBeenCalled();
    await hub.disconnectAll();
  });

  it("does not dispatch policy-denied tool calls or invalidate the connection", async () => {
    const isConfigCurrent = vi.fn(async () => true);
    const onBeforeToolCall = vi.fn(async () => "deny" as const);
    const hub = new McpClientHub(new FakeMemento(), "unknown", {
      isConfigCurrent,
      onBeforeToolCall,
    });
    await hub.connect([config]);
    const denied = await hub.callTool("fixture__write", { value: 1 });
    expect(hub.getServerInfos()).toMatchObject([
      { name: "fixture", status: "connected" },
    ]);
    expect(denied).toMatchObject({
      isError: true,
      error: { kind: "mcp_tool_not_authorized" },
    });
    expect(onBeforeToolCall).toHaveBeenCalledWith({
      serverName: "fixture",
      bareToolName: "write",
      input: { value: 1 },
      config,
      approvedByCaller: false,
    });
    expect(mocks.callTool).not.toHaveBeenCalled();
  });

  it("forwards caller approval to the hub authorization boundary", async () => {
    const onBeforeToolCall = vi.fn(async () => "allow" as const);
    const hub = new McpClientHub(new FakeMemento(), "unknown", {
      onBeforeToolCall,
    });
    await hub.connect([config]);

    await hub.callTool("fixture__write", {}, { authorizedByCaller: true });

    expect(onBeforeToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ approvedByCaller: true }),
    );
    expect(mocks.callTool).toHaveBeenCalledTimes(1);
  });

  it("treats MCP read-only annotations as per-tool parallel opt-ins", async () => {
    setCatalogPages(mocks.listTools, "tools", {
      first: {
        items: [
          {
            ...tool("read"),
            annotations: { readOnlyHint: true },
          },
          tool("write"),
        ],
      },
    });
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);

    expect(hub.isToolParallelSafe("fixture", "read")).toBe(true);
    expect(hub.isToolParallelSafe("fixture", "write")).toBe(false);
    expect(hub.isToolReadOnly("fixture", "read")).toBe(true);
    expect(hub.isToolReadOnly("fixture", "write")).toBe(false);
    expect(hub.getReadOnlyToolDefs().map((tool) => tool.name)).toEqual([
      "fixture__read",
    ]);
  });

  it("lets a server-wide opt-in make every MCP tool parallel-safe", async () => {
    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [tool("write")] },
    });
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([{ ...config, supportsParallelToolCalls: true }]);

    expect(hub.isToolParallelSafe("fixture", "write")).toBe(true);
    expect(hub.isToolReadOnly("fixture", "write")).toBe(false);
    expect(hub.getReadOnlyToolDefs()).toEqual([]);
  });

  it("forwards the configured timeout, progress keepalives, and exact nested arguments", async () => {
    const input = {
      import_settings: {
        textureType: "Default",
        sRGBTexture: true,
        nested_values: [false, 0, "", null],
      },
    };
    const expectedArguments = structuredClone(input);
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([{ ...config, timeout: 300_000 }]);

    await hub.callTool("fixture__set_import_settings", input);

    expect(mocks.callTool).toHaveBeenCalledWith(
      {
        name: "set_import_settings",
        arguments: expectedArguments,
      },
      {
        timeout: 300_000,
        onprogress: expect.any(Function),
        resetTimeoutOnProgress: true,
      },
    );
  });

  describe("session-context extension", () => {
    const sessionContext = {
      sessionId: "1a2b3c4d-session-context-marker",
      label: "tab-2/bg-1a2b3c4d",
      kind: "background" as const,
      parentSessionId: "parent-session",
    };

    it.each([
      ["extensions", { extensions: { [MCP_SESSION_CONTEXT_EXTENSION]: {} } }],
      [
        "experimental",
        { experimental: { [MCP_SESSION_CONTEXT_EXTENSION]: {} } },
      ],
    ])(
      "attaches the session context to servers advertising it in %s",
      async (_where, capabilities) => {
        mocks.serverCapabilities = { tools: {}, ...capabilities };
        const hub = new McpClientHub(new FakeMemento());
        await hub.connect([config]);

        await hub.callTool("fixture__echo", { a: 1 }, { sessionContext });

        expect(mocks.callTool).toHaveBeenCalledWith(
          {
            name: "echo",
            arguments: { a: 1 },
            _meta: { [MCP_SESSION_CONTEXT_EXTENSION]: sessionContext },
          },
          expect.any(Object),
        );
      },
    );

    it("sends nothing to servers that do not advertise it", async () => {
      mocks.serverCapabilities = { tools: {}, extensions: { other: {} } };
      const hub = new McpClientHub(new FakeMemento());
      await hub.connect([config]);

      await hub.callTool("fixture__echo", {}, { sessionContext });

      expect(mocks.callTool).toHaveBeenCalledWith(
        { name: "echo", arguments: {} },
        expect.any(Object),
      );
    });
  });

  it("forwards bounded server progress to the caller without failing the call", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);
    const updates: unknown[] = [];
    mocks.callTool.mockImplementationOnce(async (...args: unknown[]) => {
      const options = args[1] as {
        onprogress: (progress: unknown) => void;
      };
      options.onprogress({
        progress: 3,
        total: 10,
        message: `  indexing\n${"x".repeat(600)}  `,
      });
      options.onprogress({ progress: Number.NaN, total: 0 });
      return { content: [{ type: "text", text: "done" }] };
    });

    const result = await hub.callTool(
      "fixture__read",
      {},
      {
        onProgress: (progress) => {
          updates.push(progress);
          if (updates.length === 2) throw new Error("listener failed");
        },
      },
    );

    expect(result.content).toEqual([{ type: "text", text: "done" }]);
    expect(updates).toEqual([
      {
        progress: 3,
        total: 10,
        message: `indexing ${"x".repeat(490)}…`,
      },
      { progress: 0 },
    ]);
  });

  it.each([undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "uses the SDK-compatible default timeout for invalid config value %s",
    async (timeout) => {
      const hub = new McpClientHub(new FakeMemento());
      await hub.connect([{ ...config, timeout }]);

      await hub.callTool("fixture__read", {});

      expect(mocks.callTool).toHaveBeenCalledWith(
        { name: "read", arguments: {} },
        {
          timeout: 60_000,
          onprogress: expect.any(Function),
          resetTimeoutOnProgress: true,
        },
      );
    },
  );

  it("preserves configured timeouts longer than the former HTTP deadline", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([{ ...config, timeout: 900_000 }]);

    await hub.callTool("fixture__read", {});

    expect(mocks.callTool).toHaveBeenCalledWith(
      { name: "read", arguments: {} },
      {
        timeout: 900_000,
        onprogress: expect.any(Function),
        resetTimeoutOnProgress: true,
      },
    );
  });

  it("returns a structured unknown-completion result when the MCP request times out", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([{ ...config, timeout: 300_000 }]);
    mocks.callTool.mockRejectedValueOnce(
      new SdkError(SdkErrorCode.RequestTimeout, "Request timed out"),
    );

    const result = await hub.callTool("fixture__write", {});

    expect(result).toMatchObject({
      isError: true,
      error: {
        kind: "mcp_request_timeout",
        message: "MCP tool 'write' timed out after 300000ms.",
      },
      data: {
        error: "mcp_request_timeout",
        server: "fixture",
        tool: "write",
        timeoutMs: 300_000,
        completionState: "unknown",
        retrySafe: false,
      },
    });
  });

  it("returns a structured cancellation result when the caller aborts", async () => {
    const controller = new AbortController();
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);
    controller.abort();
    mocks.callTool.mockRejectedValueOnce(
      new SdkError(SdkErrorCode.RequestTimeout, "This call was aborted"),
    );

    const result = await hub.callTool(
      "fixture__write",
      {},
      {
        signal: controller.signal,
      },
    );

    expect(result).toMatchObject({
      isError: true,
      error: {
        kind: "mcp_request_cancelled",
        message: "MCP tool 'write' was cancelled.",
      },
      data: {
        error: "mcp_request_cancelled",
        server: "fixture",
        tool: "write",
        completionState: "unknown",
        retrySafe: false,
      },
    });
  });

  it("returns a structured unknown-completion result when the MCP connection closes", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);
    mocks.callTool.mockRejectedValueOnce(
      new SdkError(SdkErrorCode.ConnectionClosed, "Connection closed"),
    );

    const result = await hub.callTool("fixture__write", {});

    expect(result).toMatchObject({
      isError: true,
      error: {
        kind: "mcp_connection_closed",
        message: "MCP connection closed while calling 'write'.",
      },
      data: {
        error: "mcp_connection_closed",
        server: "fixture",
        tool: "write",
        completionState: "unknown",
        retrySafe: false,
      },
    });
  });

  it("validates output schemas from every paginated tool page", async () => {
    setCatalogPages(mocks.listTools, "tools", {
      first: {
        items: [
          {
            ...tool("validated"),
            outputSchema: {
              type: "object" as const,
              properties: { count: { type: "number" } },
              required: ["count"],
            },
          },
        ],
        nextCursor: "tools-2",
      },
      "tools-2": { items: [tool("plain")] },
    });
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);

    mocks.callTool.mockResolvedValueOnce({
      content: [],
      structuredContent: { count: "not-a-number" },
    });
    const invalid = await hub.callTool("fixture__validated", {});
    expect(invalid).toMatchObject({
      isError: true,
      error: { kind: "mcp_protocol_error" },
    });

    mocks.callTool.mockResolvedValueOnce({
      content: [],
      structuredContent: { count: 2 },
    });
    const valid = await hub.callTool("fixture__validated", {});
    expect(valid).toMatchObject({ data: { count: 2 } });
    expect(valid.isError).toBeUndefined();
  });

  it.each([
    [
      ProtocolErrorCode.InvalidRequest,
      "Tool validated has an output schema but did not return structured content",
    ],
    [
      ProtocolErrorCode.InvalidParams,
      "Structured content does not match the tool's output schema: count must be number",
    ],
  ])(
    "classifies SDK output-schema failures as protocol errors",
    async (code, message) => {
      const hub = new McpClientHub(new FakeMemento());
      await hub.connect([config]);
      mocks.callTool.mockRejectedValueOnce(new ProtocolError(code, message));

      const result = await hub.callTool("fixture__validated", {});

      expect(result).toMatchObject({
        isError: true,
        error: { kind: "mcp_protocol_error" },
      });
      expect(result.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("output schema"),
      });
    },
  );

  it("does not reclassify unrelated MCP invalid-params errors", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);
    mocks.callTool.mockRejectedValueOnce(
      new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        "Server rejected tool arguments",
      ),
    );

    const result = await hub.callTool("fixture__validated", {});

    expect(result.isError).toBeUndefined();
    expect(result.error).toBeUndefined();
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("Server rejected tool arguments"),
    });
  });

  it("refreshes changed catalogs and preserves the last good snapshot on failure", async () => {
    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [tool("old")] },
    });
    const hub = new McpClientHub(new FakeMemento());
    const statusChange = vi.fn();
    hub.onStatusChange = statusChange;
    await hub.connect([config]);
    expect(hub.getToolNames()).toEqual(["fixture__old"]);

    mocks.listTools.mockRejectedValueOnce(new Error("temporary failure"));
    mocks.clientOptions?.listChanged?.tools?.onChanged();
    await flushRefresh();
    expect(hub.getToolNames()).toEqual(["fixture__old"]);

    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [tool("new")] },
    });
    mocks.clientOptions?.listChanged?.tools?.onChanged();
    await vi.waitFor(() => {
      expect(hub.getToolNames()).toEqual(["fixture__new"]);
    });
    expect(statusChange).toHaveBeenCalled();
  });

  it("does not report connected with an empty catalog when the initial tools/list fails", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    try {
      mocks.listTools.mockRejectedValue(new Error("tools/list rejected"));
      await hub.connect([config]);

      expect(hub.getToolNames()).toEqual([]);
      expect(hub.getServerInfos()[0]).toMatchObject({
        name: "fixture",
        status: "error",
        error: expect.stringContaining("tools/list rejected"),
      });
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it("reads tools/list leniently when one tool uses boolean property schemas", async () => {
    const zodError = Object.assign(new Error("Invalid input"), {
      name: "ZodError",
      issues: [{ path: ["tools", 1, "outputSchema", "properties", "result"] }],
    });
    mocks.listTools.mockRejectedValue(zodError);
    mocks.request.mockResolvedValue({
      tools: [
        tool("plain"),
        {
          name: "boolean-output",
          inputSchema: { type: "object", properties: { any: true } },
          outputSchema: {
            type: "object",
            properties: { preview: true, result: false },
          },
        },
        { description: "missing name" },
      ],
    });
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);

    expect(mocks.request).toHaveBeenCalledWith(
      { method: "tools/list", params: undefined },
      expect.anything(),
    );
    expect(hub.getServerInfos()[0]?.status).toBe("connected");
    expect(hub.getToolNames()).toEqual([
      "fixture__plain",
      "fixture__boolean-output",
    ]);
    await hub.disconnectAll();
  });

  it("pauses retries when a tools/list response cannot be read at all", async () => {
    vi.useFakeTimers();
    const hub = new McpClientHub(new FakeMemento());
    try {
      mocks.listTools.mockRejectedValue(
        Object.assign(new Error("Invalid input"), {
          name: "ZodError",
          issues: [],
        }),
      );
      mocks.request.mockResolvedValue({ tools: "not-a-list" });
      await hub.connect([config]);

      expect(hub.getServerInfos()[0]).toMatchObject({
        status: "error",
        error: expect.stringContaining("Automatic retries are paused"),
      });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(mocks.connect).toHaveBeenCalledTimes(1);
    } finally {
      await hub.disconnectAll();
      vi.useRealTimers();
    }
  });

  it("stays connected when a server does not implement tools/list", async () => {
    mocks.listTools.mockRejectedValue(
      new ProtocolError(ProtocolErrorCode.MethodNotFound, "Method not found"),
    );
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);

    expect(hub.getServerInfos()[0]?.status).toBe("connected");
    expect(hub.getToolNames()).toEqual([]);
    await hub.disconnectAll();
  });

  it("coalesces a notification during refresh into one follow-up", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);
    mocks.listTools.mockClear();
    let resolveFirst: ((value: { tools: Tool[] }) => void) | undefined;
    mocks.listTools
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ tools: [tool("follow-up")] });

    mocks.clientOptions?.listChanged?.tools?.onChanged();
    await vi.waitFor(() => expect(mocks.listTools).toHaveBeenCalledTimes(1));
    mocks.clientOptions?.listChanged?.tools?.onChanged();
    mocks.clientOptions?.listChanged?.tools?.onChanged();
    resolveFirst?.({ tools: [tool("first-refresh")] });

    await vi.waitFor(() => {
      expect(hub.getToolNames()).toEqual(["fixture__follow-up"]);
    });
    expect(mocks.listTools).toHaveBeenCalledTimes(2);
  });

  it("does not commit a refresh after its server disconnects", async () => {
    const hub = new McpClientHub(new FakeMemento());
    await hub.connect([config]);
    let resolveRefresh: ((value: { tools: Tool[] }) => void) | undefined;
    mocks.listTools.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );

    mocks.clientOptions?.listChanged?.tools?.onChanged();
    await vi.waitFor(() => expect(resolveRefresh).toBeDefined());
    const disconnect = hub.disconnectAll();
    resolveRefresh?.({ tools: [tool("late")] });
    await disconnect;

    expect(hub.getToolNames()).toEqual([]);
    expect(hub.getServerInfos()).toEqual([]);
  });

  it("terminates repeated cursors and retains the collected pages", async () => {
    setCatalogPages(mocks.listTools, "tools", {
      first: { items: [tool("one")], nextCursor: "repeat" },
      repeat: { items: [tool("two")], nextCursor: "repeat" },
    });
    const log = vi.fn();
    const hub = new McpClientHub(new FakeMemento());
    hub.onLog = log;

    await hub.connect([config]);

    expect(hub.getToolNames()).toEqual(["fixture__one", "fixture__two"]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("tools catalog repeated cursor 'repeat'"),
    );
  });
});
