import * as fs from "fs";
import type * as http from "http";
import * as path from "path";
import type * as vscode from "vscode";

import {
  AGENTLINK_OAUTH_CLIENT_METADATA_URL,
  NODE_HOST_MCP_OAUTH_CALLBACK_PATH,
} from "@agentlink/node-host";

import {
  McpOAuthProvider,
  cleanupOrphanedMcpOAuthState,
  renderMcpOAuthCallbackPage,
} from "./McpOAuthProvider.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { McpAuthorizationDecision } from "./mcpAuthCoordinator.js";
import { auth } from "@modelcontextprotocol/client";
import { getEventListeners } from "events";

const ui = vi.hoisted(() => ({
  prompt: vi.fn(),
  open: vi.fn(),
  information: vi.fn(),
}));
vi.mock("vscode", () => ({
  window: {
    withProgress: vi.fn(),
    showWarningMessage: ui.prompt,
    showInformationMessage: ui.information,
  },
  ProgressLocation: { Notification: 15 },
  env: { openExternal: ui.open },
  Uri: { parse: (value: string) => value },
}));
vi.mock("@modelcontextprotocol/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@modelcontextprotocol/client")>()),
  auth: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class FakeMemento implements vscode.Memento {
  private store = new Map<string, unknown>();

  get<T>(key: string): T | undefined;
  get<T>(key: string, defaultValue: T): T;
  get<T>(key: string, defaultValue?: T): T | undefined {
    if (this.store.has(key)) return this.store.get(key) as T;
    return defaultValue;
  }

  async update(key: string, value: unknown): Promise<void> {
    if (value === undefined) {
      this.store.delete(key);
    } else {
      this.store.set(key, value);
    }
  }

  keys(): readonly string[] {
    return [...this.store.keys()];
  }
}

describe("McpOAuthProvider cancellation", () => {
  const providers: McpOAuthProvider[] = [];
  function setup() {
    const storage = new FakeMemento();
    const provider = new McpOAuthProvider(
      "notion",
      "https://mcp.notion.example",
      storage,
    );
    provider.authorizationAttempt = {
      serverName: "notion",
      serverUrl: "https://mcp.notion.example",
      serverIdentityHash: "notion-identity",
      trigger: "manual-reauth",
      userInitiated: true,
      authMode: "interactive",
      attemptId: "attempt",
      rootAttemptId: "attempt",
      retryCount: 0,
      tokenGenerationBefore: 0,
    };
    const complete = vi.fn(async () => {});
    const decision = {
      allowed: true as const,
      dialogOpenCount: 1,
      lease: { outcome: "acquired" as const, waitMs: 0, complete },
    };
    provider.onBeforeAuthorizationOpen = vi.fn(async () => decision);
    providers.push(provider);
    return { provider, storage, complete, decision };
  }
  const authorizationUrl = new URL(
    "https://auth.example/authorize?state=test-state",
  );
  const tokens = {
    access_token: "old",
    refresh_token: "refresh",
    token_type: "bearer",
  };

  beforeEach(() => {
    ui.prompt.mockReset();
    ui.open.mockReset().mockResolvedValue(true);
    ui.information.mockReset();
    vi.mocked(auth).mockReset();
  });
  afterEach(() => {
    for (const provider of providers.splice(0)) provider.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(["timeout", "stop"])(
    "settles the refresh prompt on %s and ignores late acceptance",
    async (end) => {
      vi.useFakeTimers();
      const { provider, complete } = setup();
      await provider.saveTokens(tokens);
      const prompt = deferred<string>();
      ui.prompt.mockReturnValue(prompt.promise);
      const result = provider.redirectToAuthorization(authorizationUrl);
      const rejected = expect(result).rejects.toMatchObject(
        end === "stop"
          ? { name: "AbortError" }
          : {
              kind: "authorization_error",
              message: expect.stringContaining(
                "manual reauthentication required",
              ),
            },
      );
      await vi.waitFor(() => expect(ui.prompt).toHaveBeenCalledOnce());
      if (end === "stop") provider.stop();
      else await vi.advanceTimersByTimeAsync(60_000);
      await rejected;
      expect(complete).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
      expect(getEventListeners(provider.signal, "abort")).toHaveLength(0);
      prompt.resolve("Reauthenticate now");
      await Promise.resolve();
      expect(ui.open).not.toHaveBeenCalled();
      expect(auth).not.toHaveBeenCalled();
    },
  );

  it.each(["redirect", "force"])(
    "releases a lease arriving after cancellation during %s acquisition",
    async (flow) => {
      const { provider, decision, complete, storage } = setup();
      const pending = deferred<McpAuthorizationDecision>();
      provider.onBeforeAuthorizationOpen = vi.fn(() => pending.promise);
      const result =
        flow === "force"
          ? provider.forceReauth()
          : provider.redirectToAuthorization(authorizationUrl);
      const rejected = expect(result).rejects.toMatchObject({
        name: "AbortError",
      });
      await vi.waitFor(() =>
        expect(provider.onBeforeAuthorizationOpen).toHaveBeenCalledOnce(),
      );
      provider.stop();
      await rejected;
      pending.resolve(decision);
      await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce());
      expect(storage.keys()).toEqual([]);
      expect(getEventListeners(provider.signal, "abort")).toHaveLength(0);
      expect(ui.open).not.toHaveBeenCalled();
      expect(auth).not.toHaveBeenCalled();
    },
  );

  // localhost can resolve to IPv4 for fetch but IPv6 for listen() on Linux.
  function boundCallback(
    provider: McpOAuthProvider,
    href = provider.redirectUrl,
  ) {
    const server = (provider as unknown as { _server: http.Server })._server;
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("callback_not_listening");
    const callback = new URL(href);
    callback.hostname =
      address.family === "IPv6" ? `[${address.address}]` : address.address;
    return callback;
  }

  it("uses fresh SDK state and only exchanges matching, single-use callbacks", async () => {
    const { provider } = setup();
    await provider.start();
    const { auth: sdkAuth } = await vi.importActual<
      typeof import("@modelcontextprotocol/client")
    >("@modelcontextprotocol/client");
    vi.mocked(auth).mockImplementation(sdkAuth);
    const logs = vi.fn();
    provider.onLog = logs;
    provider.onAuthEvent = logs;
    const issuer = "https://mcp.notion.example";
    const token = vi.fn(() =>
      Response.json({ access_token: "new", token_type: "Bearer" }),
    );
    const loopback = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      switch (url.pathname) {
        case "/.well-known/oauth-protected-resource":
          return Response.json({
            resource: issuer,
            authorization_servers: [issuer],
          });
        case "/.well-known/oauth-authorization-server":
          return Response.json({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            client_id_metadata_document_supported: true,
          });
        case "/authorize": {
          const state = url.searchParams.get("state");
          if (!state)
            return new Response("Missing required OAuth parameters: state", {
              status: 400,
            });
          const redirect = new URL(url.searchParams.get("redirect_uri")!);
          redirect.searchParams.set("code", "test-code");
          redirect.searchParams.set("state", state);
          redirect.searchParams.set("iss", issuer);
          return Response.redirect(redirect);
        }
        case "/token":
          return token();
        default:
          return new Response(null, { status: 404 });
      }
    });
    const states = new Set<string>();
    ui.open.mockImplementation(async (link: string) => {
      const url = new URL(link);
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      const response = await fetch(url);
      expect(response.status).toBe(302);
      const callback = boundCallback(
        provider,
        response.headers.get("location")!,
      );
      const state = callback.searchParams.get("state")!;
      expect(states.has(state)).toBe(false);
      for (const query of [
        "code=stray",
        "error=denied",
        "error=denied&state=wrong",
        "code=stray&state=wrong",
        `code=stray&state=${state}&state=wrong`,
        ...Array.from(states, (old) => `code=old&state=${old}`),
      ]) {
        const bad = await loopback(new URL(`?${query}`, callback));
        expect(bad.status).toBe(400);
        expect(await bad.text()).toContain("OAuth state");
      }
      expect(token).toHaveBeenCalledTimes(states.size);
      states.add(state);
      expect((await loopback(callback)).status).toBe(200);
      expect((await loopback(callback)).status).toBe(400);
      return true;
    });
    await sdkAuth(provider, { serverUrl: issuer });
    await provider.forceReauth();
    expect(states.size).toBe(2);
    expect(token).toHaveBeenCalledTimes(2);
    for (const state of states)
      expect(JSON.stringify(logs.mock.calls)).not.toContain(state);
  });

  it("consumes a matching denial without exchanging or logging state", async () => {
    const { provider } = setup();
    await provider.start();
    const log = vi.fn();
    provider.onLog = log;
    ui.open.mockImplementation(async () => {
      const callback = boundCallback(provider);
      callback.search =
        "state=test-state&error=access_denied&error_description=test-state";
      expect((await fetch(callback)).status).toBe(200);
      expect((await fetch(callback)).status).toBe(400);
      return true;
    });
    await expect(
      provider.redirectToAuthorization(authorizationUrl),
    ).rejects.toThrow("access_denied");
    expect(JSON.stringify(log.mock.calls)).not.toContain("test-state");
    expect(auth).not.toHaveBeenCalled();
  });

  it("discards state and keeps the URL private when browser launch fails", async () => {
    const { provider, complete } = setup();
    await provider.start();
    ui.open.mockRejectedValue(new Error(`Failed to open ${authorizationUrl}`));
    await expect(
      provider.redirectToAuthorization(authorizationUrl),
    ).rejects.toThrow(/^Could not open the OAuth sign-in page$/);
    const callback = boundCallback(provider);
    callback.search = "state=test-state&code=late";
    expect((await fetch(callback)).status).toBe(400);
    expect(complete).toHaveBeenCalledOnce();
    expect(auth).not.toHaveBeenCalled();
  });

  it("settles callback wait on stop and clears the timer and state", async () => {
    const { provider, complete } = setup();
    await provider.start();
    vi.useFakeTimers();
    const result = provider.redirectToAuthorization(authorizationUrl);
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(ui.open).toHaveBeenCalledOnce());
    provider.stop();
    await rejected;
    expect(provider).toHaveProperty("pendingCallback", undefined);
    expect(vi.getTimerCount()).toBe(0);
    expect(complete).toHaveBeenCalledOnce();
    expect(auth).not.toHaveBeenCalled();
  });

  it("allows a ten-minute callback window for slow sign-in", async () => {
    const { provider, complete } = setup();
    await provider.start();
    vi.useFakeTimers();
    const result = provider.redirectToAuthorization(authorizationUrl);
    const rejected = expect(result).rejects.toMatchObject({
      kind: "callback_timeout",
    });
    await vi.waitFor(() => expect(ui.open).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(provider).toHaveProperty("pendingCallback.state", "test-state");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await rejected;
    expect(provider).toHaveProperty("pendingCallback", undefined);
    expect(complete).toHaveBeenCalledOnce();
  });

  it("completes a forceReauth lease once when cancellation interrupts its nested redirect", async () => {
    const { provider, complete } = setup();
    await provider.start();
    vi.mocked(auth).mockImplementation(async () => {
      await provider.redirectToAuthorization(authorizationUrl);
      return "REDIRECT";
    });
    const result = provider.forceReauth();
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(ui.open).toHaveBeenCalledOnce());
    provider.stop();
    await rejected;
    expect(complete).toHaveBeenCalledOnce();
    expect(provider.onBeforeAuthorizationOpen).toHaveBeenCalledOnce();
    expect(provider).toHaveProperty("pendingCallback", undefined);
  });

  it("ignores late browser-launch completion after stop", async () => {
    const { provider, complete } = setup();
    await provider.start();
    const open = deferred<boolean>();
    ui.open.mockReturnValue(open.promise);
    const result = provider.redirectToAuthorization(authorizationUrl);
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(ui.open).toHaveBeenCalledOnce());
    provider.stop();
    await rejected;
    open.resolve(true);
    await Promise.resolve();
    expect(complete).toHaveBeenCalledOnce();
    expect(auth).not.toHaveBeenCalled();
    expect(getEventListeners(provider.signal, "abort")).toHaveLength(0);
  });

  it("cannot start or save credentials after stop, including an interrupted startup", async () => {
    const { provider, storage } = setup();
    const starting = provider.start();
    provider.stop();
    await expect(starting).rejects.toMatchObject({ name: "AbortError" });
    await expect(provider.start()).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(provider.saveTokens(tokens)).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(
      provider.saveClientInformation({ client_id: "late" }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(storage.keys()).toEqual([]);
    expect(provider.redirectUrl).toContain(":0/");
  });

  it("closes a callback server when stop races its listen operation", async () => {
    const { provider } = setup();
    const starting = provider.start();
    const rejected = expect(starting).rejects.toMatchObject({
      name: "AbortError",
    });
    // Reach listen(), but stop before Node emits listening.
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    const server = (provider as unknown as { _server: http.Server })._server;
    expect(server).toBeTruthy();
    provider.stop();
    await rejected;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(server.listening).toBe(false);
    // Node's HTTP server retains its own connection-tracking listener.
    expect(
      server.listeners("listening").map((listener) => listener.name),
    ).not.toContain("onListening");
    expect(server.listenerCount("error")).toBe(0);
    expect(provider.redirectUrl).toContain(":0/");
  });

  it("does not exchange a callback code after cancellation during the pre-exchange snapshot", async () => {
    const { provider, complete } = setup();
    await provider.start();
    const snapshot = deferred<void>();
    const snapshotSpy = vi
      .spyOn(provider, "debugStateSnapshot")
      .mockReturnValue(snapshot.promise);
    const result = provider.redirectToAuthorization(authorizationUrl);
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(ui.open).toHaveBeenCalledOnce());
    const callback = boundCallback(provider);
    callback.searchParams.set("state", "test-state");
    callback.searchParams.set("code", "test-code");
    const response = await fetch(callback);
    await response.text();
    await vi.waitFor(() => expect(snapshotSpy).toHaveBeenCalledOnce());
    provider.stop();
    await rejected;
    snapshot.resolve();
    await Promise.resolve();
    expect(auth).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledOnce();
  });

  it("aborts forceReauth fetch and rejects late token saves while releasing its lease", async () => {
    const { provider, complete, storage } = setup();
    const response = deferred<Response>();
    const fetchMock = vi.fn(() => response.promise);
    vi.stubGlobal("fetch", fetchMock);
    let lateSave: Promise<unknown> | undefined;
    vi.mocked(auth).mockImplementation(async (_provider, options) => {
      await options.fetchFn!("https://auth.example/token");
      lateSave = provider.saveTokens(tokens);
      await lateSave;
      return "AUTHORIZED";
    });
    const result = provider.forceReauth();
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const signal = (
      fetchMock.mock.calls[0] as unknown as [unknown, RequestInit]
    )[1].signal!;
    expect(signal.aborted).toBe(false);
    provider.stop();
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(complete).toHaveBeenCalledOnce();
    response.resolve(new Response());
    await vi.waitFor(() => expect(lateSave).toBeDefined());
    await expect(lateSave).rejects.toMatchObject({ name: "AbortError" });
    expect(storage.keys()).toEqual([]);
  });
});

describe("MCP OAuth callback page", () => {
  it("renders a branded auto-closing success state", () => {
    const html = renderMcpOAuthCallbackPage({ serverName: "linear" });

    expect(html).toContain("AgentLink");
    expect(html).toContain("#4EC9B0");
    expect(html).toContain("You're connected");
    expect(html).toContain("linear is now ready to use in AgentLink.");
    expect(html).toContain("window.setTimeout(() => window.close(), 1800)");
    expect(html).toContain("prefers-color-scheme: light");
  });

  it("renders and escapes a branded error state", () => {
    const html = renderMcpOAuthCallbackPage({
      serverName: '<linear & "friends">',
      oauthError: "access_denied<script>",
      oauthErrorDescription: "No <access> & try again",
    });

    expect(html).toContain("Authorization failed");
    expect(html).not.toContain("access_denied");
    expect(html).not.toContain("No &lt;access&gt; &amp; try again");
    expect(html).toContain(
      "Authorization was declined or could not be completed.",
    );
    expect(html).toContain("&lt;linear &amp; &quot;friends&quot;&gt;");
    expect(html).not.toContain("access_denied<script>");
    expect(html).toContain("window.setTimeout(() => window.close(), 8000)");
  });
});

describe("AgentLink OAuth client metadata document", () => {
  const document = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../github-pages/oauth-client.json"),
      "utf8",
    ),
  ) as Record<string, unknown>;

  /** CIMD servers ignore only the port of loopback redirects. */
  function withoutPort(url: string): string {
    const parsed = new URL(url);
    parsed.port = "";
    return parsed.href;
  }

  it("publishes the client_id every provider sends", () => {
    const provider = new McpOAuthProvider(
      "speakeasy",
      "https://mcp.example.test/mcp",
      new FakeMemento() as unknown as vscode.Memento,
    );
    expect(document.client_id).toBe(AGENTLINK_OAUTH_CLIENT_METADATA_URL);
    expect(provider.clientMetadataUrl).toBe(document.client_id);
    expect(document.client_name).toBe("AgentLink");
    expect(document.token_endpoint_auth_method).toBe("none");
    expect(JSON.stringify(document).length).toBeLessThan(5 * 1024);
  });

  it("lists the VS Code and standalone loopback callbacks", async () => {
    const provider = new McpOAuthProvider(
      "speakeasy",
      "https://mcp.example.test/mcp",
      new FakeMemento() as unknown as vscode.Memento,
    );
    await provider.start();
    try {
      expect(document.redirect_uris).toEqual(
        expect.arrayContaining([
          withoutPort(provider.redirectUrl),
          `http://127.0.0.1${NODE_HOST_MCP_OAUTH_CALLBACK_PATH}`,
        ]),
      );
    } finally {
      provider.stop();
    }
  });
});

describe("McpOAuthProvider callback port reuse", () => {
  it("reuses cached localhost redirect port when available", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_notion_client", {
      client_id: "cid",
      redirect_uris: ["http://localhost:45671/callback"],
    });

    const provider = new McpOAuthProvider(
      "notion",
      "https://mcp.notion.example",
      storage,
    );

    await provider.start();

    try {
      expect(provider.redirectUrl).toBe("http://localhost:45671/callback");
    } finally {
      provider.stop();
    }
  });

  it("falls back to ephemeral port when cached localhost redirect port is unavailable", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_notion_client", {
      client_id: "cid",
      redirect_uris: ["http://localhost:45672/callback"],
    });

    const first = new McpOAuthProvider(
      "notion",
      "https://mcp.notion.example",
      storage,
    );
    await first.start();

    const second = new McpOAuthProvider(
      "notion",
      "https://mcp.notion.example",
      storage,
    );

    try {
      await second.start();
      expect(second.redirectUrl).not.toBe("http://localhost:45672/callback");
      expect(second.redirectUrl).toMatch(/^http:\/\/localhost:\d+\/callback$/);
    } finally {
      second.stop();
      first.stop();
    }
  });
});

describe("McpOAuthProvider credential storage", () => {
  const serverUrl = "https://mcp.notion.example";
  const tokens = {
    access_token: "at",
    refresh_token: "rt",
    token_type: "bearer",
  };

  it("keeps a .mcp.json server apart from a same-named server's credentials", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_records_tokens", tokens);
    const separate = new McpOAuthProvider(
      "records",
      serverUrl,
      storage,
      false,
      "records@project",
    );
    expect(await separate.tokens()).toBeUndefined();
    const other = { ...tokens, access_token: "project-token" };
    await separate.saveTokens(other);

    const plain = new McpOAuthProvider("records", serverUrl, storage);
    expect(await plain.tokens()).toMatchObject({ access_token: "at" });
    await separate.invalidateCredentials("all");
    expect(await plain.tokens()).toMatchObject({ access_token: "at" });
  });

  it("can retry with DCR after the SDK saved a CIMD client", async () => {
    const storage = new FakeMemento();
    const automatic = new McpOAuthProvider("records", serverUrl, storage);
    await automatic.saveClientInformation({
      client_id: automatic.clientMetadataUrl!,
    });
    await automatic.saveTokens(tokens);

    const retry = new McpOAuthProvider("records", serverUrl, storage, true);
    expect(retry.clientMetadataUrl).toBeUndefined();
    expect(await retry.clientInformation()).toBeUndefined();
    expect(await retry.tokens()).toBeUndefined();
    await retry.saveClientInformation({ client_id: "registered" });
    const next = new McpOAuthProvider("records", serverUrl, storage, true);
    expect(await next.clientInformation()).toEqual({ client_id: "registered" });
    expect(await automatic.tokens()).toEqual(tokens);
  });

  it("shares tokens between provider instances for the same server identity", async () => {
    const storage = new FakeMemento();
    const first = new McpOAuthProvider("notion", serverUrl, storage);
    await first.saveTokens(tokens);

    // A fresh provider (e.g. after a hub reload/new generation) must see the
    // same credentials — this was the reauth-loop regression.
    const second = new McpOAuthProvider("notion", serverUrl, storage);
    expect(await second.tokens()).toEqual(tokens);
  });

  it("isolates tokens between different server URLs with the same name", async () => {
    const storage = new FakeMemento();
    const first = new McpOAuthProvider("notion", serverUrl, storage);
    await first.saveTokens(tokens);

    const other = new McpOAuthProvider(
      "notion",
      "https://mcp.other.example",
      storage,
    );
    expect(await other.tokens()).toBeUndefined();
  });

  it("migrates legacy un-namespaced tokens to the server-identity key", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_notion_tokens", tokens);

    const provider = new McpOAuthProvider("notion", serverUrl, storage);
    expect(await provider.tokens()).toEqual(tokens);
    expect(storage.get("mcp_oauth_notion_tokens")).toBeUndefined();

    const migratedKey = storage
      .keys()
      .find(
        (key) => key.startsWith("mcp_oauth_notion_") && key.endsWith("_tokens"),
      );
    expect(migratedKey).toBeDefined();
  });

  it("migrates legacy ask-agent-namespaced tokens", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_ask-agent_notion_tokens", tokens);

    const provider = new McpOAuthProvider("notion", serverUrl, storage);
    expect(await provider.tokens()).toEqual(tokens);
    expect(storage.get("mcp_oauth_ask-agent_notion_tokens")).toBeUndefined();
  });

  it("does not resurrect invalidated credentials from legacy keys", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_notion_tokens", tokens);
    await storage.update("mcp_oauth_ask-agent_notion_tokens", tokens);

    const provider = new McpOAuthProvider("notion", serverUrl, storage);
    await provider.invalidateCredentials("all");

    expect(await provider.tokens()).toBeUndefined();
    expect(storage.keys()).toEqual([]);
  });

  it("cleans up orphaned generation-scoped project credentials", async () => {
    const storage = new FakeMemento();
    await storage.update("mcp_oauth_project-abc123-4_notion_tokens", tokens);
    await storage.update("mcp_oauth_project-mcp-2_notion_client", {
      client_id: "cid",
    });
    await storage.update("mcp_oauth_notion_tokens", tokens);
    await storage.update("unrelated_key", "keep");

    await cleanupOrphanedMcpOAuthState(storage);

    expect([...storage.keys()].sort()).toEqual([
      "mcp_oauth_notion_tokens",
      "unrelated_key",
    ]);
  });
});
