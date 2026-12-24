import { describe, expect, it, vi } from "vitest";

import {
  defineTool,
  type HostTool,
  type HostToolResolver,
} from "@agentlink/core";
import type {
  CreateNodeHostMcpRemoteToolsOptions,
  CreateNodeHostMcpStdioToolsOptions,
  NodeHostMcpResourcePromptProvider,
} from "@agentlink/node-host" with { "resolution-mode": "import" };

import { StandaloneAskAgentMcpRuntime } from "./StandaloneAskAgentMcpRuntime.js";

const request = {
  sessionId: "session-a",
  turnId: "turn-a",
  providerId: "openai-codex",
  modelId: "gpt-test",
};

function fixtureResources(
  serverName: string,
  transport: string,
): NodeHostMcpResourcePromptProvider {
  return {
    listResources: () => [
      {
        serverName,
        uri: `${transport}://${serverName}/fixture`,
        name: `${serverName} fixture`,
      },
    ],
    readResource: async ({ uri }) => ({
      content: [{ type: "text", text: `resource:${uri}` }],
    }),
    listPrompts: () => [
      {
        serverName,
        name: "summarize",
        arguments: [{ name: "topic", required: true }],
      },
    ],
    getPrompt: async ({ name, arguments: args }) => ({
      content: [
        {
          type: "text",
          text: `prompt:${serverName}:${name}:${args?.topic ?? ""}`,
        },
      ],
    }),
  };
}

function fixtureTool(name: string, result: string): HostTool {
  return defineTool({
    name,
    description: `Fixture ${name}`,
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
      additionalProperties: false,
    },
    effect: "external",
    authorization: "required",
    handler: async (input) => ({
      modelContent: `${result}:${String(input.query ?? "")}`,
    }),
  });
}

describe("StandaloneAskAgentMcpRuntime", () => {
  it("maps shared Ask Agent config and keeps default-ask tools fail-closed", async () => {
    let stdioOptions: CreateNodeHostMcpStdioToolsOptions | undefined;
    let remoteOptions: CreateNodeHostMcpRemoteToolsOptions | undefined;
    const createStdioTools = vi.fn(
      (options: CreateNodeHostMcpStdioToolsOptions): HostToolResolver => {
        stdioOptions = options;
        return async () => [
          fixtureTool("records__search", "found"),
          fixtureTool("records__delete", "deleted"),
          fixtureTool("prompted__search", "prompted"),
          fixtureTool("empty__search", "empty"),
        ];
      },
    );
    const createRemoteTools = vi.fn(
      (options: CreateNodeHostMcpRemoteToolsOptions): HostToolResolver => {
        remoteOptions = options;
        return async () => [fixtureTool("remote__lookup", "remote")];
      },
    );
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        {
          name: "records",
          command: "records-server",
          args: ["--safe"],
          env: { MCP_TOKEN: "secret" },
          allowedTools: ["search"],
          supportsParallelToolCalls: true,
        },
        {
          name: "prompted",
          command: "/opt/mcp/prompted",
          toolPolicy: "ask",
        },
        {
          name: "empty",
          command: "/opt/mcp/empty",
          allowedTools: [""],
        },
        {
          name: "remote",
          type: "streamable-http",
          url: "https://mcp.example.test/path",
          headers: { Authorization: "Bearer secret" },
          toolPolicy: "allow",
        },
        {
          name: "local-http",
          type: "sse",
          url: "http://127.0.0.1:9000/mcp",
          toolPolicy: "allow",
        },
        {
          name: "disabled",
          command: "/opt/mcp/disabled",
          disabled: true,
          toolPolicy: "allow",
        },
      ],
      createStdioTools,
      createRemoteTools,
      createStdioResourcePrompts: async () =>
        fixtureResources("records", "stdio"),
      createRemoteResourcePrompts: async () =>
        fixtureResources("remote", "https"),
      resolveExecutable: async (command) =>
        command === "records-server" ? "/opt/mcp/records-server" : command,
      environment: { PATH: "/opt/mcp/bin", USER: "tester" },
      homeDirectory: "/Users/tester",
      temporaryDirectory: "/tmp/agentlink-test",
      clientVersion: "1.2.3",
    });

    const onElicitation = vi.fn(async () => ({ action: "cancel" as const }));
    const turn = await runtime.prepareTurn({ ...request, onElicitation });
    const names = turn.tools.map((tool) => tool.name);

    expect(names).toEqual([
      "records__search",
      "records__delete",
      "prompted__search",
      "empty__search",
      "remote__lookup",
      "find_mcp_tools",
      "call_mcp_tool",
      "list_mcp_resources",
      "read_mcp_resource",
      "list_mcp_prompts",
      "get_mcp_prompt",
    ]);
    expect(stdioOptions?.onElicitation).toBe(onElicitation);
    expect(remoteOptions?.onElicitation).toBe(onElicitation);
    expect(turn.parallelSafeServerNames).toEqual([]);
    expect(turn.parallelSafeToolNames).toContain("records__search");
    expect(turn.parallelSafeToolNames).not.toContain("records__delete");
    expect(
      await stdioOptions?.resolveServers({
        principal: { tenantId: "agentlink-desktop", subjectId: "ask-agent" },
        sessionId: "session-a",
        turnId: "turn-a",
      }),
    ).toEqual([
      expect.objectContaining({
        id: "records",
        command: "/opt/mcp/records-server",
        args: ["--safe"],
        cwd: "/Users/tester",
        env: {
          HOME: "/Users/tester",
          TMPDIR: "/tmp/agentlink-test",
          PATH: "/opt/mcp/bin",
          USER: "tester",
          MCP_TOKEN: "secret",
        },
      }),
      expect.objectContaining({ id: "prompted" }),
      expect.objectContaining({ id: "empty" }),
    ]);
    expect(
      await remoteOptions?.resolveServers({
        principal: { tenantId: "agentlink-desktop", subjectId: "ask-agent" },
        sessionId: "session-a",
        turnId: "turn-a",
      }),
    ).toEqual([
      expect.objectContaining({
        id: "remote",
        url: "https://mcp.example.test/path",
      }),
      expect.objectContaining({
        id: "local-http",
        url: "http://127.0.0.1:9000/mcp",
      }),
    ]);

    await expect(
      turn.execute(
        "records__search",
        { query: "recent" },
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "found:recent" }],
    });
    await expect(
      turn.execute(
        "call_mcp_tool",
        { server: "remote", tool: "lookup", input: { query: "current" } },
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "remote:current" }],
    });
    expect(
      turn.getApprovalRequirement?.("records__search", {}),
    ).toBeUndefined();
    expect(turn.getApprovalRequirement?.("records__delete", {})).toEqual({
      serverName: "records",
      bareToolName: "delete",
      input: {},
    });
    expect(turn.getApprovalRequirement?.("empty__search", {})).toEqual({
      serverName: "empty",
      bareToolName: "search",
      input: {},
    });
    expect(
      turn.getApprovalRequirement?.("call_mcp_tool", {
        server: "prompted",
        tool: "search",
        input: { query: "current" },
      }),
    ).toEqual({
      serverName: "prompted",
      bareToolName: "search",
      input: { query: "current" },
    });
    await expect(
      turn.execute(
        "list_mcp_resources",
        {},
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({ serverName: "records" }),
        expect.objectContaining({ serverName: "remote" }),
      ]),
    });
    const filtered = await turn.execute(
      "list_mcp_resources",
      { server: "remote" },
      new AbortController().signal,
      request,
    );
    expect(filtered.data).toEqual([
      expect.objectContaining({ serverName: "remote" }),
    ]);
    await expect(
      turn.execute(
        "read_mcp_resource",
        { server: "remote", uri: "https://remote/fixture" },
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "resource:https://remote/fixture" }],
    });
    await expect(
      turn.execute(
        "list_mcp_prompts",
        {},
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      data: expect.arrayContaining([
        expect.objectContaining({ serverName: "records", name: "summarize" }),
        expect.objectContaining({ serverName: "remote", name: "summarize" }),
      ]),
    });
    await expect(
      turn.execute(
        "get_mcp_prompt",
        {
          server: "records",
          name: "summarize",
          arguments: { topic: "MCP" },
        },
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "prompt:records:summarize:MCP" }],
    });
    await expect(
      turn.execute(
        "records__delete",
        {},
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({ isError: true });
    await expect(
      turn.execute(
        "records__delete",
        {},
        new AbortController().signal,
        request,
        true,
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "deleted:" }],
    });
  });

  it("allows deferred calls for every valid composed node-host tool name", async () => {
    const bareToolName = `1${"a".repeat(48)}`;
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "records", command: "/opt/mcp/records", toolPolicy: "allow" },
      ],
      createStdioTools: () => async () => [
        fixtureTool(`records__${bareToolName}`, "found"),
      ],
      createRemoteTools: () => async () => [],
      createStdioResourcePrompts: async () =>
        fixtureResources("records", "stdio"),
      createRemoteResourcePrompts: async () =>
        fixtureResources("remote", "https"),
      resolveExecutable: async (command) => command,
    });
    const turn = await runtime.prepareTurn(request);

    await expect(
      turn.execute(
        "call_mcp_tool",
        { server: "records", tool: bareToolName, input: { query: "current" } },
        new AbortController().signal,
        request,
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "found:current" }],
    });
  });

  it("rejects a prepared turn reused under another session or turn", async () => {
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "records", command: "/opt/mcp/records", toolPolicy: "allow" },
      ],
      createStdioTools: () => async () => [
        fixtureTool("records__search", "found"),
      ],
      createRemoteTools: () => async () => [],
      createStdioResourcePrompts: async () =>
        fixtureResources("records", "stdio"),
      createRemoteResourcePrompts: async () =>
        fixtureResources("remote", "https"),
      resolveExecutable: async (command) => command,
    });
    const turn = await runtime.prepareTurn(request);

    await expect(
      turn.execute(
        "records__search",
        { query: "stale" },
        new AbortController().signal,
        { sessionId: "session-b", turnId: request.turnId },
      ),
    ).resolves.toMatchObject({
      isError: true,
      error: {
        message: "MCP tool invocation does not match the prepared turn",
      },
    });
    await expect(
      turn.execute(
        "read_mcp_resource",
        { server: "records", uri: "stdio://records/fixture" },
        new AbortController().signal,
        { sessionId: request.sessionId, turnId: "turn-b" },
      ),
    ).resolves.toMatchObject({ isError: true });
  });

  it("stops waiting for catalog preparation when the turn is cancelled", async () => {
    const never = new Promise<readonly HostTool[]>(() => {});
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "records", command: "/opt/mcp/records", toolPolicy: "allow" },
      ],
      createStdioTools: () => async () => await never,
      createRemoteTools: () => async () => [],
      createStdioResourcePrompts: async () =>
        fixtureResources("records", "stdio"),
      createRemoteResourcePrompts: async () =>
        fixtureResources("remote", "https"),
      resolveExecutable: async (command) => command,
    });
    const controller = new AbortController();
    const pending = runtime.prepareTurn({
      ...request,
      signal: controller.signal,
    });

    controller.abort(new Error("turn_cancelled"));

    await expect(pending).rejects.toThrow("turn_cancelled");
  });

  it("retains a projectless shared hub across turns and binds tool calls to their turn", async () => {
    const calls: unknown[] = [];
    const disconnectAll = vi.fn(async () => {});
    const connect = vi.fn(async (configs: unknown) => {
      calls.push(configs);
    });
    const callTool = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "shared" }],
    }));
    const createHub = vi.fn((host, _version, options) => {
      expect(host.baseEnvironment()).toEqual({
        HOME: "/Users/tester",
        TMPDIR: "/tmp/tester",
        PATH: "/opt/bin",
      });
      expect(host.getRequestContext).toBeTypeOf("function");
      expect(
        options.onBeforeToolCall({
          config: {
            name: "local",
            command: "/opt/bin/server",
            toolPolicy: "ask",
          },
          bareToolName: "search",
          approvedByCaller: false,
        }),
      ).toBe("deny");
      return {
        connect,
        disconnectAll,
        getToolDefs: () => [
          {
            name: "local__search",
            description: "Search",
            input_schema: { type: "object" },
          },
        ],
        getServerInfos: () => [{ name: "local", status: "connected" }],
        getPendingServerNames: () => [],
        isToolReadOnly: () => false,
        getAllResources: () => [
          { serverName: "local", name: "fixture", uri: "file://fixture" },
        ],
        getAllPrompts: () => [{ serverName: "local", name: "summary" }],
        readResource: async () => ({
          content: [{ type: "text", text: "resource" }],
        }),
        getPrompt: async () => ({
          content: [{ type: "text", text: "prompt" }],
        }),
        callTool,
      } as unknown as import("@agentlink/node-host").McpClientHub;
    });
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "local", command: "server", toolPolicy: "ask" },
      ],
      resolveExecutable: async () => "/opt/bin/server",
      environment: { PATH: "/opt/bin" },
      homeDirectory: "/Users/tester",
      temporaryDirectory: "/tmp/tester",
      createHub,
    });
    try {
      const first = await runtime.prepareTurn(request);
      runtime.releaseTurn(request.sessionId, request.turnId);
      const second = await runtime.prepareTurn({
        ...request,
        turnId: "turn-b",
      });
      expect(createHub).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          trigger: "startup",
        }),
      );
      expect(calls[0]).toEqual([
        expect.objectContaining({
          cwd: "/Users/tester",
          command: "/opt/bin/server",
        }),
      ]);
      expect(
        second.getApprovalRequirement?.("local__search", {}),
      ).toMatchObject({ serverName: "local" });
      expect(
        await second.execute(
          "list_mcp_resources",
          {},
          new AbortController().signal,
          { ...request, turnId: "turn-b" },
        ),
      ).toMatchObject({ data: [{ serverName: "local" }] });
      expect(
        await second.execute(
          "list_mcp_prompts",
          {},
          new AbortController().signal,
          { ...request, turnId: "turn-b" },
        ),
      ).toMatchObject({ data: [{ serverName: "local" }] });
      await second.execute(
        "local__search",
        { query: "now" },
        new AbortController().signal,
        { ...request, turnId: "turn-b" },
        true,
      );
      expect(callTool).toHaveBeenCalledWith(
        "local__search",
        { query: "now" },
        expect.objectContaining({
          authorizedByCaller: true,
          requestContext: expect.objectContaining({
            sessionId: request.sessionId,
            turnId: "turn-b",
          }),
        }),
      );
      await first.execute(
        "local__search",
        {},
        new AbortController().signal,
        request,
        true,
      );
      expect(
        first.getApprovalRequirement?.("local__search", {}),
      ).toBeUndefined();
      expect(callTool).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.dispose();
    }
    expect(disconnectAll).toHaveBeenCalledTimes(1);
  });

  it("starts an idle shared profile, reports live status, and admits manager connect with its signal", async () => {
    const config = {
      name: "local",
      command: "/opt/mcp/local",
      toolPolicy: "allow" as const,
    };
    const connect = vi.fn(async () => undefined);
    const connectConfiguredServer = vi.fn(async () => undefined);
    const reconnectServer = vi.fn(async () => undefined);
    const disconnectAll = vi.fn(async () => undefined);
    const hub = {
      connect,
      connectConfiguredServer,
      reconnectServer,
      disconnectAll,
      getServerConfig: () => config,
      getServerInfos: () => [
        {
          name: "local",
          status: "connected",
          toolCount: 1,
          resourceCount: 0,
          promptCount: 0,
          tools: [{ name: "local__search" }],
        },
      ],
      getPendingServerNames: () => [],
      getToolDefs: () => [],
    };
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [config],
      resolveExecutable: async (command) => command,
      createHub: () =>
        hub as unknown as import("@agentlink/node-host").McpClientHub,
    });
    try {
      await runtime.start();
      expect(connect).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledWith(
        [expect.objectContaining({ name: "local" })],
        expect.objectContaining({ requireUnexpiredMcpRemoteTokens: true }),
      );
      expect(runtime.getServerInfos()).toMatchObject([
        { name: "local", status: "connected", toolCount: 1 },
      ]);
      const controller = new AbortController();
      await runtime.connectServer("local", controller.signal);
      expect(connectConfiguredServer).toHaveBeenCalledWith(
        config,
        controller.signal,
      );
    } finally {
      await runtime.dispose();
    }
  });

  it("activates pending authentication with the manager signal and verifies connection", async () => {
    const config = {
      name: "remote",
      type: "streamable-http" as const,
      url: "https://mcp.example.test/",
    };
    const controller = new AbortController();
    const activatePendingServer = vi.fn(
      async (_name: string, signal?: AbortSignal) => {
        expect(signal).toBe(controller.signal);
        return true;
      },
    );
    const info = {
      name: "remote",
      status: "disconnected" as const,
      toolCount: 0,
      resourceCount: 0,
      promptCount: 0,
      tools: [],
    };
    const hub = {
      connect: vi.fn(async () => undefined),
      disconnectAll: vi.fn(async () => undefined),
      getServerConfig: () => config,
      getServerInfos: () => [info],
      getPendingServerNames: () => ["remote"],
      activatePendingServer: async (name: string, signal?: AbortSignal) => {
        const connected = await activatePendingServer(name, signal);
        if (connected)
          (info as { status: "connected" | "disconnected" }).status =
            "connected";
        return connected;
      },
      getToolDefs: () => [],
    };
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [config],
      createHub: () =>
        hub as unknown as import("@agentlink/node-host").McpClientHub,
    });
    try {
      await runtime.connectServer("remote", controller.signal, true);
      expect(activatePendingServer).toHaveBeenCalledOnce();
    } finally {
      await runtime.dispose();
    }
  });

  it("reconciles changed definitions on the same profile hub", async () => {
    let configs = [{ name: "local", command: "/opt/mcp/local" }];
    const connect = vi.fn(async () => undefined);
    const disconnectAll = vi.fn(async () => undefined);
    const hub = {
      connect,
      disconnectAll,
      getToolDefs: () => [],
      getPendingServerNames: () => [],
      getServerInfos: () => [
        {
          name: "local",
          status: "connected",
          toolCount: 0,
          resourceCount: 0,
          promptCount: 0,
          tools: [],
        },
      ],
    };
    const createHub = vi.fn(
      () => hub as unknown as import("@agentlink/node-host").McpClientHub,
    );
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => configs,
      resolveExecutable: async (command) => command,
      createHub,
    });
    try {
      await runtime.start();
      configs = [{ name: "local", command: "/opt/mcp/local-v2" }];
      await runtime.refresh();
      expect(createHub).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledTimes(2);
      expect(connect).toHaveBeenLastCalledWith(
        [expect.objectContaining({ command: "/opt/mcp/local-v2" })],
        expect.objectContaining({ reconcileChangedServers: true }),
      );
      expect(disconnectAll).not.toHaveBeenCalled();
    } finally {
      await runtime.dispose();
    }
  });

  it("keeps sign-in pending until the agent targets one server", async () => {
    const activatePendingServer = vi.fn(async (name: string) => {
      pending.delete(name);
      return true;
    });
    const pending = new Set(["first", "second"]);
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "first", command: "first", toolPolicy: "allow" },
        { name: "second", command: "second", toolPolicy: "allow" },
      ],
      resolveExecutable: async (command) => command,
      createHub: () =>
        ({
          connect: vi.fn(async () => undefined),
          disconnectAll: vi.fn(async () => undefined),
          getToolDefs: () =>
            pending.has("first")
              ? []
              : [
                  {
                    name: "first__search",
                    description: "Search",
                    input_schema: { type: "object" },
                  },
                ],
          getPendingServerNames: () => [...pending],
          activatePendingServer,
          getServerInfos: () => [],
        }) as unknown as import("@agentlink/node-host").McpClientHub,
    });
    try {
      const turn = await runtime.prepareTurn(request);
      expect(activatePendingServer).not.toHaveBeenCalled();
      const signal = new AbortController().signal;
      const untargeted = await turn.execute(
        "find_mcp_tools",
        {},
        signal,
        request,
      );
      expect(untargeted.data).toMatchObject({
        signInNeeded: ["first", "second"],
      });
      expect(activatePendingServer).not.toHaveBeenCalled();
      const targeted = await turn.execute(
        "find_mcp_tools",
        { server: "first" },
        signal,
        request,
      );
      expect(activatePendingServer).toHaveBeenCalledExactlyOnceWith(
        "first",
        signal,
      );
      expect(targeted.data).toMatchObject({ signInNeeded: ["second"] });
      expect(JSON.stringify(targeted.data)).toContain("first__search");
    } finally {
      await runtime.dispose();
    }
  });

  it("discloses a failed desktop server and returns its diagnostic without retrying it", async () => {
    const activatePendingServer = vi.fn();
    const connect = vi.fn(async () => undefined);
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "linear", command: "npx", toolPolicy: "allow" },
      ],
      resolveExecutable: async (command) => command,
      createHub: () =>
        ({
          connect,
          disconnectAll: vi.fn(async () => undefined),
          getToolDefs: () => [],
          getPendingServerNames: () => [],
          activatePendingServer,
          getServerInfos: () => [
            {
              name: "linear",
              status: "error",
              error: "distinctive process diagnostic",
            },
          ],
        }) as unknown as import("@agentlink/node-host").McpClientHub,
    });
    try {
      const turn = await runtime.prepareTurn(request);
      expect(
        turn.tools.find((tool) => tool.name === "find_mcp_tools")?.description,
      ).toContain("linear (error)");
      const signal = new AbortController().signal;
      const list = await turn.execute("find_mcp_tools", {}, signal, request);
      expect(list.data).toMatchObject({
        servers: [
          {
            name: "linear",
            status: "error",
            error: "distinctive process diagnostic",
          },
        ],
      });
      const result = await turn.execute(
        "find_mcp_tools",
        { server: "linear" },
        signal,
        request,
      );
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain(
        "distinctive process diagnostic",
      );
      expect(connect).toHaveBeenCalledTimes(1);
      expect(activatePendingServer).not.toHaveBeenCalled();
    } finally {
      await runtime.dispose();
    }
  });

  it("offers approval for a tool discovered after first-use sign-in in the same turn", async () => {
    const pending = new Set(["first"]);
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [{ name: "first", command: "first" }],
      resolveExecutable: async (command) => command,
      createHub: () =>
        ({
          connect: vi.fn(async () => undefined),
          disconnectAll: vi.fn(async () => undefined),
          getToolDefs: () =>
            pending.size
              ? []
              : [
                  {
                    name: "first__search",
                    description: "Search",
                    input_schema: { type: "object" },
                  },
                ],
          getPendingServerNames: () => [...pending],
          activatePendingServer: vi.fn(async () => {
            pending.clear();
            return true;
          }),
          getServerInfos: () => [],
          callTool: vi.fn(async () => ({
            content: [{ type: "text", text: "found" }],
          })),
        }) as unknown as import("@agentlink/node-host").McpClientHub,
    });
    try {
      const turn = await runtime.prepareTurn(request);
      const signal = new AbortController().signal;
      await turn.execute(
        "find_mcp_tools",
        { server: "first" },
        signal,
        request,
      );
      expect(
        turn.getApprovalRequirement?.("call_mcp_tool", {
          server: "first",
          tool: "search",
          input: { query: "now" },
        }),
      ).toMatchObject({ serverName: "first", bareToolName: "search" });
      expect(
        await turn.execute(
          "call_mcp_tool",
          { server: "first", tool: "search", input: { query: "now" } },
          signal,
          request,
          true,
        ),
      ).toMatchObject({ content: [{ type: "text", text: "found" }] });
    } finally {
      await runtime.dispose();
    }
  });

  it("skips unavailable stdio executables without failing the desktop turn", async () => {
    const connect = vi.fn(
      async (configs: { name: string; command?: string }[]) => {
        for (const config of configs) {
          if (!config.command)
            throw new Error(
              `Server '${config.name}' is stdio but missing 'command'`,
            );
        }
      },
    );
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "searxng", command: "npx", toolPolicy: "allow" },
        { name: "incomplete", type: "stdio" },
        {
          name: "available",
          command: "/opt/bin/available",
          toolPolicy: "allow",
        },
      ],
      resolveExecutable: async (command) =>
        command === "npx" ? undefined : command,
      createHub: () =>
        ({
          connect,
          disconnectAll: async () => undefined,
          getToolDefs: () => [],
          getPendingServerNames: () => [],
          getServerInfos: () => [],
        }) as unknown as import("@agentlink/node-host").McpClientHub,
    });
    try {
      const turn = await runtime.prepareTurn(request);
      expect(turn.tools.map((tool) => tool.name)).toContain("find_mcp_tools");
      expect(connect).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            name: "available",
            command: "/opt/bin/available",
          }),
        ],
        expect.objectContaining({
          trigger: "startup",
        }),
      );
    } finally {
      await runtime.dispose();
    }
  });

  it("keeps the shared connection when its session is retired during startup", async () => {
    let finishConnect!: () => void;
    const connect = vi.fn(
      () => new Promise<void>((resolve) => (finishConnect = resolve)),
    );
    const disconnectAll = vi.fn(async () => {});
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "local", command: "server", toolPolicy: "allow" },
      ],
      resolveExecutable: async () => "/opt/bin/server",
      createHub: () =>
        ({
          connect,
          disconnectAll,
          getToolDefs: () => [],
          getPendingServerNames: () => [],
          getServerInfos: () => [],
        }) as unknown as import("@agentlink/node-host").McpClientHub,
    });
    const preparation = runtime.prepareTurn(request);
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    const retirement = runtime.retireSession(request.sessionId);
    finishConnect();
    await expect(preparation).resolves.toMatchObject({
      sessionId: request.sessionId,
    });
    await retirement;
    expect(disconnectAll).not.toHaveBeenCalled();
    await runtime.dispose();
  });

  it("waits for a connection still settling after a turn is aborted", async () => {
    let finishConnect!: () => void;
    const connect = vi.fn(
      () => new Promise<void>((resolve) => (finishConnect = resolve)),
    );
    const disconnectAll = vi.fn(async () => {});
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "local", command: "server", toolPolicy: "allow" },
      ],
      resolveExecutable: async () => "/opt/bin/server",
      createHub: () =>
        ({
          connect,
          disconnectAll,
        }) as unknown as import("@agentlink/node-host").McpClientHub,
    });
    const controller = new AbortController();
    const preparation = runtime.prepareTurn({
      ...request,
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
    controller.abort();
    await expect(preparation).rejects.toThrow();
    const disposal = runtime.dispose();
    finishConnect();
    await disposal;
    expect(disconnectAll).toHaveBeenCalled();
  });

  it("forwards forced DCR to the Desktop reauthentication provider", async () => {
    const resolveConnectionOAuthProvider = vi.fn(async () => {
      throw new Error("stop before browser sign-in");
    });
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        {
          name: "records",
          type: "http",
          url: "https://example.com/mcp",
          oauthForceDcr: true,
        },
      ],
      resolveConnectionOAuthProvider,
    });
    try {
      await expect(
        runtime.reauthenticateServer("records", async () => true),
      ).rejects.toThrow("stop before browser sign-in");
      expect(resolveConnectionOAuthProvider).toHaveBeenCalledWith(
        expect.objectContaining({
          server: expect.objectContaining({
            id: "records",
            oauthForceDcr: true,
          }),
        }),
      );
    } finally {
      await runtime.dispose();
    }
  });

  it("requires approval before standalone OAuth reauthentication and rejects overlapping attempts", async () => {
    const invalidateCredentials = vi.fn(async () => undefined);
    const resolveOAuthProvider = vi.fn(
      async () =>
        ({
          invalidateCredentials,
        }) as never,
    );
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "records", type: "http", url: "https://1.1.1.1/mcp" },
      ],
      resolveOAuthProvider,
    });
    let rejectConfirmation!: (error: Error) => void;
    const confirmation = new Promise<boolean>((_resolve, reject) => {
      rejectConfirmation = reject;
    });
    try {
      const pending = runtime.reauthenticateServer(
        "records",
        () => confirmation,
      );
      await vi.waitFor(() =>
        expect(resolveOAuthProvider).not.toHaveBeenCalled(),
      );
      await expect(
        runtime.reauthenticateServer("records", async () => true),
      ).rejects.toThrow("standalone_mcp_oauth_reauthentication_in_progress");
      rejectConfirmation(new Error("cancelled"));
      await expect(pending).rejects.toThrow("cancelled");
      await expect(
        runtime.reauthenticateServer("records", async () => false),
      ).rejects.toThrow("standalone_mcp_oauth_reauthentication_denied");
      expect(resolveOAuthProvider).not.toHaveBeenCalled();
      expect(invalidateCredentials).not.toHaveBeenCalled();
    } finally {
      await runtime.dispose();
    }
  });

  it("returns a bounded deferred catalog containing only authorized tools", async () => {
    const runtime = new StandaloneAskAgentMcpRuntime({
      loadConfigs: async () => [
        { name: "records", command: "/opt/mcp/records", toolPolicy: "allow" },
      ],
      createStdioTools: () => async () => [
        fixtureTool("records__search", "found"),
        fixtureTool("records__read", "read"),
      ],
      createRemoteTools: () => async () => [],
      createStdioResourcePrompts: async () =>
        fixtureResources("records", "stdio"),
      createRemoteResourcePrompts: async () =>
        fixtureResources("remote", "https"),
      resolveExecutable: async (command) => command,
    });
    const turn = await runtime.prepareTurn(request);
    const result = await turn.execute(
      "find_mcp_tools",
      {
        query: "search",
        includeSchemas: true,
        schemaLimit: 1,
        limit: 1,
      },
      new AbortController().signal,
      request,
    );

    expect(result.data).toEqual({
      tools: [
        expect.objectContaining({
          name: "records__search",
          input_schema: expect.any(Object),
        }),
      ],
      total: 1,
    });
  });
});
