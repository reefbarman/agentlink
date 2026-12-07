import { describe, expect, it, vi } from "vitest";

import { InMemoryMcpCredentialRepository } from "@agentlink/core";
import type { CreateNodeHostMcpOAuthProviderOptions } from "@agentlink/node-host" with {
  "resolution-mode": "import",
};
import { StandaloneMcpOAuthRuntime } from "./StandaloneMcpOAuthRuntime.js";

const principal = { tenantId: "agentlink-desktop", subjectId: "ask-agent" };
const remoteRequest = {
  principal,
  sessionId: "session-a",
  turnId: "turn-a",
  signal: undefined,
  server: {
    id: "records",
    transport: "streamable-http" as const,
    url: "https://mcp.example.test/mcp",
  },
  url: new URL("https://mcp.example.test/mcp"),
  fetch: vi.fn<typeof globalThis.fetch>(),
};

function createRuntime(useDefaultPolicy = false) {
  const credentials = new InMemoryMcpCredentialRepository();
  const openExternal = vi.fn(async () => true);
  const confirmAuthorization = vi.fn(async () => true);
  let providerOptions: CreateNodeHostMcpOAuthProviderOptions | undefined;
  const runtime = new StandaloneMcpOAuthRuntime({
    port: 47_138,
    openExternal,
    confirmAuthorization,
    isSafeDestination: useDefaultPolicy ? undefined : async () => true,
    createCredentialRepository: async () => credentials,
    createOAuthProvider: (options) => {
      providerOptions = options;
      return {
        redirectUrl: options.redirectUrl,
        clientMetadata: {
          client_name: "AgentLink",
          redirect_uris: [options.redirectUrl],
        },
        clientInformation: () => undefined,
        tokens: () => undefined,
        saveTokens: () => undefined,
        redirectToAuthorization: () => undefined,
        saveCodeVerifier: () => undefined,
        codeVerifier: () => "verifier",
      };
    },
  });
  return {
    runtime,
    openExternal,
    confirmAuthorization,
    getProviderOptions: () => providerOptions,
  };
}

function authorizationRequest(
  options: CreateNodeHostMcpOAuthProviderOptions,
  timeoutMs = 60_000,
) {
  return {
    principal,
    serverId: "records:identity",
    serverUrl: remoteRequest.url.href,
    authorizationUrl:
      "https://accounts.example.test/authorize?state=opaque-state",
    redirectUrl: options.redirectUrl,
    transactionId: "transaction-1",
    state: "opaque-state",
    timeoutMs,
  };
}

describe("StandaloneMcpOAuthRuntime", () => {
  it("opens an explicitly approved HTTPS URL and resolves only a state-bound callback", async () => {
    const { runtime, openExternal, confirmAuthorization, getProviderOptions } =
      createRuntime();
    const provider = await runtime.resolveOAuthProvider(remoteRequest);
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");
    expect(provider.redirectUrl).toBe(
      "http://127.0.0.1:47138/mcp/oauth/callback",
    );
    expect(options.clientMetadataUrl).toBe(
      "https://reefbarman.github.io/agentlink/oauth-client.json",
    );

    const authorization = options.authorize(authorizationRequest(options));
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
    expect(confirmAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: "records" }),
    );

    const callback = new URL(String(provider.redirectUrl));
    callback.searchParams.set("state", "wrong-state");
    callback.searchParams.set("code", "code-1");
    expect(runtime.handleCallback(callback.pathname, callback)).toEqual({
      ok: false,
    });

    callback.searchParams.set("state", "opaque-state");
    expect(runtime.handleCallback(callback.pathname, callback)).toEqual({
      ok: true,
      serverName: "records",
    });
    await expect(authorization).resolves.toEqual({
      callbackUrl: callback.href,
    });
  });

  it("routes concurrent servers' callbacks on the shared path by OAuth state", async () => {
    const { runtime, openExternal, getProviderOptions } = createRuntime();
    const startSignIn = async (id: string, state: string) => {
      await runtime.resolveOAuthProvider({
        ...remoteRequest,
        server: { ...remoteRequest.server, id },
      });
      const options = getProviderOptions()!;
      const result = options.authorize({
        ...authorizationRequest(options),
        authorizationUrl: `https://accounts.example.test/authorize?state=${state}`,
        state,
      });
      return { options, result };
    };
    const records = await startSignIn("records", "records-state");
    const tickets = await startSignIn("tickets", "tickets-state");
    expect(records.options.redirectUrl).toBe(tickets.options.redirectUrl);
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));

    const callback = new URL(records.options.redirectUrl);
    callback.searchParams.set("state", "unknown-state");
    expect(runtime.handleCallback(callback.pathname, callback).ok).toBe(false);

    callback.searchParams.set("state", "tickets-state");
    expect(runtime.handleCallback(callback.pathname, callback)).toEqual({
      ok: true,
      serverName: "tickets",
    });
    await expect(tickets.result).resolves.toEqual({
      callbackUrl: callback.href,
    });

    const legacy = new URL(
      "http://127.0.0.1:47138/mcp/oauth/callback/0123456789abcdef0123456789abcdef?state=records-state",
    );
    expect(runtime.handleCallback(legacy.pathname, legacy).ok).toBe(false);

    callback.searchParams.set("state", "records-state");
    expect(runtime.handleCallback(callback.pathname, callback)).toEqual({
      ok: true,
      serverName: "records",
    });
    await expect(records.result).resolves.toEqual({
      callbackUrl: callback.href,
    });
  });

  it("allows configured private metadata, token requests, and approved browser authorization", async () => {
    const { runtime, openExternal, confirmAuthorization, getProviderOptions } =
      createRuntime(true);
    const origin = "https://100.64.0.2";
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response("ok"),
    );
    const provider = await runtime.resolveConnectionOAuthProvider({
      principal,
      server: { ...remoteRequest.server, url: `${origin}/admin-mcp` },
      url: new URL(`${origin}/admin-mcp`),
      fetch,
      assertConfigurationCurrent: undefined,
      getAuthorizationSignal: () => undefined,
    });
    const options = getProviderOptions();
    if (!options?.fetch) throw new Error("Missing OAuth provider fetch");
    await options.fetch(
      `${origin}/.well-known/oauth-authorization-server/admin-mcp`,
    );
    await options.fetch(`${origin}/token`, { method: "POST" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(
      `${origin}/token`,
      expect.objectContaining({ method: "POST" }),
    );
    const authorization = options.authorize({
      ...authorizationRequest(options),
      authorizationUrl: `${origin}/authorize?state=opaque-state`,
    });
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
    expect(confirmAuthorization).toHaveBeenCalledOnce();
    const callback = new URL(String(provider.redirectUrl));
    callback.searchParams.set("state", "opaque-state");
    callback.searchParams.set("code", "private-code");
    expect(runtime.handleCallback(callback.pathname, callback).ok).toBe(true);
    await expect(authorization).resolves.toEqual({
      callbackUrl: callback.href,
    });
    runtime.dispose();
  });

  it.each([
    "http://localhost:3000/authorize",
    "https://accounts.tailnet.test/authorize",
  ])(
    "allows an approved private identity-provider URL like VS Code: %s",
    async (authorizationUrl) => {
      const {
        runtime,
        openExternal,
        confirmAuthorization,
        getProviderOptions,
      } = createRuntime(true);
      const provider = await runtime.resolveOAuthProvider({
        ...remoteRequest,
        server: { ...remoteRequest.server, url: "http://localhost:3001/mcp" },
        url: new URL("http://localhost:3001/mcp"),
      });
      const options = getProviderOptions();
      if (!options) throw new Error("Missing OAuth provider options");
      const authorization = options.authorize({
        ...authorizationRequest(options),
        authorizationUrl,
      });
      await vi.waitFor(() =>
        expect(openExternal).toHaveBeenCalledWith(authorizationUrl),
      );
      expect(confirmAuthorization).toHaveBeenCalledOnce();
      const callback = new URL(String(provider.redirectUrl));
      callback.searchParams.set("state", "opaque-state");
      callback.searchParams.set("code", "private-code");
      expect(runtime.handleCallback(callback.pathname, callback).ok).toBe(true);
      await expect(authorization).resolves.toEqual({
        callbackUrl: callback.href,
      });
      runtime.dispose();
    },
  );

  it("rechecks configuration after approval before using the configured origin", async () => {
    const { runtime, openExternal, confirmAuthorization, getProviderOptions } =
      createRuntime(true);
    let current = true;
    const assertConfigurationCurrent = vi.fn(async () => {
      if (!current) throw new Error("config_retired");
    });
    await runtime.resolveConnectionOAuthProvider({
      principal,
      server: { ...remoteRequest.server, url: "https://100.64.0.2/mcp" },
      url: new URL("https://100.64.0.2/mcp"),
      fetch: remoteRequest.fetch,
      assertConfigurationCurrent,
      getAuthorizationSignal: () => undefined,
    });
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");
    confirmAuthorization.mockImplementation(async () => {
      current = false;
      return true;
    });
    await expect(
      options.authorize({
        ...authorizationRequest(options),
        authorizationUrl: "https://100.64.0.2/authorize",
      }),
    ).rejects.toThrow("config_retired");
    expect(assertConfigurationCurrent).toHaveBeenCalledTimes(2);
    expect(openExternal).not.toHaveBeenCalled();
    runtime.dispose();
  });

  it("uses the current operation signal for approval and callback cancellation", async () => {
    const controller = new AbortController();
    const { runtime, openExternal, confirmAuthorization, getProviderOptions } =
      createRuntime();
    const provider = await runtime.resolveConnectionOAuthProvider({
      principal,
      server: remoteRequest.server,
      url: remoteRequest.url,
      fetch: remoteRequest.fetch,
      assertConfigurationCurrent: undefined,
      getAuthorizationSignal: ({ serverName }) =>
        serverName === "records" ? controller.signal : undefined,
    });
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");
    let releaseApproval: ((approved: boolean) => void) | undefined;
    confirmAuthorization.mockImplementation(
      () => new Promise<boolean>((resolve) => (releaseApproval = resolve)),
    );
    const authorization = options.authorize(authorizationRequest(options));
    await vi.waitFor(() => expect(confirmAuthorization).toHaveBeenCalledOnce());
    expect(confirmAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ signal: controller.signal }),
    );
    controller.abort();
    releaseApproval?.(true);
    await expect(authorization).rejects.toThrow();
    expect(openExternal).not.toHaveBeenCalled();
    expect(provider.redirectUrl).toMatch(/mcp\/oauth\/callback/);
    runtime.dispose();
  });

  it("rejects overlapping approval requests without replacing the first callback", async () => {
    let releaseApproval: ((approved: boolean) => void) | undefined;
    const { runtime, openExternal, confirmAuthorization, getProviderOptions } =
      createRuntime();
    confirmAuthorization.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          releaseApproval = resolve;
        }),
    );
    await runtime.resolveOAuthProvider(remoteRequest);
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");

    const first = options.authorize(authorizationRequest(options));
    await vi.waitFor(() => expect(confirmAuthorization).toHaveBeenCalledOnce());
    await expect(
      options.authorize({
        ...authorizationRequest(options),
        transactionId: "transaction-2",
      }),
    ).rejects.toThrow("standalone_mcp_oauth_authorization_in_progress");
    releaseApproval?.(true);
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());

    const callback = new URL(options.redirectUrl);
    callback.searchParams.set("state", "opaque-state");
    callback.searchParams.set("code", "code-1");
    expect(runtime.handleCallback(callback.pathname, callback).ok).toBe(true);
    await expect(first).resolves.toEqual({ callbackUrl: callback.href });
    runtime.dispose();
  });

  it("keeps the interactive attempt signal through token exchange after callback delivery", async () => {
    const controller = new AbortController();
    const { runtime, openExternal, getProviderOptions } = createRuntime();
    const provider = await runtime.resolveConnectionOAuthProvider({
      principal,
      server: remoteRequest.server,
      url: remoteRequest.url,
      fetch: remoteRequest.fetch,
      assertConfigurationCurrent: undefined,
      getAuthorizationSignal: () => controller.signal,
    });
    const options = getProviderOptions();
    if (!options?.fetch) throw new Error("Missing OAuth provider fetch");
    const authorization = options.authorize(authorizationRequest(options));
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());

    const callback = new URL(String(provider.redirectUrl));
    callback.searchParams.set("state", "opaque-state");
    callback.searchParams.set("code", "code-1");
    expect(runtime.handleCallback(callback.pathname, callback).ok).toBe(true);
    await expect(authorization).resolves.toEqual({
      callbackUrl: callback.href,
    });

    controller.abort();
    await expect(
      options.fetch("https://mcp.example.test/token"),
    ).rejects.toThrow();
    expect(remoteRequest.fetch).not.toHaveBeenCalled();
    await expect(
      provider.saveTokens({ access_token: "late", token_type: "Bearer" }),
    ).rejects.toThrow();
    runtime.dispose();
    await expect(
      provider.saveTokens({ access_token: "late", token_type: "Bearer" }),
    ).rejects.toThrow();
  });

  it("does not retain cancelled authorization authority for the next sign-in", async () => {
    let controller = new AbortController();
    const { runtime, openExternal, getProviderOptions } = createRuntime();
    const provider = await runtime.resolveConnectionOAuthProvider({
      principal,
      server: remoteRequest.server,
      url: remoteRequest.url,
      fetch: remoteRequest.fetch,
      assertConfigurationCurrent: undefined,
      getAuthorizationSignal: () => controller.signal,
    });
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");
    const authorization = options.authorize(authorizationRequest(options));
    const cancelled = expect(authorization).rejects.toThrow();
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());
    controller.abort();
    await cancelled;
    controller = new AbortController();
    await expect(
      provider.redirectToAuthorization(
        new URL("https://accounts.example.test/authorize"),
      ),
    ).resolves.toBeUndefined();
    await expect(
      provider.saveTokens({ access_token: "new", token_type: "Bearer" }),
    ).resolves.toBeUndefined();
    runtime.dispose();
  });

  it("does not launch a browser when authorization is denied", async () => {
    const credentials = new InMemoryMcpCredentialRepository();
    const openExternal = vi.fn(async () => true);
    let options: CreateNodeHostMcpOAuthProviderOptions | undefined;
    const runtime = new StandaloneMcpOAuthRuntime({
      port: 47_138,
      openExternal,
      confirmAuthorization: async () => false,
      isSafeDestination: async () => true,
      createCredentialRepository: async () => credentials,
      createOAuthProvider: (value) => {
        options = value;
        return {} as never;
      },
    });
    await runtime.resolveOAuthProvider(remoteRequest);
    if (!options) throw new Error("Missing OAuth provider options");

    await expect(
      options.authorize(authorizationRequest(options)),
    ).rejects.toThrow("standalone_mcp_oauth_authorization_denied");
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("clears a timed-out authorization so the server can retry", async () => {
    const { runtime, openExternal, getProviderOptions } = createRuntime();
    await runtime.resolveOAuthProvider(remoteRequest);
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");

    await expect(
      options.authorize(authorizationRequest(options, 10)),
    ).rejects.toThrow("mcp_oauth_callback_timeout");

    const second = options.authorize({
      ...authorizationRequest(options),
      transactionId: "transaction-2",
    });
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    runtime.dispose();
    await expect(second).rejects.toThrow("standalone_mcp_oauth_disposed");
  });

  it("rejects a pending authorization when the service is disposed", async () => {
    const { runtime, openExternal, getProviderOptions } = createRuntime();
    await runtime.resolveOAuthProvider(remoteRequest);
    const options = getProviderOptions();
    if (!options) throw new Error("Missing OAuth provider options");

    const authorization = options.authorize(authorizationRequest(options));
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledOnce());

    runtime.dispose();
    await expect(authorization).rejects.toThrow(
      "standalone_mcp_oauth_disposed",
    );
  });
});
