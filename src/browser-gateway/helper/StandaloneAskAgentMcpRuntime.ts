import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { auth } from "./standaloneMcpSdkAuth.js";
import type {
  CreateNodeHostMcpRemoteToolsOptions,
  CreateNodeHostMcpStdioToolsOptions,
  NodeHostMcpFormElicitationHandler,
  NodeHostMcpRemoteServer,
  NodeHostMcpResourcePromptProvider,
  NodeHostMcpStdioServer,
  ResolveNodeHostMcpRemoteOAuthProvider,
} from "@agentlink/node-host" with { "resolution-mode": "import" };
import {
  McpClientHub,
  McpOperationRegistry,
  authorizeMcpToolCall,
  type McpHubHost,
} from "@agentlink/node-host";
import { StandaloneMcpHubOAuthProvider } from "./StandaloneMcpHubOAuthProvider.js";
import type { StandaloneMcpConnectionOAuthRequest } from "./StandaloneMcpOAuthRuntime.js";
import type {
  AgentPrincipal,
  AgentResolvedModelSelection,
  HostTool,
  HostToolResult,
} from "@agentlink/core";
import type { CoreModelToolDefinition } from "@agentlink/core/model-runtime";
import type { ToolResult } from "@agentlink/protocol/tool-result";

import {
  loadAskAgentMcpConfigs,
  type McpServerConfig,
} from "../../agent/mcpConfig.js";
import {
  CALL_MCP_TOOL_DEFINITION,
  MCP_META_TOOL_DEFINITIONS,
} from "../../shared/mcpToolDefinitions.js";
import { isSupportedStandaloneMcpOAuthDestination } from "./standaloneMcpOAuthPolicy.js";

const STANDALONE_MCP_PRINCIPAL: AgentPrincipal = {
  tenantId: "agentlink-desktop",
  subjectId: "ask-agent",
};
const DEFAULT_MCP_TIMEOUT_MS = 60_000;
const DESKTOP_MCP_PROFILE = "desktop-profile";
const FIND_MCP_TOOLS_DEFINITION = MCP_META_TOOL_DEFINITIONS.find(
  (tool) => tool.name === "find_mcp_tools",
)!;
const MCP_RESOURCE_PROMPT_DEFINITIONS = MCP_META_TOOL_DEFINITIONS.filter(
  (tool) => tool.name !== "find_mcp_tools",
);

export interface StandaloneAskAgentMcpApprovalRequirement {
  readonly serverName: string;
  readonly bareToolName: string;
  readonly input: Record<string, unknown>;
}

export interface StandaloneAskAgentMcpTurn {
  readonly sessionId: string;
  readonly turnId: string;
  readonly tools: readonly CoreModelToolDefinition[];
  readonly parallelSafeToolNames: readonly string[];
  readonly parallelSafeServerNames: readonly string[];
  getApprovalRequirement?(
    toolName: string,
    input: Record<string, unknown>,
  ): StandaloneAskAgentMcpApprovalRequirement | undefined;
  execute(
    toolName: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
    invocation: { readonly sessionId: string; readonly turnId: string },
    approved?: boolean,
  ): Promise<ToolResult>;
}

export interface PrepareStandaloneAskAgentMcpTurnRequest {
  readonly sessionId: string;
  readonly turnId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly signal?: AbortSignal;
  readonly onElicitation?: NodeHostMcpFormElicitationHandler;
}

interface StandaloneAskAgentMcpRuntimeOptions {
  readonly loadConfigs?: () => Promise<McpServerConfig[]>;
  readonly createStdioTools?: (
    options: CreateNodeHostMcpStdioToolsOptions,
  ) => import("@agentlink/core").HostToolResolver;
  readonly createRemoteTools?: (
    options: CreateNodeHostMcpRemoteToolsOptions,
  ) => import("@agentlink/core").HostToolResolver;
  readonly createStdioResourcePrompts?: (
    options: CreateNodeHostMcpStdioToolsOptions,
    request: import("@agentlink/node-host", {
      with: { "resolution-mode": "import" },
    }).NodeHostMcpResourcePromptContext,
  ) => Promise<NodeHostMcpResourcePromptProvider>;
  readonly createRemoteResourcePrompts?: (
    options: CreateNodeHostMcpRemoteToolsOptions,
    request: import("@agentlink/node-host", {
      with: { "resolution-mode": "import" },
    }).NodeHostMcpResourcePromptContext,
  ) => Promise<NodeHostMcpResourcePromptProvider>;
  readonly resolveExecutable?: (command: string) => Promise<string | undefined>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly homeDirectory?: string;
  readonly temporaryDirectory?: string;
  readonly clientVersion?: string;
  readonly resolveOAuthProvider?: ResolveNodeHostMcpRemoteOAuthProvider;
  readonly resolveConnectionOAuthProvider?: (
    request: StandaloneMcpConnectionOAuthRequest,
  ) => Promise<import("@modelcontextprotocol/client", {
        with: { "resolution-mode": "import" },
      }).OAuthClientProvider | undefined>;
  readonly createHub?: (
    host: McpHubHost,
    clientVersion: string,
    options: ConstructorParameters<typeof McpClientHub>[2],
  ) => McpClientHub;
}

/**
 * Desktop-only projectless MCP runtime. The shared Ask Agent config selects
 * servers. Tools using the default `ask` policy remain fail-closed until the
 * helper supplies explicit call authority. Browser Ask Agent keeps its existing
 * VS Code bridge.
 */
export class StandaloneAskAgentMcpRuntime {
  private readonly loadConfigs: () => Promise<McpServerConfig[]>;
  private readonly createStdioTools:
    | StandaloneAskAgentMcpRuntimeOptions["createStdioTools"]
    | undefined;
  private readonly createRemoteTools:
    | StandaloneAskAgentMcpRuntimeOptions["createRemoteTools"]
    | undefined;
  private readonly createStdioResourcePrompts:
    | StandaloneAskAgentMcpRuntimeOptions["createStdioResourcePrompts"]
    | undefined;
  private readonly createRemoteResourcePrompts:
    | StandaloneAskAgentMcpRuntimeOptions["createRemoteResourcePrompts"]
    | undefined;
  private readonly resolveExecutable: (
    command: string,
  ) => Promise<string | undefined>;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly homeDirectory: string;
  private readonly temporaryDirectory: string;
  private readonly clientVersion: string;
  private readonly resolveOAuthProvider:
    | ResolveNodeHostMcpRemoteOAuthProvider
    | undefined;
  private readonly resolveConnectionOAuthProvider:
    | NonNullable<
        StandaloneAskAgentMcpRuntimeOptions["resolveConnectionOAuthProvider"]
      >
    | undefined;
  private readonly oauthOperationSignals = new Map<string, AbortSignal>();
  private readonly createHub: NonNullable<
    StandaloneAskAgentMcpRuntimeOptions["createHub"]
  >;
  private readonly hubs = new Map<
    string,
    {
      hub: McpClientHub;
      fingerprint: string;
      configs: McpServerConfig[];
      configByName: Map<string, McpServerConfig>;
      sourceConfigByName: Map<string, McpServerConfig>;
      activeTurn?: PrepareStandaloneAskAgentMcpTurnRequest;
      operations: McpOperationRegistry<PrepareStandaloneAskAgentMcpTurnRequest>;
    }
  >();
  private readonly preparations = new Map<string, Promise<void>>();
  private disposed = false;
  private reauthenticating = false;

  constructor(options: StandaloneAskAgentMcpRuntimeOptions = {}) {
    this.loadConfigs = options.loadConfigs ?? loadAskAgentMcpConfigs;
    this.createStdioTools = options.createStdioTools;
    this.createRemoteTools = options.createRemoteTools;
    this.createStdioResourcePrompts = options.createStdioResourcePrompts;
    this.createRemoteResourcePrompts = options.createRemoteResourcePrompts;
    this.environment = options.environment ?? process.env;
    this.homeDirectory = options.homeDirectory ?? os.homedir();
    this.temporaryDirectory = options.temporaryDirectory ?? os.tmpdir();
    this.clientVersion = options.clientVersion?.trim() || "dev";
    this.resolveOAuthProvider = options.resolveOAuthProvider;
    this.resolveConnectionOAuthProvider =
      options.resolveConnectionOAuthProvider;
    this.createHub =
      options.createHub ?? ((...args) => new McpClientHub(...args));
    this.resolveExecutable =
      options.resolveExecutable ??
      ((command) => resolveConfiguredExecutable(command, this.environment));
  }

  async start(): Promise<void> {
    if (this.disposed) throw new Error("standalone_mcp_runtime_disposed");
    const configs = (await this.loadConfigs()).filter(
      (config) => !config.disabled && isSafeServerName(config.name),
    );
    await this.prepareSharedTurn(undefined, configs);
  }

  async refresh(): Promise<void> {
    await this.start();
    const hub = this.hubs.get(DESKTOP_MCP_PROFILE)?.hub;
    if (!hub) return;
    const pending = new Set(hub.getPendingServerNames());
    await Promise.allSettled(
      hub
        .getServerInfos()
        .filter(
          (server) =>
            server.status !== "connected" && !pending.has(server.name),
        )
        .map((server) => hub.reconnectServer(server.name)),
    );
  }

  getServerInfos(): import("@agentlink/node-host").McpServerInfo[] {
    return this.hubs.get(DESKTOP_MCP_PROFILE)?.hub.getServerInfos() ?? [];
  }

  async prepareTurn(
    request: PrepareStandaloneAskAgentMcpTurnRequest,
  ): Promise<StandaloneAskAgentMcpTurn> {
    if (this.disposed) throw new Error("standalone_mcp_runtime_disposed");
    const current = this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn;
    if (current && current !== request && !current.signal?.aborted)
      throw new Error("standalone_mcp_turn_already_attached");

    const configs = (await this.loadConfigs()).filter(
      (config) => !config.disabled && isSafeServerName(config.name),
    );
    const configByName = new Map(
      configs.map((config) => [config.name, config]),
    );
    if (
      !this.createStdioTools &&
      !this.createRemoteTools &&
      !this.createStdioResourcePrompts &&
      !this.createRemoteResourcePrompts
    ) {
      const turn = await this.prepareSharedTurn(request, configs);
      if (!turn) throw new Error("standalone_mcp_profile_not_ready");
      return turn;
    }
    const stdioServers = await this.resolveStdioServers(configs);
    const remoteServers = resolveRemoteServers(configs);
    const resolverRequest = {
      principal: STANDALONE_MCP_PRINCIPAL,
      sessionId: request.sessionId,
      turnId: request.turnId,
      input: { text: "", attachments: undefined },
      signal: request.signal,
    };
    const nodeHost =
      this.createStdioTools &&
      this.createRemoteTools &&
      this.createStdioResourcePrompts &&
      this.createRemoteResourcePrompts
        ? undefined
        : await import("@agentlink/node-host");
    const createStdioTools =
      this.createStdioTools ?? nodeHost!.createNodeHostMcpStdioTools;
    const createRemoteTools =
      this.createRemoteTools ?? nodeHost!.createNodeHostMcpRemoteTools;
    const createStdioResourcePrompts =
      this.createStdioResourcePrompts ??
      nodeHost!.createNodeHostMcpStdioResourcePrompts;
    const createRemoteResourcePrompts =
      this.createRemoteResourcePrompts ??
      nodeHost!.createNodeHostMcpRemoteResourcePrompts;
    const stdioOptions: CreateNodeHostMcpStdioToolsOptions = {
      resolveServers: () => stdioServers,
      authorizeLaunch: ({ server }) =>
        stdioServers.some((candidate) => sameStdioServer(candidate, server)),
      clientName: "agentlink-desktop",
      clientVersion: this.clientVersion,
      onElicitation: request.onElicitation,
    };
    const remoteOptions: CreateNodeHostMcpRemoteToolsOptions = {
      resolveServers: () => remoteServers,
      authorizeNetwork: ({ serverId, url }) =>
        remoteServers.some(
          (server) =>
            server.id === serverId &&
            safeOrigin(server.url) !== undefined &&
            safeOrigin(server.url) === url.origin,
        ),
      authorizeOAuthNetwork: ({ serverId, url }) =>
        remoteServers.some((server) => server.id === serverId) &&
        isSupportedStandaloneMcpOAuthDestination(url),
      clientName: "agentlink-desktop",
      clientVersion: this.clientVersion,
      signal: request.signal,
      onElicitation: request.onElicitation,
      resolveOAuthProvider: this.resolveOAuthProvider,
    };
    const [stdioTools, stdioResources] = await waitForAbortable(
      Promise.all([
        createStdioTools(stdioOptions)(resolverRequest),
        createStdioResourcePrompts(stdioOptions, resolverRequest),
      ]),
      request.signal,
    );
    // Remote tool and resource discovery may both trigger OAuth. Run them in
    // sequence so one server cannot open competing authorization flows for the
    // same turn; the second connection reuses the credentials saved by the first.
    const remoteTools = await waitForAbortable(
      Promise.resolve(createRemoteTools(remoteOptions)(resolverRequest)),
      request.signal,
    );
    const remoteResources = await waitForAbortable(
      createRemoteResourcePrompts(remoteOptions, resolverRequest),
      request.signal,
    );
    const resourcePrompts = combineResourcePromptProviders([
      {
        provider: stdioResources,
        serverNames: stdioServers.map((server) => server.id),
      },
      {
        provider: remoteResources,
        serverNames: remoteServers.map((server) => server.id),
      },
    ]);
    const tools = deduplicateTools([...stdioTools, ...remoteTools]).filter(
      (tool) => isConfiguredTool(configByName, tool.definition.name),
    );
    const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
    const approvalByName = new Map(
      tools.map((tool) => [
        tool.definition.name,
        getConfiguredToolApproval(configByName, tool.definition.name),
      ]),
    );
    const parallelCapableServers = new Set(
      configs
        .filter((config) => config.supportsParallelToolCalls === true)
        .map((config) => config.name),
    );
    const parallelSafeServerNames = configs
      .filter(
        (config) =>
          config.supportsParallelToolCalls === true &&
          config.toolPolicy === "allow",
      )
      .map((config) => config.name);
    const model: AgentResolvedModelSelection = {
      model: { providerId: request.providerId, modelId: request.modelId },
      source: "turn",
    };

    return Object.freeze({
      sessionId: request.sessionId,
      turnId: request.turnId,
      tools: Object.freeze([
        ...tools.map((tool) => structuredClone(tool.definition)),
        structuredClone(FIND_MCP_TOOLS_DEFINITION),
        structuredClone(CALL_MCP_TOOL_DEFINITION),
        ...MCP_RESOURCE_PROMPT_DEFINITIONS.map((definition) =>
          structuredClone(definition),
        ),
      ]),
      parallelSafeToolNames: Object.freeze(
        tools
          .filter(
            (tool) =>
              approvalByName.get(tool.definition.name) === "allow" &&
              (tool.parallelSafe ||
                parallelCapableServers.has(
                  serverNameForTool(tool.definition.name),
                )),
          )
          .map((tool) => tool.definition.name),
      ),
      parallelSafeServerNames: Object.freeze(parallelSafeServerNames),
      getApprovalRequirement: (
        toolName: string,
        input: Record<string, unknown>,
      ) => {
        const call = resolveMcpToolCall(toolName, input);
        if (!call || approvalByName.get(call.toolName) !== "ask")
          return undefined;
        const names = splitMcpToolName(call.toolName);
        return names ? { ...names, input: call.input } : undefined;
      },
      execute: async (
        toolName: string,
        input: Record<string, unknown>,
        signal: AbortSignal,
        invocation: { readonly sessionId: string; readonly turnId: string },
        approved = false,
      ) => {
        if (
          invocation.sessionId !== request.sessionId ||
          invocation.turnId !== request.turnId
        ) {
          return toolError(
            "MCP tool invocation does not match the prepared turn",
          );
        }
        if (toolName === "find_mcp_tools") {
          return findMcpTools(tools, input);
        }
        if (toolName === "list_mcp_resources") {
          return jsonToolResult(
            filterByMcpServer(resourcePrompts.listResources(), input),
          );
        }
        if (toolName === "read_mcp_resource") {
          const serverName = requiredInputText(input.server);
          const uri = requiredInputText(input.uri);
          if (!serverName || !uri)
            return toolError("MCP resource request is invalid");
          return await resourcePrompts.readResource({
            principal: STANDALONE_MCP_PRINCIPAL,
            ...invocation,
            signal,
            serverName,
            uri,
          });
        }
        if (toolName === "list_mcp_prompts") {
          return jsonToolResult(
            filterByMcpServer(resourcePrompts.listPrompts(), input),
          );
        }
        if (toolName === "get_mcp_prompt") {
          const serverName = requiredInputText(input.server);
          const name = requiredInputText(input.name);
          const args = stringRecord(input.arguments);
          if (!serverName || !name || args === null) {
            return toolError("MCP prompt request is invalid");
          }
          return await resourcePrompts.getPrompt({
            principal: STANDALONE_MCP_PRINCIPAL,
            ...invocation,
            signal,
            serverName,
            name,
            ...(args ? { arguments: args } : {}),
          });
        }
        const call = resolveMcpToolCall(toolName, input);
        if (!call) return toolError("MCP tool request is invalid");
        const tool = byName.get(call.toolName);
        if (!tool) return toolError("MCP tool is not available");
        if (approvalByName.get(call.toolName) === "ask" && !approved) {
          return toolError("MCP tool requires user approval");
        }
        const validation = tool.validate(call.input);
        if (!validation.valid) return toolError("MCP tool input is invalid");
        const result = await tool.executeValidated(validation.input, {
          principal: STANDALONE_MCP_PRINCIPAL,
          sessionId: invocation.sessionId,
          turnId: invocation.turnId,
          model,
          signal,
        });
        return hostToolResultToToolResult(result);
      },
    });
  }

  private async prepareSharedTurn(
    request: PrepareStandaloneAskAgentMcpTurnRequest | undefined,
    configs: McpServerConfig[],
  ): Promise<StandaloneAskAgentMcpTurn | undefined> {
    // Resolving executables is intentionally done before connection approval.
    const resolved = (
      await Promise.all(
        configs.map(async (config) => {
          if ((config.type ?? "stdio") !== "stdio") return config;
          if (!config.command) return undefined;
          const command = await this.resolveExecutable(config.command);
          return command
            ? { ...config, command, cwd: this.homeDirectory }
            : undefined;
        }),
      )
    ).filter((config): config is McpServerConfig => config !== undefined);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(resolved))
      .digest("hex");
    const previous = this.preparations.get(DESKTOP_MCP_PROFILE);
    const isCurrent = () => !this.disposed;
    const preparation = (async () => {
      if (previous) await Promise.allSettled([previous]);
      if (!isCurrent()) throw new Error("standalone_mcp_session_disposed");
      let entry = this.hubs.get(DESKTOP_MCP_PROFILE);
      if (entry) {
        if (request && entry.activeTurn && entry.activeTurn !== request) {
          if (!entry.activeTurn.signal?.aborted)
            throw new Error("standalone_mcp_turn_already_attached");
          entry.operations.cancelOwner(entry.activeTurn);
        }
        if (request) entry.activeTurn = request;
        entry.sourceConfigByName.clear();
        for (const config of configs)
          entry.sourceConfigByName.set(config.name, config);
      }
      if (!entry) {
        const operations =
          new McpOperationRegistry<PrepareStandaloneAskAgentMcpTurnRequest>();
        const profileConfigs = [...resolved];
        const sourceConfigByName = new Map(
          configs.map((config) => [config.name, config]),
        );
        const configByName = new Map(
          profileConfigs.map((config) => [config.name, config]),
        );
        const host: McpHubHost = {
          getRequestContext: () => {
            const active = this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn;
            return active?.signal?.aborted
              ? undefined
              : active
                ? {
                    principal: STANDALONE_MCP_PRINCIPAL,
                    sessionId: active.sessionId,
                    turnId: active.turnId,
                  }
                : undefined;
          },
          authorizeNativeConnection: async (connection) => {
            const current = configByName.get(connection.config.name);
            if (!current || current !== connection.config || this.disposed)
              return false;
            const latest = (await this.loadConfigs()).find(
              (candidate) =>
                candidate.name === current.name && !candidate.disabled,
            );
            if (
              !latest ||
              JSON.stringify(latest) !==
                JSON.stringify(sourceConfigByName.get(current.name))
            )
              return false;
            if (connection.transport === "stdio") {
              return (
                connection.command === current.command &&
                connection.cwd === this.homeDirectory &&
                JSON.stringify(connection.env) ===
                  JSON.stringify(
                    buildStandaloneMcpEnvironment(
                      this.environment,
                      current.env,
                      this.homeDirectory,
                      this.temporaryDirectory,
                    ),
                  )
              );
            }
            return (
              connection.url === current.url &&
              safeOrigin(connection.url) !== undefined
            );
          },
          // The node-host OAuth provider requires HTTPS, unlike the MCP transport.
          supportsOAuth: (url) => new URL(url).protocol === "https:",
          createOAuthProvider:
            this.resolveOAuthProvider || this.resolveConnectionOAuthProvider
              ? async (name, url) => {
                  const config = configByName.get(name);
                  if (!config || config.url !== url || !safeOrigin(url)) {
                    throw new Error("standalone_mcp_oauth_config_changed");
                  }
                  const assertConfigurationCurrent = async () => {
                    const latest = (await this.loadConfigs()).find(
                      (candidate) =>
                        candidate.name === name && !candidate.disabled,
                    );
                    if (
                      this.disposed ||
                      configByName.get(name) !== config ||
                      !latest ||
                      JSON.stringify(latest) !==
                        JSON.stringify(sourceConfigByName.get(name))
                    ) {
                      throw new Error("standalone_mcp_oauth_config_changed");
                    }
                  };
                  const fetch: typeof globalThis.fetch = async (
                    input,
                    init,
                  ) => {
                    await assertConfigurationCurrent();
                    return globalThis.fetch(input, init);
                  };
                  const getAuthorizationSignal = () =>
                    this.oauthOperationSignals.get(name);
                  const provider = this.resolveConnectionOAuthProvider
                    ? await this.resolveConnectionOAuthProvider({
                        principal: STANDALONE_MCP_PRINCIPAL,
                        server: {
                          id: name,
                          oauthForceDcr: config.oauthForceDcr,
                          transport:
                            config.type === "sse" ? "sse" : "streamable-http",
                          url,
                        },
                        url: new URL(url),
                        fetch,
                        assertConfigurationCurrent,
                        getAuthorizationSignal: ({ serverName }) =>
                          serverName === name
                            ? getAuthorizationSignal()
                            : undefined,
                      })
                    : await (async () => {
                        const active =
                          this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn;
                        if (
                          !active ||
                          active.signal?.aborted ||
                          this.disposed
                        ) {
                          throw new Error(
                            "standalone_mcp_oauth_no_active_turn",
                          );
                        }
                        return await this.resolveOAuthProvider!({
                          principal: STANDALONE_MCP_PRINCIPAL,
                          sessionId: active.sessionId,
                          turnId: active.turnId,
                          signal: active.signal,
                          server: {
                            id: name,
                            oauthForceDcr: config.oauthForceDcr,
                            transport:
                              config.type === "sse" ? "sse" : "streamable-http",
                            url,
                          },
                          url: new URL(url),
                          fetch,
                        });
                      })();
                  if (!provider)
                    throw new Error(
                      "standalone_mcp_oauth_provider_unavailable",
                    );
                  return new StandaloneMcpHubOAuthProvider(
                    provider,
                    url,
                    fetch,
                    () => Boolean(getAuthorizationSignal()?.aborted === false),
                  );
                }
              : undefined,
          notify: async () => undefined,
          baseEnvironment: () =>
            buildStandaloneMcpEnvironment(
              this.environment,
              undefined,
              this.homeDirectory,
              this.temporaryDirectory,
            ),
          buildPluginEnvironment: () => {
            throw new Error("No plugin MCP in Desktop");
          },
          fetch: globalThis.fetch,
          createNativeFetch: (config, baseFetch) => async (input, init) => {
            if (this.disposed || configByName.get(config.name) !== config) {
              throw new Error("standalone_mcp_oauth_config_changed");
            }
            return baseFetch(input, init);
          },
          createPluginFetch: () => {
            throw new Error("No plugin MCP in Desktop");
          },
          createPluginSseTransport: () => {
            throw new Error("No plugin MCP in Desktop");
          },
          createSchemaValidator: async () => {
            const { AjvJsonSchemaValidator } =
              await import("@modelcontextprotocol/client/validators/ajv");
            return new AjvJsonSchemaValidator();
          },
        };
        const hub = this.createHub(host, this.clientVersion, {
          isConfigCurrent: async (config) => {
            if (this.disposed || configByName.get(config.name) !== config)
              return false;
            const latest = (await this.loadConfigs()).find(
              (candidate) =>
                candidate.name === config.name && !candidate.disabled,
            );
            return Boolean(
              latest &&
              JSON.stringify(latest) ===
                JSON.stringify(sourceConfigByName.get(config.name)),
            );
          },
          onBeforeToolCall: ({ config, bareToolName, approvedByCaller }) =>
            authorizeMcpToolCall({
              config,
              bareToolName,
              approved: approvedByCaller,
            }),
        });
        hub.onElicitation = (elicitation, resolve, cancel, decline) => {
          const claim = operations.claim(elicitation.serverName);
          const turn = claim?.owner;
          if (
            !claim ||
            !turn ||
            claim.signal.aborted ||
            turn.signal?.aborted ||
            this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn !== turn ||
            !turn.onElicitation
          ) {
            cancel();
            return;
          }
          const signal = turn.signal
            ? AbortSignal.any([claim.signal, turn.signal])
            : claim.signal;
          let settled = false;
          const finish = (values?: Record<string, unknown>) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            if (values) resolve(values);
            else cancel();
          };
          const onAbort = () => finish();
          signal.addEventListener("abort", onAbort, { once: true });
          void Promise.resolve()
            .then(() =>
              turn.onElicitation!({
                principal: STANDALONE_MCP_PRINCIPAL,
                sessionId: turn.sessionId,
                turnId: turn.turnId,
                signal,
                ...elicitation,
              }),
            )
            .then(
              (response) => {
                if (
                  signal.aborted ||
                  this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn !== turn
                )
                  finish();
                else if (response.action === "accept") finish(response.content);
                else if (response.action === "decline" && !settled) {
                  settled = true;
                  signal.removeEventListener("abort", onAbort);
                  decline();
                } else finish();
              },
              () => finish(),
            );
        };
        entry = {
          hub,
          fingerprint,
          configs: profileConfigs,
          configByName,
          sourceConfigByName,
          ...(request ? { activeTurn: request } : {}),
          operations,
        };
        this.hubs.set(DESKTOP_MCP_PROFILE, entry);
        try {
          await hub.connect(profileConfigs, {
            trigger: "startup",
            requireUnexpiredMcpRemoteTokens: true,
            reconcileChangedServers: true,
          });
          if (!isCurrent() || this.hubs.get(DESKTOP_MCP_PROFILE)?.hub !== hub)
            throw new Error("standalone_mcp_session_disposed");
        } catch (error) {
          this.hubs.delete(DESKTOP_MCP_PROFILE);
          await hub.disconnectAll();
          throw error;
        }
      } else if (entry.fingerprint !== fingerprint) {
        const currentConfigs = entry.configByName;
        const nextConfigs = resolved.map((config) => {
          const current = currentConfigs.get(config.name);
          return current && JSON.stringify(current) === JSON.stringify(config)
            ? current
            : config;
        });
        entry.configs.splice(0, entry.configs.length, ...nextConfigs);
        entry.configByName.clear();
        for (const config of entry.configs)
          entry.configByName.set(config.name, config);
        entry.fingerprint = fingerprint;
        await entry.hub.connect(entry.configs, {
          trigger: "config-watcher",
          requireUnexpiredMcpRemoteTokens: true,
          reconcileChangedServers: true,
        });
      }
    })();
    this.preparations.set(DESKTOP_MCP_PROFILE, preparation);
    void preparation
      .finally(() => {
        if (this.preparations.get(DESKTOP_MCP_PROFILE) === preparation) {
          this.preparations.delete(DESKTOP_MCP_PROFILE);
        }
      })
      .catch(() => undefined);
    await waitForAbortable(preparation, request?.signal);
    if (!request) return undefined;
    const hubEntry = this.hubs.get(DESKTOP_MCP_PROFILE);
    const hub = hubEntry?.hub;
    if (!hub || !hubEntry || this.disposed || request.signal?.aborted)
      throw new Error("standalone_mcp_session_disposed");
    const configByName = new Map(
      resolved.map((config) => [config.name, config]),
    );
    const definitions = hub.getToolDefs();
    const pendingServerNames = hub.getPendingServerNames();
    const byName = new Map(
      definitions.map((definition) => [definition.name, definition]),
    );
    const parallelSafeServerNames = resolved
      .filter(
        (config) =>
          config.supportsParallelToolCalls && config.toolPolicy === "allow",
      )
      .map((config) => config.name);
    const approval = (name: string) =>
      getConfiguredToolApproval(configByName, name);
    const withOperation = (
      serverName: string,
      signal: AbortSignal,
      action: () => Promise<ToolResult>,
    ) => hubEntry.operations.run(serverName, request, signal, action);
    const activate = async (serverName: string, signal: AbortSignal) =>
      hub.getPendingServerNames().includes(serverName)
        ? hubEntry.operations.run(serverName, request, signal, async () => {
            const operationSignal = request.signal ?? signal;
            this.oauthOperationSignals.set(serverName, operationSignal);
            try {
              return await hub.activatePendingServer(
                serverName,
                operationSignal,
              );
            } finally {
              if (
                this.oauthOperationSignals.get(serverName) === operationSignal
              )
                this.oauthOperationSignals.delete(serverName);
            }
          })
        : true;
    const unavailableServers = hub
      .getServerInfos()
      .filter(
        (info) => info.status !== "connected" && info.status !== "disabled",
      )
      .map(({ name, status, error }) => ({
        name,
        status,
        ...(error ? { error } : {}),
      }));
    const activationFailure = (serverName: string) => {
      const server = hub
        .getServerInfos()
        .find((info) => info.name === serverName);
      return toolError(
        `MCP server '${serverName}' is not connected (${server?.status ?? "unknown"}${server?.error ? `: ${server.error}` : ""})`,
      );
    };
    return Object.freeze({
      sessionId: request.sessionId,
      turnId: request.turnId,
      tools: Object.freeze([
        ...definitions.map((definition) => structuredClone(definition)),
        ...MCP_META_TOOL_DEFINITIONS.map((definition) =>
          definition.name === "find_mcp_tools" &&
          (pendingServerNames.length || unavailableServers.length)
            ? {
                ...structuredClone(definition),
                description: `${definition.description} Servers awaiting first-use sign-in: ${pendingServerNames.join(", ") || "none"}. Configured servers not connected: ${unavailableServers.map((server) => `${server.name} (${server.status})`).join(", ") || "none"}. Specify a server only when the task needs it. Report connection diagnostics instead of treating failed servers as missing.`,
              }
            : structuredClone(definition),
        ),
      ]),
      parallelSafeToolNames: Object.freeze(
        definitions
          .filter((definition) => {
            const names = splitMcpToolName(definition.name);
            return (
              names &&
              approval(definition.name) === "allow" &&
              (hub.isToolReadOnly(names.serverName, names.bareToolName) ||
                configByName.get(names.serverName)
                  ?.supportsParallelToolCalls === true)
            );
          })
          .map((definition) => definition.name),
      ),
      parallelSafeServerNames: Object.freeze(parallelSafeServerNames),
      getApprovalRequirement: (
        toolName: string,
        input: Record<string, unknown>,
      ) => {
        if (
          this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn !== request ||
          request.signal?.aborted
        )
          return undefined;
        const call = resolveMcpToolCall(toolName, input);
        if (
          !call ||
          (!byName.has(call.toolName) &&
            !hub
              .getToolDefs()
              .some((definition) => definition.name === call.toolName) &&
            !hub
              .getPendingServerNames()
              .includes(splitMcpToolName(call.toolName)?.serverName ?? "")) ||
          approval(call.toolName) !== "ask"
        )
          return undefined;
        const names = splitMcpToolName(call.toolName);
        return names ? { ...names, input: call.input } : undefined;
      },
      execute: async (
        toolName: string,
        input: Record<string, unknown>,
        signal: AbortSignal,
        invocation: { readonly sessionId: string; readonly turnId: string },
        approved = false,
      ) => {
        if (
          invocation.sessionId !== request.sessionId ||
          invocation.turnId !== request.turnId ||
          this.hubs.get(DESKTOP_MCP_PROFILE)?.hub !== hub ||
          this.hubs.get(DESKTOP_MCP_PROFILE)?.activeTurn !== request ||
          request.signal?.aborted
        ) {
          return toolError(
            "MCP tool invocation does not match the prepared turn",
          );
        }
        if (toolName === "find_mcp_tools") {
          const server = requiredInputText(input.server);
          if (
            server &&
            configByName.has(server) &&
            !(await activate(server, signal))
          )
            return activationFailure(server);
          const servers = hub
            .getServerInfos()
            .filter((info) => !server || info.name === server)
            .map(({ name, status, error }) => ({
              name,
              status,
              ...(error ? { error } : {}),
            }));
          if (server && servers.some((info) => info.status !== "connected"))
            return activationFailure(server);
          const found = findMcpToolDefinitions(hub.getToolDefs(), input);
          const pending = hub.getPendingServerNames();
          return jsonToolResult({
            ...(found.data as Record<string, unknown>),
            servers,
            signInNeeded: pending,
            hint: "Search with a specific server name to connect a server awaiting sign-in. Configured servers in an error state are not missing; report their connection diagnostic and do not repeatedly retry paused authentication.",
          });
        }
        if (toolName === "list_mcp_resources")
          return jsonToolResult(
            filterByMcpServer(hub.getAllResources(), input),
          );
        if (toolName === "list_mcp_prompts")
          return jsonToolResult(filterByMcpServer(hub.getAllPrompts(), input));
        if (toolName === "read_mcp_resource") {
          const server = requiredInputText(input.server);
          const uri = requiredInputText(input.uri);
          if (!server || !uri || !configByName.has(server))
            return toolError("MCP resource request is invalid");
          if (!(await activate(server, signal)))
            return activationFailure(server);
          return withOperation(server, signal, () =>
            hub.readResource(server, uri),
          );
        }
        if (toolName === "get_mcp_prompt") {
          const server = requiredInputText(input.server);
          const name = requiredInputText(input.name);
          const args = stringRecord(input.arguments);
          if (!server || !name || args === null || !configByName.has(server))
            return toolError("MCP prompt request is invalid");
          if (!(await activate(server, signal)))
            return activationFailure(server);
          return withOperation(server, signal, () =>
            hub.getPrompt(server, name, args),
          );
        }
        const call = resolveMcpToolCall(toolName, input);
        if (!call) return toolError("MCP tool is not available");
        const names = splitMcpToolName(call.toolName);
        if (!names || !configByName.has(names.serverName))
          return toolError("MCP tool is not available");
        if (approval(call.toolName) === "ask" && !approved) {
          return toolError("MCP tool requires user approval");
        }
        if (!(await activate(names.serverName, signal)))
          return activationFailure(names.serverName);
        if (
          !hub
            .getToolDefs()
            .some((definition) => definition.name === call.toolName)
        )
          return toolError("MCP tool is not available");
        return withOperation(names.serverName, signal, () =>
          hub.callTool(call.toolName, call.input, {
            signal,
            authorizedByCaller: approved,
            requestContext: {
              principal: STANDALONE_MCP_PRINCIPAL,
              sessionId: request.sessionId,
              turnId: request.turnId,
            },
          }),
        );
      },
    });
  }

  async connectServer(
    serverName: string,
    signal: AbortSignal,
    reconnect = false,
  ): Promise<void> {
    if (this.disposed) throw new Error("standalone_mcp_runtime_disposed");
    if (signal.aborted) throw signal.reason ?? new Error("aborted");
    await this.start();
    const entry = this.hubs.get(DESKTOP_MCP_PROFILE);
    if (!entry) throw new Error("standalone_mcp_profile_not_started");
    const configured = (await this.loadConfigs()).find(
      (candidate) => candidate.name === serverName && !candidate.disabled,
    );
    const serverConfig = entry.hub.getServerConfig(serverName);
    if (!configured || !serverConfig || !safeConfiguredServer(configured))
      throw new Error("standalone_mcp_server_unavailable");
    this.oauthOperationSignals.set(serverName, signal);
    try {
      if (entry.hub.getPendingServerNames().includes(serverName)) {
        const activated = await entry.hub.activatePendingServer(
          serverName,
          signal,
        );
        if (!activated) {
          if (signal.aborted) throw signal.reason ?? new Error("aborted");
          this.throwConnectStatusError(entry.hub, serverName);
        }
      } else if (reconnect) {
        await entry.hub.reconnectServer(serverName, signal);
      } else {
        await entry.hub.connectConfiguredServer(serverConfig, signal);
      }
      if (signal.aborted) throw signal.reason ?? new Error("aborted");
      this.assertServerConnected(entry.hub, serverName);
    } finally {
      if (this.oauthOperationSignals.get(serverName) === signal)
        this.oauthOperationSignals.delete(serverName);
    }
  }

  private assertServerConnected(hub: McpClientHub, serverName: string): void {
    const info = hub
      .getServerInfos()
      .find((server) => server.name === serverName);
    if (info?.status !== "connected") {
      throw new Error(
        `standalone_mcp_connect_failed:${serverName}:${info?.status ?? "missing"}:${info?.error ?? "unknown"}`,
      );
    }
  }

  private throwConnectStatusError(
    hub: McpClientHub,
    serverName: string,
  ): never {
    this.assertServerConnected(hub, serverName);
    throw new Error(`standalone_mcp_connect_failed:${serverName}:pending`);
  }

  async reauthenticateServer(
    serverName: string,
    confirm: (origin: string) => Promise<boolean>,
    signal?: AbortSignal,
  ): Promise<void> {
    if (
      this.disposed ||
      (!this.resolveOAuthProvider && !this.resolveConnectionOAuthProvider)
    )
      throw new Error("standalone_mcp_oauth_unavailable");
    if (this.reauthenticating)
      throw new Error("standalone_mcp_oauth_reauthentication_in_progress");
    this.reauthenticating = true;
    try {
      const config = (await this.loadConfigs()).find(
        (candidate) => candidate.name === serverName && !candidate.disabled,
      );
      if (
        !config?.url ||
        !["http", "sse", "streamable-http"].includes(config.type ?? "")
      )
        throw new Error("standalone_mcp_oauth_server_unavailable");
      const url = new URL(config.url);
      const origin = safeOrigin(config.url);
      if (!origin || url.protocol !== "https:")
        throw new Error("standalone_mcp_oauth_destination_not_authorized");
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      if (!(await confirm(origin)))
        throw new Error("standalone_mcp_oauth_reauthentication_denied");
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      const latest = (await this.loadConfigs()).find(
        (candidate) => candidate.name === serverName,
      );
      if (JSON.stringify(latest) !== JSON.stringify(config))
        throw new Error("standalone_mcp_oauth_config_changed");
      const assertConfigurationCurrent = async () => {
        const current = (await this.loadConfigs()).find(
          (candidate) => candidate.name === serverName && !candidate.disabled,
        );
        if (
          this.disposed ||
          JSON.stringify(current) !== JSON.stringify(config)
        ) {
          throw new Error("standalone_mcp_oauth_config_changed");
        }
      };
      const fetch: typeof globalThis.fetch = async (input, init) => {
        await assertConfigurationCurrent();
        return globalThis.fetch(input, init);
      };
      const server = {
        id: serverName,
        oauthForceDcr: config.oauthForceDcr,
        transport:
          config.type === "sse"
            ? ("sse" as const)
            : ("streamable-http" as const),
        url: config.url,
      };
      const provider = this.resolveConnectionOAuthProvider
        ? await this.resolveConnectionOAuthProvider({
            principal: STANDALONE_MCP_PRINCIPAL,
            server,
            url,
            fetch,
            assertConfigurationCurrent,
            getAuthorizationSignal: () => signal,
          })
        : await this.resolveOAuthProvider!({
            principal: STANDALONE_MCP_PRINCIPAL,
            sessionId: "desktop-reauthenticate",
            turnId: "desktop-reauthenticate",
            signal,
            server,
            url,
            fetch,
          });
      if (!provider)
        throw new Error("standalone_mcp_oauth_provider_unavailable");
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      await auth(
        { ...provider, tokens: async () => undefined },
        { serverUrl: url, fetchFn: fetch },
      );
      if (signal?.aborted) throw signal.reason ?? new Error("aborted");
      if (signal) this.oauthOperationSignals.set(serverName, signal);
      try {
        await Promise.all(
          [...this.hubs.values()].map(({ hub }) =>
            hub.reconnectServer(serverName, signal),
          ),
        );
      } finally {
        if (signal && this.oauthOperationSignals.get(serverName) === signal)
          this.oauthOperationSignals.delete(serverName);
      }
    } finally {
      this.reauthenticating = false;
    }
  }

  releaseTurn(sessionId: string, turnId?: string): void {
    const entry = this.hubs.get(DESKTOP_MCP_PROFILE);
    const active = entry?.activeTurn;
    if (!entry || !active || active.sessionId !== sessionId) return;
    if (turnId !== undefined && active.turnId !== turnId) return;
    entry.activeTurn = undefined;
    entry.operations.cancelOwner(active);
  }

  async retireSession(sessionId: string): Promise<void> {
    this.releaseTurn(sessionId);
    const pending = this.preparations.get(sessionId);
    if (pending) await Promise.allSettled([pending]);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled(this.preparations.values());
    await Promise.all(
      [...this.hubs.values()].map(({ hub, operations, activeTurn }) => {
        if (activeTurn) operations.cancelOwner(activeTurn);
        return hub.disconnectAll();
      }),
    );
    this.hubs.clear();
  }

  private async resolveStdioServers(
    configs: readonly McpServerConfig[],
  ): Promise<NodeHostMcpStdioServer[]> {
    const servers: NodeHostMcpStdioServer[] = [];
    for (const config of configs) {
      if ((config.type ?? "stdio") !== "stdio" || !config.command) continue;
      const command = await this.resolveExecutable(config.command);
      if (!command) continue;
      servers.push({
        id: config.name,
        command,
        args: Array.isArray(config.args) ? [...config.args] : [],
        cwd: this.homeDirectory,
        env: buildStandaloneMcpEnvironment(
          this.environment,
          config.env,
          this.homeDirectory,
          this.temporaryDirectory,
        ),
        timeoutMs: normalizeTimeout(config.timeout),
      });
    }
    return servers;
  }
}

function combineResourcePromptProviders(
  providers: readonly {
    readonly provider: NodeHostMcpResourcePromptProvider;
    readonly serverNames: readonly string[];
  }[],
): NodeHostMcpResourcePromptProvider {
  const byServer = (serverName: string) =>
    providers.find((entry) => entry.serverNames.includes(serverName))?.provider;
  return {
    listResources: () =>
      providers.flatMap((entry) => entry.provider.listResources()),
    listPrompts: () =>
      providers.flatMap((entry) => entry.provider.listPrompts()),
    readResource: (request) =>
      byServer(request.serverName)?.readResource(request) ??
      Promise.resolve(toolError("MCP resource server is not available")),
    getPrompt: (request) =>
      byServer(request.serverName)?.getPrompt(request) ??
      Promise.resolve(toolError("MCP prompt server is not available")),
  };
}

function resolveRemoteServers(
  configs: readonly McpServerConfig[],
): NodeHostMcpRemoteServer[] {
  return configs.flatMap((config) => {
    const type = config.type === "http" ? "streamable-http" : config.type;
    if (
      (type !== "sse" && type !== "streamable-http") ||
      !config.url ||
      !safeOrigin(config.url)
    ) {
      return [];
    }
    return [
      {
        id: config.name,
        transport: type,
        url: config.url,
        ...(config.headers ? { headers: { ...config.headers } } : {}),
        timeoutMs: normalizeTimeout(config.timeout),
      },
    ];
  });
}

function buildStandaloneMcpEnvironment(
  environment: NodeJS.ProcessEnv,
  configured: Readonly<Record<string, string>> | undefined,
  homeDirectory: string,
  temporaryDirectory: string,
): Record<string, string> {
  return {
    HOME: homeDirectory,
    TMPDIR: temporaryDirectory,
    PATH: environment.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
    ...(environment.USER ? { USER: environment.USER } : {}),
    ...configured,
  };
}

async function resolveConfiguredExecutable(
  command: string,
  environment: NodeJS.ProcessEnv,
): Promise<string | undefined> {
  const trimmed = command.trim();
  if (!trimmed || trimmed.includes("\0")) return undefined;
  const candidates = path.isAbsolute(trimmed)
    ? [trimmed]
    : (environment.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin")
        .split(path.delimiter)
        .filter(Boolean)
        .map((directory) => path.join(directory, trimmed));
  for (const candidate of candidates) {
    try {
      await fs.access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Keep searching the explicitly inherited PATH.
    }
  }
  return undefined;
}

function isConfiguredTool(
  configByName: ReadonlyMap<string, McpServerConfig>,
  toolName: string,
): boolean {
  const parsed = splitMcpToolName(toolName);
  return Boolean(parsed && configByName.has(parsed.serverName));
}

function getConfiguredToolApproval(
  configByName: ReadonlyMap<string, McpServerConfig>,
  toolName: string,
): "allow" | "ask" {
  const parsed = splitMcpToolName(toolName);
  if (!parsed?.bareToolName) return "ask";
  const config = configByName.get(parsed.serverName);
  return config?.toolPolicy === "allow" ||
    config?.allowedTools?.some(
      (allowedTool) =>
        allowedTool.trim().length > 0 && allowedTool === parsed.bareToolName,
    )
    ? "allow"
    : "ask";
}

function deduplicateTools(tools: readonly HostTool[]): HostTool[] {
  const byName = new Map<string, HostTool>();
  for (const tool of tools) {
    if (!byName.has(tool.definition.name))
      byName.set(tool.definition.name, tool);
  }
  return [...byName.values()];
}

function hostToolResultToToolResult(result: HostToolResult): ToolResult {
  const content: ToolResult["content"] = [];
  if (typeof result.modelContent === "string") {
    content.push({ type: "text", text: result.modelContent });
  } else {
    for (const block of result.modelContent) {
      if (block.type === "text") {
        content.push({ type: "text", text: block.text });
      } else if (block.type === "image") {
        content.push({
          type: "image",
          data: block.source.data,
          mimeType: block.source.media_type,
        });
      }
    }
  }
  const normalizedContent =
    content.length > 0 ? content : [{ type: "text" as const, text: "" }];
  return {
    content: normalizedContent,
    ...(result.displayContent !== undefined
      ? { data: result.displayContent }
      : {}),
    ...(result.isError
      ? {
          isError: true,
          error: {
            kind: "mcp_tool_error",
            message:
              normalizedContent.find(
                (
                  item,
                ): item is Extract<
                  ToolResult["content"][number],
                  { type: "text" }
                > => item.type === "text",
              )?.text || "MCP tool failed",
          },
        }
      : {}),
  };
}

function findMcpToolDefinitions(
  definitions: readonly CoreModelToolDefinition[],
  input: Record<string, unknown>,
): ToolResult {
  const query =
    typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
  const server =
    typeof input.server === "string" ? input.server.trim().toLowerCase() : "";
  const includeSchemas = input.includeSchemas === true;
  const limit = boundedInteger(input.limit, 50, 1, 200);
  const schemaLimit = includeSchemas
    ? boundedInteger(input.schemaLimit, 1, 1, 20)
    : 0;
  const matched = definitions.filter(
    (definition) =>
      (!server ||
        serverNameForTool(definition.name).toLowerCase() === server) &&
      (!query ||
        definition.name.toLowerCase().includes(query) ||
        definition.description.toLowerCase().includes(query)),
  );
  return jsonToolResult({
    tools: matched.slice(0, limit).map((definition, index) => ({
      name: definition.name,
      description: definition.description,
      ...(index < schemaLimit ? { input_schema: definition.input_schema } : {}),
    })),
    total: matched.length,
  });
}

function findMcpTools(
  tools: readonly HostTool[],
  input: Record<string, unknown>,
): ToolResult {
  const query =
    typeof input.query === "string" ? input.query.trim().toLowerCase() : "";
  const server =
    typeof input.server === "string" ? input.server.trim().toLowerCase() : "";
  const includeSchemas = input.includeSchemas === true;
  const limit = boundedInteger(input.limit, 50, 1, 200);
  const schemaLimit = includeSchemas
    ? boundedInteger(input.schemaLimit, 1, 1, 20)
    : 0;
  const matched = tools.filter((tool) => {
    const definition = tool.definition;
    const candidateServer = serverNameForTool(definition.name).toLowerCase();
    return (
      (!server || candidateServer === server) &&
      (!query ||
        definition.name.toLowerCase().includes(query) ||
        definition.description.toLowerCase().includes(query))
    );
  });
  return jsonToolResult({
    tools: matched.slice(0, limit).map((tool, index) => ({
      name: tool.definition.name,
      description: tool.definition.description,
      ...(index < schemaLimit
        ? { input_schema: tool.definition.input_schema }
        : {}),
    })),
    total: matched.length,
  });
}

function resolveMcpToolCall(
  toolName: string,
  input: Record<string, unknown>,
): { toolName: string; input: Record<string, unknown> } | undefined {
  return toolName === "call_mcp_tool"
    ? parseCallMcpTool(input)
    : { toolName, input };
}

function splitMcpToolName(
  toolName: string,
): Omit<StandaloneAskAgentMcpApprovalRequirement, "input"> | undefined {
  const separator = toolName.indexOf("__");
  if (separator <= 0) return undefined;
  return {
    serverName: toolName.slice(0, separator),
    bareToolName: toolName.slice(separator + 2),
  };
}

function parseCallMcpTool(input: Record<string, unknown>):
  | {
      toolName: string;
      input: Record<string, unknown>;
    }
  | undefined {
  const server = typeof input.server === "string" ? input.server.trim() : "";
  const tool = typeof input.tool === "string" ? input.tool.trim() : "";
  const composedName = `${server}__${tool}`;
  if (
    !isSafeServerName(server) ||
    !/^[A-Za-z0-9_-]+$/.test(tool) ||
    composedName.length > 64
  ) {
    return undefined;
  }
  const nested = input.input;
  if (!nested || typeof nested !== "object" || Array.isArray(nested))
    return undefined;
  return {
    toolName: composedName,
    input: nested as Record<string, unknown>,
  };
}

async function waitForAbortable<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw signal.reason ?? new Error("aborted");

  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error("aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

function jsonToolResult(payload: unknown): ToolResult {
  const serialized = JSON.stringify(payload, null, 2);
  return {
    data: JSON.parse(serialized) as unknown,
    content: [{ type: "text", text: serialized }],
  };
}

function toolError(message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }) }],
    isError: true,
    error: { kind: "mcp_tool_error", message },
  };
}

function sameStdioServer(
  left: Readonly<NodeHostMcpStdioServer>,
  right: Readonly<NodeHostMcpStdioServer>,
): boolean {
  return (
    left.id === right.id &&
    left.command === right.command &&
    left.cwd === right.cwd &&
    JSON.stringify(left.args) === JSON.stringify(right.args) &&
    JSON.stringify(left.env) === JSON.stringify(right.env)
  );
}

function serverNameForTool(toolName: string): string {
  const separator = toolName.indexOf("__");
  return separator > 0 ? toolName.slice(0, separator) : "";
}

function safeOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    return isSupportedStandaloneMcpOAuthDestination(url)
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, Math.trunc(value)))
    : fallback;
}

function normalizeTimeout(value: number | undefined): number {
  return Number.isSafeInteger(value) && value! > 0
    ? Math.min(value!, DEFAULT_MCP_TIMEOUT_MS)
    : DEFAULT_MCP_TIMEOUT_MS;
}

/** Applies the optional `server` filter of list_mcp_resources/list_mcp_prompts. */
function filterByMcpServer<T extends { readonly serverName: string }>(
  items: readonly T[],
  input: Record<string, unknown>,
): T[] {
  const server = requiredInputText(input.server);
  return server
    ? items.filter((item) => item.serverName === server)
    : [...items];
}

function requiredInputText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function stringRecord(
  value: unknown,
): Record<string, string> | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (!entries.every(([, item]) => typeof item === "string")) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}

function isSafeServerName(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(value) && !value.includes("__");
}

function safeConfiguredServer(config: Readonly<McpServerConfig>): boolean {
  if (!isSafeServerName(config.name)) return false;
  if ((config.type ?? "stdio") === "stdio") return Boolean(config.command);
  return (
    (config.type === "sse" ||
      config.type === "http" ||
      config.type === "streamable-http") &&
    Boolean(config.url && safeOrigin(config.url))
  );
}
