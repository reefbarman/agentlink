import { describe, expect, it, vi } from "vitest";

import type { HostToolResolveRequest } from "@agentlink/core";
import type {
  McpHubOAuthProvider,
  McpServerConfig,
} from "@agentlink/node-host";
import {
  createWorkspaceSharedMcpTools,
  type CreateWorkspaceSharedMcpToolsOptions,
} from "./sharedMcpTools.js";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(async () => undefined),
  callTool: vi.fn(async () => ({
    content: [{ type: "text", text: "server result" }],
  })),
  disconnectAll: vi.fn(async () => undefined),
  disconnectWithdrawnServers: vi.fn(async () => undefined),
  activatePendingServer: vi.fn(async () => true),
  readResource: vi.fn(async () => ({
    content: [{ type: "text", text: "resource text" }],
  })),
  getPrompt: vi.fn(async () => ({
    content: [{ type: "text", text: "prompt text" }],
  })),
  hub: vi.fn(),
  instance: undefined as unknown,
  toolDefs: undefined as
    | undefined
    | Array<{ name: string; description: string; input_schema: unknown }>,
}));

vi.mock("@agentlink/node-host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agentlink/node-host")>();
  return {
    ...actual,
    McpClientHub: class {
      constructor(...args: unknown[]) {
        mocks.hub(...args);
        mocks.instance = this;
      }
      connect = mocks.connect;
      getPendingServerNames = () => [];
      activatePendingServer = mocks.activatePendingServer;
      getToolDefs = () =>
        mocks.toolDefs ?? [
          {
            name: "records__lookup",
            description: "Look up a record",
            input_schema: { type: "object", properties: {} },
          },
        ];
      callTool = mocks.callTool;
      readResource = mocks.readResource;
      getPrompt = mocks.getPrompt;
      getAllResources = () => [
        { serverName: "records", uri: "test://item", name: "Item" },
      ];
      getAllPrompts = () => [{ serverName: "records", name: "summary" }];
      onElicitation?: (
        request: { serverName: string; message: string; fields: never[] },
        resolve: (values: Record<string, unknown>) => void,
        cancel: () => void,
      ) => void;
      onStatusChange?: (servers: unknown[]) => void;
      disconnectAll = mocks.disconnectAll;
      disconnectWithdrawnServers = mocks.disconnectWithdrawnServers;
    },
  };
});

const request: HostToolResolveRequest = {
  principal: { tenantId: "tenant", subjectId: "user" },
  sessionId: "session",
  turnId: "turn",
  input: { text: "look up a record", attachments: undefined },
};
const executionContext = {
  ...request,
  model: {
    model: { providerId: "fixture", modelId: "fixture-model" },
    source: "runtime" as const,
  },
  signal: new AbortController().signal,
};
const config: McpServerConfig = {
  name: "records",
  type: "streamable-http",
  url: "https://example.test/mcp",
};

function fixture(resolveConfigs = async () => [config]) {
  const authorizeLaunch = vi.fn(async () => true);
  const authorizeNetwork = vi.fn(async () => true);
  mocks.connect.mockImplementation(async () => undefined);
  mocks.callTool.mockImplementation(async () => ({
    content: [{ type: "text", text: "server result" }],
  }));
  const tools = createWorkspaceSharedMcpTools({
    secret: "test-secret",
    resolveConfigs,
    baseEnvironment: () => ({}),
    fetch: vi.fn<typeof globalThis.fetch>(),
    authorizeAdmission: async () => true,
    authorizeLaunch,
    authorizeNetwork,
    clientVersion: "test",
  });
  return { tools, authorizeLaunch, authorizeNetwork };
}

describe("shared MCP workspace tools", () => {
  it("accepts draft-07 MCP schemas and skips a tool whose schema cannot compile", async () => {
    vi.clearAllMocks();
    mocks.toolDefs = [
      {
        // zod-to-json-schema's default output, as the computer-use server sends.
        name: "records__lookup",
        description: "Look up a record",
        input_schema: {
          $schema: "http://json-schema.org/draft-07/schema#",
          type: "object",
          properties: { id: { type: "number" } },
        },
      },
      {
        name: "records__broken",
        description: "Broken schema",
        input_schema: { type: "not-a-json-type" },
      },
    ];
    try {
      const { tools } = fixture();
      const resolved = await tools.resolveTools(request);
      if (Array.isArray(resolved))
        throw new Error("Missing lifecycle disposer");
      const names = resolved.tools.map((tool) => tool.definition.name);
      expect(names).toContain("records__lookup");
      expect(names).not.toContain("records__broken");
      expect(names).toContain("call_mcp_tool");
      const lookup = resolved.tools.find(
        (tool) => tool.definition.name === "records__lookup",
      )!;
      expect(lookup.definition.input_schema).not.toHaveProperty("$schema");
    } finally {
      mocks.toolDefs = undefined;
    }
  });

  it("connects a pending server only when targeted for discovery", async () => {
    vi.clearAllMocks();
    const { tools } = fixture();
    const resolved = await tools.resolveTools(request);
    const hub = mocks.instance as {
      getPendingServerNames: () => string[];
      getToolDefs: () => Array<{
        name: string;
        description: string;
        input_schema: { type: string; properties: Record<string, never> };
      }>;
    };
    hub.getPendingServerNames = () =>
      mocks.activatePendingServer.mock.calls.length ? [] : ["records"];
    hub.getToolDefs = () =>
      mocks.activatePendingServer.mock.calls.length
        ? [
            {
              name: "records__lookup",
              description: "lookup",
              input_schema: { type: "object", properties: {} },
            },
          ]
        : [];
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const discover = resolved.tools.find(
      (tool) => tool.definition.name === "find_mcp_tools",
    )!;
    const untargeted = await discover.execute({}, executionContext);
    expect(untargeted.modelContent).toContain('"signInNeeded":["records"]');
    expect(mocks.activatePendingServer).not.toHaveBeenCalled();
    const targeted = await discover.execute(
      { server: "records" },
      executionContext,
    );
    expect(targeted.modelContent).toContain("records__lookup");
    expect(mocks.activatePendingServer).toHaveBeenCalledExactlyOnceWith(
      "records",
    );
    const call = resolved.tools.find(
      (tool) => tool.definition.name === "call_mcp_tool",
    )!;
    const input = { server: "records", tool: "lookup", input: { id: 1 } };
    expect(await tools.toolApproval("call_mcp_tool", input)).toMatchObject({
      serverId: "records",
      serverToolName: "lookup",
    });
    expect((await call.execute(input, executionContext)).modelContent).toBe(
      "server result",
    );
    expect(mocks.callTool).toHaveBeenCalledWith(
      "records__lookup",
      { id: 1 },
      expect.objectContaining({ authorizedByCaller: true }),
    );
    await resolved.dispose?.();
    await tools.close();
  });

  it("starts approved .mcp.json servers only on use and stops them when approval ends", async () => {
    vi.clearAllMocks();
    mocks.connect.mockImplementation(async () => undefined);
    let approved = true;
    const projectFile: McpServerConfig = {
      name: "project-tools",
      command: "node",
      toolPolicy: "ask",
      sourceProjectRoots: ["/project"],
      provenance: {
        kind: "project-file",
        projectRoot: "/project",
        sourceServerName: "project-tools",
        fingerprint: "fingerprint",
        grantId: "grant",
      },
    };
    let changed: (() => void) | undefined;
    const stopWatching = vi.fn();
    const tools = createWorkspaceSharedMcpTools({
      secret: "test-secret",
      resolveConfigs: async () => (approved ? [config, projectFile] : [config]),
      baseEnvironment: () => ({}),
      fetch: vi.fn<typeof globalThis.fetch>(),
      authorizeAdmission: async () => true,
      authorizeLaunch: async () => true,
      authorizeNetwork: async () => true,
      clientVersion: "test",
      watchProjectFile: (onChange) => {
        changed = onChange;
        return stopWatching;
      },
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    expect(mocks.connect).toHaveBeenCalledExactlyOnceWith(
      [config, projectFile],
      { trigger: "startup", deferredServerNames: new Set(["project-tools"]) },
    );
    (
      mocks.instance as { getPendingServerNames: () => string[] }
    ).getPendingServerNames = () => ["project-tools"];
    const discover = resolved.tools.find(
      (tool) => tool.definition.name === "find_mcp_tools",
    )!;
    const listed = await discover.execute({}, executionContext);
    expect(JSON.parse(listed.modelContent as string)).toMatchObject({
      signInNeeded: [],
      startsOnUse: ["project-tools"],
    });
    expect(mocks.activatePendingServer).not.toHaveBeenCalled();

    const input = { server: "project-tools", tool: "run", input: {} };
    const proposal = (await tools.toolApproval("call_mcp_tool", input))!;
    await expect(tools.toolPolicy(proposal)).resolves.toBe("ask");

    approved = false;
    changed!();
    expect(mocks.disconnectWithdrawnServers).toHaveBeenCalledOnce();
    await expect(tools.toolPolicy(proposal)).resolves.toBe("deny");
    const refused = await discover.execute(
      { server: "project-tools" },
      executionContext,
    );
    expect(refused.isError).toBe(true);
    expect(mocks.activatePendingServer).not.toHaveBeenCalled();

    await resolved.dispose?.();
    await tools.close();
    expect(stopWatching).toHaveBeenCalledOnce();
  });

  it("lists and reads resources and prompts from the active MCP turn", async () => {
    vi.clearAllMocks();
    const { tools } = fixture();
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const byName = (name: string) =>
      resolved.tools.find((tool) => tool.definition.name === name)!;
    expect(
      (await byName("list_mcp_resources").execute({}, executionContext))
        .modelContent,
    ).toContain("test://item");
    expect(
      (
        await byName("list_mcp_resources").execute(
          { server: "records" },
          executionContext,
        )
      ).modelContent,
    ).toContain("test://item");
    expect(
      (
        await byName("list_mcp_resources").execute(
          { server: "other" },
          executionContext,
        )
      ).modelContent,
    ).toBe("[]");
    expect(
      (await byName("list_mcp_prompts").execute({}, executionContext))
        .modelContent,
    ).toContain("summary");
    expect(
      (
        await byName("list_mcp_prompts").execute(
          { server: "other" },
          executionContext,
        )
      ).modelContent,
    ).toBe("[]");
    expect(
      (
        await byName("read_mcp_resource").execute(
          { server: "records", uri: "test://item" },
          executionContext,
        )
      ).modelContent,
    ).toBe("resource text");
    expect(
      (
        await byName("get_mcp_prompt").execute(
          { server: "records", name: "summary" },
          executionContext,
        )
      ).modelContent,
    ).toBe("prompt text");
    expect(mocks.readResource).toHaveBeenCalledWith("records", "test://item");
    expect(mocks.getPrompt).toHaveBeenCalledWith(
      "records",
      "summary",
      undefined,
    );
    await resolved.dispose?.();
    expect(
      (
        await byName("read_mcp_resource").execute(
          { server: "records", uri: "test://item" },
          executionContext,
        )
      ).isError,
    ).toBe(true);
    await tools.close();
  });

  it("omits changed servers from catalogs and rejects malformed prompt arguments", async () => {
    vi.clearAllMocks();
    let current: McpServerConfig[] = [config];
    const { tools } = fixture(async () => current);
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const byName = (name: string) =>
      resolved.tools.find((tool) => tool.definition.name === name)!;
    expect(
      (
        await byName("get_mcp_prompt").execute(
          { server: "records", name: "summary", arguments: { topic: 42 } },
          executionContext,
        )
      ).isError,
    ).toBe(true);
    expect(mocks.getPrompt).not.toHaveBeenCalled();
    current = [{ ...config, disabled: true }];
    expect(
      (await byName("list_mcp_resources").execute({}, executionContext))
        .modelContent,
    ).toBe("[]");
    expect(
      (await byName("list_mcp_prompts").execute({}, executionContext))
        .modelContent,
    ).toBe("[]");
    await resolved.dispose?.();
    await tools.close();
  });

  it("shares capped error text and forwards each signal but displays only direct calls", async () => {
    vi.clearAllMocks();
    const { tools } = fixture();
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const tail = "x".repeat(100_000);
    mocks.callTool.mockImplementation(async () => ({
      content: [
        { type: "text", text: "failed" },
        { type: "image", text: "ignored" },
        { type: "text", text: tail },
      ],
      isError: true,
    }));
    const expected = `failed\n[image]\n${tail}`.slice(0, 100_000);
    const target = { server: "records", tool: "lookup" };
    for (const name of ["records__lookup", "call_mcp_tool"]) {
      const tool = resolved.tools.find(
        (item) => item.definition.name === name,
      )!;
      const direct = name === "records__lookup";
      const { signal } = new AbortController();
      const result = await tool.execute(
        direct ? {} : { ...target, input: {} },
        { ...executionContext, signal },
      );
      expect(result.modelContent).toBe(expected);
      expect(result.isError).toBe(true);
      expect(result.displayContent).toEqual(
        direct ? { ...target, isError: true } : undefined,
      );
      expect(mocks.callTool).toHaveBeenLastCalledWith(
        "records__lookup",
        {},
        {
          signal: { asymmetricMatch: (value: unknown) => value === signal },
          authorizedByCaller: true,
          requestContext: request,
        },
      );
    }
    await resolved.dispose?.();
    await tools.close();
  });

  it("routes concurrent calls on one server to one elicitation owner and reports status", async () => {
    vi.clearAllMocks();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let invoked = 0;
    mocks.callTool.mockImplementation(async () => {
      invoked++;
      await held;
      return { content: [{ type: "text", text: "server result" }] };
    });
    const onElicitation = vi.fn(async () => ({
      action: "accept" as const,
      content: { answer: "ok" },
    }));
    const onStatus = vi.fn();
    const tools = createWorkspaceSharedMcpTools({
      secret: "test-secret",
      resolveConfigs: async () => [config],
      baseEnvironment: () => ({}),
      fetch: vi.fn<typeof globalThis.fetch>(),
      authorizeAdmission: async () => true,
      authorizeLaunch: async () => true,
      authorizeNetwork: async () => true,
      clientVersion: "test",
      onElicitation,
      onStatus,
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const tool = resolved.tools.find(
      (item) => item.definition.name === "records__lookup",
    )!;
    const first = tool.execute({}, executionContext);
    const second = tool.execute({}, executionContext);
    await vi.waitFor(() => expect(invoked).toBe(2));
    const hub = mocks.hub.mock.lastCall![0] as {
      notify: (level: string, message: string) => Promise<unknown>;
    };
    await hub.notify("warning", "connection notice");
    expect(onStatus).toHaveBeenCalledWith("connection notice");
    const instance = mocks.instance as
      | {
          onElicitation?: (
            input: unknown,
            resolve: (value: unknown) => void,
            cancel: () => void,
          ) => void;
        }
      | undefined;
    expect(instance).toBeDefined();
    const resolve = vi.fn();
    const cancel = vi.fn();
    instance?.onElicitation?.(
      {
        serverName: "records",
        message: "Enter answer",
        fields: [{ name: "answer", kind: "string", required: true }],
      },
      resolve,
      cancel,
    );
    await vi.waitFor(() =>
      expect(resolve).toHaveBeenCalledWith({ answer: "ok" }),
    );
    expect(cancel).not.toHaveBeenCalled();
    release();
    await Promise.all([first, second]);
    await resolved.dispose?.();
    await tools.close();
  });

  it("binds admission, tool policy and disposal to the resolving turn", async () => {
    vi.clearAllMocks();
    const { tools, authorizeNetwork } = fixture();
    mocks.connect.mockImplementation(async () => {
      const [host] = mocks.hub.mock.lastCall!;
      expect(host.getRequestContext()).toEqual(request);
      expect(
        await host.authorizeNativeConnection({
          config,
          context: request,
          transport: "streamable-http",
          url: config.url,
        }),
      ).toBe(true);
    });
    const resolved = await tools.resolveTools(request);
    expect(Array.isArray(resolved)).toBe(false);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const [host, , policy] = mocks.hub.mock.lastCall!;
    expect(host.getRequestContext()).toBeUndefined();
    expect(authorizeNetwork).toHaveBeenCalledWith(
      expect.objectContaining({
        serverId: "records",
        destination: "https://example.test/mcp",
      }),
      request,
    );
    expect(
      await policy.onBeforeToolCall({
        context: request,
        config,
        bareToolName: "lookup",
        approvedByCaller: true,
      }),
    ).toBe("allow");
    const proposed = await tools.toolApproval("records__lookup", { id: 1 });
    expect(proposed).toMatchObject({
      kind: "shared_mcp_tool_call",
      serverToolName: "lookup",
    });
    const changed = await tools.toolApproval("records__lookup", { id: 2 });
    expect(changed?.operationDigest).not.toBe(proposed?.operationDigest);
    expect(await tools.toolPolicy(proposed!)).toBe("ask");
    await resolved.dispose?.();
    expect(mocks.disconnectAll).not.toHaveBeenCalled();
    await tools.close();
    expect(mocks.disconnectAll).toHaveBeenCalledOnce();
  });

  it("rejects project definitions before transport admission when project trust is denied", async () => {
    vi.clearAllMocks();
    const projectConfig: McpServerConfig = {
      ...config,
      sourceProjectRoots: ["/project"],
    };
    const authorizeAdmission = vi.fn(async () => false);
    const authorizeNetwork = vi.fn(async () => true);
    const tools = createWorkspaceSharedMcpTools({
      secret: "test-secret",
      resolveConfigs: async () => [projectConfig],
      baseEnvironment: () => ({}),
      fetch: vi.fn<typeof globalThis.fetch>(),
      authorizeAdmission,
      authorizeLaunch: async () => true,
      authorizeNetwork,
      clientVersion: "test",
    });
    mocks.connect.mockImplementation(async () => {
      const [host] = mocks.hub.mock.lastCall!;
      expect(
        await host.authorizeNativeConnection({
          config: projectConfig,
          context: request,
          transport: "streamable-http",
          url: projectConfig.url,
        }),
      ).toBe(false);
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    expect(authorizeAdmission).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "shared_mcp_project_admission",
        serverId: "records",
        projectRoot: "/project",
      }),
      request,
    );
    expect(authorizeNetwork).not.toHaveBeenCalled();
    await resolved.dispose?.();
    await tools.close();
  });

  it("marks user-configured proposals and starts their connections without blocking the turn", async () => {
    vi.clearAllMocks();
    const stdioConfig: McpServerConfig = {
      name: "local",
      command: "npx",
      args: ["server"],
    };
    const authorizeLaunch = vi.fn(async () => true);
    const authorizeNetwork = vi.fn(async () => true);
    const tools = createWorkspaceSharedMcpTools({
      secret: "test-secret",
      resolveConfigs: async () => [stdioConfig, config],
      baseEnvironment: () => ({}),
      fetch: vi.fn<typeof globalThis.fetch>(),
      authorizeAdmission: async () => true,
      authorizeLaunch,
      authorizeNetwork,
      clientVersion: "test",
      connectUserServersInBackground: true,
    });
    let finishStartup!: () => void;
    const startupHeld = new Promise<void>((resolve) => {
      finishStartup = resolve;
    });
    let connected = false;
    mocks.connect.mockImplementation(async () => {
      const [host] = mocks.hub.mock.lastCall!;
      await host.authorizeNativeConnection({
        config: stdioConfig,
        context: request,
        transport: "stdio",
        command: "npx",
        args: ["server"],
        env: {},
      });
      await host.authorizeNativeConnection({
        config,
        context: request,
        transport: "streamable-http",
        url: config.url,
      });
      await startupHeld;
      connected = true;
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    expect(connected).toBe(false);
    await vi.waitFor(() => expect(authorizeNetwork).toHaveBeenCalled());
    expect(authorizeLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "local", userConfigured: true }),
      request,
    );
    expect(authorizeNetwork).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "records", userConfigured: true }),
      request,
    );
    finishStartup();
    await vi.waitFor(() => expect(connected).toBe(true));
    await resolved.dispose?.();
    await tools.close();
  });

  it("waits for startup when a project server needs an admission decision", async () => {
    vi.clearAllMocks();
    const projectConfig: McpServerConfig = {
      ...config,
      sourceProjectRoots: ["/project"],
    };
    const tools = createWorkspaceSharedMcpTools({
      secret: "test-secret",
      resolveConfigs: async () => [projectConfig],
      baseEnvironment: () => ({}),
      fetch: vi.fn<typeof globalThis.fetch>(),
      authorizeAdmission: async () => true,
      authorizeLaunch: async () => true,
      authorizeNetwork: async () => true,
      clientVersion: "test",
      connectUserServersInBackground: true,
    });
    let connected = false;
    mocks.connect.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      connected = true;
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    expect(connected).toBe(true);
    await resolved.dispose?.();
    await tools.close();
  });

  it("keeps connections across turns without retaining old turn authority", async () => {
    vi.clearAllMocks();
    const { tools } = fixture();
    let staleFetch: (() => Promise<Response>) | undefined;
    mocks.connect.mockImplementation(async () => {
      const [host] = mocks.hub.mock.lastCall!;
      const native = host.createNativeFetch(config);
      staleFetch = () => native(config.url!);
    });
    const first = await tools.resolveTools(request);
    if (Array.isArray(first)) throw new Error("Missing lifecycle disposer");
    const [host, , policy] = mocks.hub.mock.lastCall!;
    const native = host.createNativeFetch(config);
    await first.dispose?.();
    expect(host.getRequestContext()).toBeUndefined();
    await expect(native(config.url)).rejects.toThrow(
      "mcp_remote_destination_not_authorized",
    );
    expect(
      await policy.onBeforeToolCall({
        context: request,
        config,
        bareToolName: "lookup",
        approvedByCaller: true,
      }),
    ).toBe("deny");
    const next = { ...request, turnId: "next-turn" };
    const second = await tools.resolveTools(next);
    if (Array.isArray(second)) throw new Error("Missing lifecycle disposer");
    expect(mocks.hub).toHaveBeenCalledOnce();
    expect(mocks.disconnectAll).not.toHaveBeenCalled();
    expect(host.getRequestContext()).toBeUndefined();
    await expect(staleFetch!()).rejects.toThrow(
      "mcp_remote_destination_not_authorized",
    );
    expect(
      await policy.onBeforeToolCall({
        context: request,
        config,
        bareToolName: "lookup",
        approvedByCaller: true,
      }),
    ).toBe("deny");
    expect(
      await policy.onBeforeToolCall({
        context: next,
        config,
        bareToolName: "lookup",
        approvedByCaller: true,
      }),
    ).toBe("allow");
    await second.dispose?.();
    await tools.closeSession(request.sessionId);
    expect(mocks.disconnectAll).toHaveBeenCalledOnce();
  });

  it("rejects a concurrent operation in the same session", async () => {
    vi.clearAllMocks();
    const { tools } = fixture();
    const first = await tools.resolveTools(request);
    if (Array.isArray(first)) throw new Error("Missing lifecycle disposer");
    await expect(
      tools.resolveTools({ ...request, turnId: "overlapping-turn" }),
    ).rejects.toThrow("mcp_session_operation_already_active");
    expect(mocks.hub).toHaveBeenCalledOnce();
    await first.dispose?.();
    await tools.close();
  });

  it("separates session connections and retires changed config", async () => {
    vi.clearAllMocks();
    let current = [config];
    const { tools } = fixture(async () => current);
    const first = await tools.resolveTools(request);
    if (Array.isArray(first)) throw new Error("Missing lifecycle disposer");
    await first.dispose?.();
    const child = await tools.resolveTools({
      ...request,
      sessionId: "child-session",
      turnId: "child-turn",
    });
    if (Array.isArray(child)) throw new Error("Missing lifecycle disposer");
    expect(mocks.hub).toHaveBeenCalledTimes(2);
    await child.dispose?.();
    current = [{ ...config, url: "https://changed.example.test/mcp" }];
    const next = await tools.resolveTools({ ...request, turnId: "next-turn" });
    if (Array.isArray(next)) throw new Error("Missing lifecycle disposer");
    expect(mocks.hub).toHaveBeenCalledTimes(3);
    expect(mocks.disconnectAll).toHaveBeenCalledOnce();
    await next.dispose?.();
    await tools.close();
    expect(mocks.disconnectAll).toHaveBeenCalledTimes(3);
  });

  it("uses the same native policy for proposal and dispatch", async () => {
    vi.clearAllMocks();
    let active: McpServerConfig = { ...config, allowedTools: ["lookup"] };
    const { tools } = fixture(async () => [active]);
    const approved = await tools.toolApproval("records__lookup", { id: 1 });
    expect(await tools.toolPolicy(approved!)).toBe("allow");
    const resolved = await tools.resolveTools(request);
    const [, , policy] = mocks.hub.mock.lastCall!;
    expect(
      await policy.onBeforeToolCall({
        context: request,
        config: active,
        bareToolName: "lookup",
        approvedByCaller: false,
      }),
    ).toBe("allow");
    active = { ...config, toolPolicy: "ask" };
    expect(await tools.toolPolicy(approved!)).toBe("deny");
    await resolved.dispose?.();
    await tools.close();
  });

  it("does not grant a prefix server's policy to an unaddressable server", async () => {
    vi.clearAllMocks();
    const { tools } = fixture(async () => [
      { ...config, name: "records__private", toolPolicy: "allow" },
    ]);
    expect(
      await tools.toolApproval("records__private__lookup", {}),
    ).toBeUndefined();
  });

  it("uses separate fetch paths for approved native HTTP and public OAuth", async () => {
    vi.clearAllMocks();
    const nativeFetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response("ok"),
    );
    const oauthFetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response("ok"),
    );
    const authorizeNetwork = vi.fn(async () => true);
    let oauthRequestFetch: typeof globalThis.fetch | undefined;
    const createOAuthProvider: NonNullable<
      CreateWorkspaceSharedMcpToolsOptions["createOAuthProvider"]
    > = async (_config, _turn, fetch) => {
      oauthRequestFetch = fetch;
      return {} as McpHubOAuthProvider;
    };
    const localConfig = { ...config, url: "http://127.0.0.1:8000/mcp" };
    const tools = createWorkspaceSharedMcpTools({
      secret: "test-secret",
      resolveConfigs: async () => [localConfig],
      baseEnvironment: () => ({}),
      fetch: oauthFetch,
      nativeFetch,
      authorizeAdmission: async () => true,
      authorizeLaunch: async () => true,
      authorizeNetwork,
      createOAuthProvider,
      clientVersion: "test",
    });
    mocks.connect.mockImplementation(async () => {
      const [host] = mocks.hub.mock.lastCall!;
      const native = host.createNativeFetch(localConfig);
      await native("http://127.0.0.1:8000/mcp");
      expect(nativeFetch).toHaveBeenCalledOnce();
      expect(oauthFetch).not.toHaveBeenCalled();
      const oauth = host.createOAuthProvider;
      await oauth("records", "http://127.0.0.1:8000/mcp");
      expect(oauthRequestFetch).toBeDefined();
      await expect(
        oauthRequestFetch!("http://127.0.0.1:8000/token"),
      ).rejects.toThrow("mcp_remote_destination_not_authorized");
      await oauthRequestFetch!("https://example.test/token");
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    expect(nativeFetch).toHaveBeenCalledOnce();
    expect(oauthFetch).toHaveBeenCalledOnce();
    await resolved.dispose?.();
    await tools.close();
  });

  it("requires destination approval before launching mcp-remote", async () => {
    vi.clearAllMocks();
    const remote: McpServerConfig = {
      name: "records",
      command: "mcp-remote",
      args: ["https://example.test/mcp"],
    };
    const { tools, authorizeLaunch, authorizeNetwork } = fixture(async () => [
      remote,
    ]);
    mocks.connect.mockImplementation(async () => {
      const [host] = mocks.hub.mock.lastCall!;
      expect(
        await host.authorizeNativeConnection({
          config: remote,
          context: request,
          transport: "stdio",
          command: remote.command,
          args: remote.args,
          env: {},
          remoteServerUrl: remote.args?.[0],
        }),
      ).toBe(true);
    });
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    expect(authorizeNetwork).toHaveBeenCalledOnce();
    expect(authorizeLaunch).toHaveBeenCalledOnce();
    await resolved.dispose?.();
    await tools.close();
  });

  it("denies stale configs and prevents tool calls after a config change", async () => {
    vi.clearAllMocks();
    let current: McpServerConfig[] = [config];
    const { tools, authorizeNetwork } = fixture(async () => current);
    const resolved = await tools.resolveTools(request);
    if (Array.isArray(resolved)) throw new Error("Missing lifecycle disposer");
    const [host] = mocks.hub.mock.lastCall!;
    current = [];
    expect(
      await host.authorizeNativeConnection({
        config,
        context: request,
        transport: "streamable-http",
        url: config.url,
      }),
    ).toBe(false);
    expect(authorizeNetwork).not.toHaveBeenCalled();
    const proposed = await tools.toolApproval("records__lookup", { id: 1 });
    expect(proposed).toBeUndefined();
    const execution = await resolved.tools[0].execute(
      { id: 1 },
      {
        ...request,
        model: {
          model: { providerId: "fixture", modelId: "fixture-model" },
          source: "runtime",
        },
        signal: new AbortController().signal,
      },
    );
    expect(execution.isError).toBe(true);
    expect(mocks.callTool).not.toHaveBeenCalled();
    await resolved.dispose?.();
    await tools.close();
    expect(mocks.disconnectAll).toHaveBeenCalledOnce();
  });
});
