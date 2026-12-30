import * as crypto from "crypto";
import * as http from "http";
import * as net from "net";
import * as vscode from "vscode";

import type {
  McpAuthorizationAttempt,
  McpAuthorizationDecision,
} from "./mcpAuthCoordinator.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthClientProvider,
  OAuthDiscoveryState,
  OAuthTokens,
} from "@modelcontextprotocol/client";

import type { McpAuthEvent } from "@agentlink/node-host";
import {
  AGENTLINK_OAUTH_CLIENT_METADATA_URL,
  McpOAuthError,
} from "@agentlink/node-host";
import { auth } from "@modelcontextprotocol/client";
import { inspectMcpOAuthResponse } from "./mcpOAuthErrorDiagnostic.js";
import { renderMcpOAuthCallbackPage } from "../shared/mcpOAuthCallbackPage.js";

export { renderMcpOAuthCallbackPage } from "../shared/mcpOAuthCallbackPage.js";

export { McpOAuthError };

type StorageSuffix = "client" | "tokens";

/**
 * OAuth credentials are keyed by server identity (name + URL hash) so they
 * survive hub reloads/generations and are shared by every hub in this window
 * (main, Ask Agent, per-project). Earlier releases namespaced these keys per
 * hub instance — including a per-reload generation counter — which orphaned
 * refresh tokens on every MCP config reload and forced interactive reauth.
 */
function serverUrlHash(serverUrl: string): string {
  return crypto
    .createHash("sha256")
    .update(serverUrl)
    .digest("hex")
    .slice(0, 12);
}

function storageKey(
  serverName: string,
  serverUrl: string,
  suffix: StorageSuffix,
): string {
  return `mcp_oauth_${serverName}_${serverUrlHash(serverUrl)}_${suffix}`;
}

/**
 * Storage keys used by earlier releases, in migration-preference order:
 * the un-namespaced main-hub layout, then the "ask-agent" namespace.
 * Generation-scoped project keys are unrecoverable (the counter was
 * in-memory) and are removed by {@link cleanupOrphanedMcpOAuthState}.
 */
function legacyStorageKeys(
  serverName: string,
  suffix: StorageSuffix,
): string[] {
  return [
    `mcp_oauth_${serverName}_${suffix}`,
    `mcp_oauth_ask-agent_${serverName}_${suffix}`,
  ];
}

const ORPHANED_PROJECT_KEY_PREFIX = "mcp_oauth_project-";

/** Remove credentials orphaned under generation-scoped project namespaces. */
export async function cleanupOrphanedMcpOAuthState(
  storage: vscode.Memento,
): Promise<void> {
  // Some Memento test doubles omit keys(); cleanup is best-effort.
  if (typeof storage.keys !== "function") return;
  for (const key of storage.keys()) {
    if (key.startsWith(ORPHANED_PROJECT_KEY_PREFIX)) {
      await storage.update(key, undefined);
    }
  }
}

/**
 * OAuthClientProvider implementation for MCP HTTP servers.
 *
 * Flow:
 * 1. `start()` binds a local HTTP server for the redirect URI, preferring the
 *    previously registered localhost callback port when available and falling back
 *    to an OS-assigned ephemeral port otherwise.
 * 2. When the MCP transport gets a 401, the SDK calls `auth()` which in turn calls
 *    `redirectToAuthorization()`.  Our async implementation opens a browser and
 *    awaits the OAuth callback before returning, so by the time it resolves the
 *    tokens are already saved and the SDK can retry the connection.
 */
interface OAuthCallbackResult {
  url: URL;
  oauthError?: string;
  oauthErrorDescription?: string;
  hasCode: boolean;
}

export class McpOAuthProvider implements OAuthClientProvider {
  private _port = 0;
  private _server: http.Server | null = null;
  private pendingCallback?: {
    state: string;
    resolve: (result: OAuthCallbackResult) => void;
  };
  private _codeVerifier = "";
  /**
   * Authorization-server discovery recorded on the redirect leg, so the
   * callback leg can confirm it exchanges the code at the same server. Kept
   * with the same lifetime as the PKCE verifier.
   */
  private _discoveryState: OAuthDiscoveryState | undefined;
  private readonly lifetime = new AbortController();

  get signal(): AbortSignal {
    return this.lifetime.signal;
  }

  private waitForLifetime<T>(
    operation: PromiseLike<T>,
    timeout?: { ms: number; message: string; kind?: "callback_timeout" },
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        clearTimeout(timer);
        this.signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        reject(this.signal.reason);
      };
      Promise.resolve(operation).then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
      if (this.signal.aborted) {
        onAbort();
        return;
      }
      this.signal.addEventListener("abort", onAbort, { once: true });
      if (timeout) {
        timer = setTimeout(() => {
          cleanup();
          reject(
            new McpOAuthError(
              timeout.kind ?? "authorization_error",
              timeout.message,
            ),
          );
        }, timeout.ms);
      }
    });
  }

  private async acquireAuthorizationDecision(
    attempt: Readonly<McpAuthorizationAttempt>,
  ): Promise<McpAuthorizationDecision | undefined> {
    this.signal.throwIfAborted();
    const pending = Promise.resolve(
      this.onBeforeAuthorizationOpen?.(attempt),
    ).then((decision) => {
      if (!decision?.allowed) return decision;
      let completion: Promise<void> | undefined;
      const complete = () => {
        this.signal.removeEventListener("abort", onAbort);
        return (completion ??= Promise.resolve().then(() =>
          decision.lease.complete(),
        ));
      };
      const onAbort = () => {
        void complete().catch((error: unknown) => {
          this.onLog?.(
            `[mcp:${this.serverName}] oauth lease cleanup failed: ${String(error)}`,
          );
        });
      };
      if (this.signal.aborted) onAbort();
      else this.signal.addEventListener("abort", onAbort, { once: true });
      return { ...decision, lease: { ...decision.lease, complete } };
    });
    return this.waitForLifetime(pending);
  }

  private readonly authFetch: NonNullable<
    Parameters<typeof auth>[1]["fetchFn"]
  > = async (input, init) => {
    this.signal.throwIfAborted();
    const requestSignal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const response = await fetch(input, {
      ...init,
      signal: requestSignal
        ? AbortSignal.any([this.signal, requestSignal])
        : this.signal,
    });
    return inspectMcpOAuthResponse(
      input,
      init,
      this.serverUrl,
      response,
      (message) => this.onLog?.(`[mcp:${this.serverName}] ${message}`),
    );
  };
  onLog?: (message: string) => void;
  onBeforeAuthorizationOpen?: (
    request: Readonly<McpAuthorizationAttempt>,
  ) => McpAuthorizationDecision | Promise<McpAuthorizationDecision>;
  onTokensSaved?: (
    request: Readonly<McpAuthorizationAttempt>,
  ) => void | Promise<void>;
  readTokenGeneration?: (
    serverIdentityHash: string,
  ) => number | Promise<number>;
  onAuthEvent?: (event: McpAuthEvent) => void;
  authorizationAttempt?: Readonly<McpAuthorizationAttempt>;
  suppressRefreshTokenReauthPrompt = false;
  private preauthorizedDecision?: Extract<
    McpAuthorizationDecision,
    { allowed: true }
  >;

  private authEventBase(attempt: Readonly<McpAuthorizationAttempt>) {
    return {
      serverName: attempt.serverName,
      serverIdentityHash: attempt.serverIdentityHash,
      trigger: attempt.trigger,
      authMode: attempt.authMode,
      userInitiated: attempt.userInitiated,
      attemptId: attempt.attemptId,
      rootAttemptId: attempt.rootAttemptId,
      parentAttemptId: attempt.parentAttemptId,
      hubScope: attempt.hubScope,
      hubGeneration: attempt.hubGeneration,
      retryCount: attempt.retryCount,
      tokenGenerationBefore: attempt.tokenGenerationBefore,
    } as const;
  }

  private tokenSummary(tokens: OAuthTokens | undefined): string {
    if (!tokens) return "none";
    return JSON.stringify({
      hasAccessToken: Boolean(tokens.access_token),
      hasRefreshToken: Boolean(tokens.refresh_token),
      tokenType: tokens.token_type ?? null,
      expiresIn: tokens.expires_in ?? null,
      scope: tokens.scope ?? null,
    });
  }

  private clientSummary(info: OAuthClientInformationMixed | undefined): string {
    if (!info) return "none";
    return JSON.stringify({
      clientId:
        "client_id" in info && typeof info.client_id === "string"
          ? info.client_id
          : null,
      hasClientSecret: "client_secret" in info && Boolean(info.client_secret),
      redirectUris:
        "redirect_uris" in info && Array.isArray(info.redirect_uris)
          ? info.redirect_uris
          : null,
    });
  }

  async debugStateSnapshot(label: string): Promise<void> {
    const [clientInfo, tokens] = await Promise.all([
      this.readStored<OAuthClientInformationMixed>("client"),
      this.readStored<OAuthTokens>("tokens"),
    ]);
    this.onLog?.(
      `[mcp:${this.serverName}] oauth state ${label} redirectUrl=${this.redirectUrl} codeVerifierSet=${Boolean(this._codeVerifier)} client=${this.clientSummary(clientInfo)} tokens=${this.tokenSummary(tokens)}`,
    );
  }

  constructor(
    private readonly serverName: string,
    private readonly serverUrl: string,
    private readonly storage: vscode.Memento,
    private readonly forceDcr = false,
    /**
     * Storage identity when it differs from the display name. Such servers
     * never read, migrate or clear credentials saved under the plain name.
     */
    private readonly credentialName = serverName,
  ) {}

  private get usesLegacyStorage(): boolean {
    return !this.forceDcr && this.credentialName === this.serverName;
  }

  private key(suffix: StorageSuffix): string {
    // The SDK saves the CIMD client before the browser opens. A retry with
    // DCR must not reuse that client or tokens issued to it.
    const identity = this.forceDcr ? `${this.serverUrl}\0dcr` : this.serverUrl;
    return storageKey(this.credentialName, identity, suffix);
  }

  /**
   * Read a stored credential, migrating (moving) any legacy-keyed value to
   * the server-identity key on first access.
   */
  private async readStored<T>(suffix: StorageSuffix): Promise<T | undefined> {
    const current = this.storage.get<T>(this.key(suffix));
    if (current !== undefined || !this.usesLegacyStorage) return current;
    for (const legacyKey of legacyStorageKeys(this.serverName, suffix)) {
      const legacy = this.storage.get<T>(legacyKey);
      if (legacy !== undefined) {
        this.signal.throwIfAborted();
        await this.storage.update(this.key(suffix), legacy);
        this.signal.throwIfAborted();
        await this.storage.update(legacyKey, undefined);
        this.onLog?.(
          `[mcp:${this.serverName}] migrated legacy oauth ${suffix} storage to server-identity key`,
        );
        return legacy;
      }
    }
    return undefined;
  }

  /** Delete a credential everywhere so a wipe cannot resurrect via migration. */
  private async deleteStored(suffix: StorageSuffix): Promise<void> {
    this.signal.throwIfAborted();
    await this.storage.update(this.key(suffix), undefined);
    if (!this.usesLegacyStorage) return;
    for (const legacyKey of legacyStorageKeys(this.serverName, suffix)) {
      this.signal.throwIfAborted();
      await this.storage.update(legacyKey, undefined);
    }
  }

  private preferredCallbackPort(
    info: OAuthClientInformationMixed | undefined,
  ): number | undefined {
    const redirectUris = this.redirectUrisForClient(info);
    if (!redirectUris) return undefined;

    for (const redirectUri of redirectUris) {
      try {
        const parsed = new URL(redirectUri);
        if (parsed.protocol !== "http:") continue;
        if (
          parsed.hostname !== "localhost" &&
          parsed.hostname !== "127.0.0.1" &&
          parsed.hostname !== "::1"
        ) {
          continue;
        }

        const port = Number(parsed.port);
        if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
        return port;
      } catch {
        // ignore malformed cached URIs
      }
    }

    return undefined;
  }

  private async listenOnPort(port: number): Promise<void> {
    this.signal.throwIfAborted();
    const server = this._server!;
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        server.off("listening", onListening);
        server.off("error", onError);
        this.signal.removeEventListener("abort", onAbort);
      };
      const onError = (err: Error): void => {
        cleanup();
        reject(err);
      };
      const onListening = (): void => {
        cleanup();
        this._port = (server.address() as net.AddressInfo).port;
        resolve();
      };
      const onAbort = () => {
        cleanup();
        server.close();
        reject(this.signal.reason);
      };

      this.signal.addEventListener("abort", onAbort, { once: true });
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen({ port, host: "localhost", signal: this.signal });
    });
  }

  /** Start the local callback HTTP server and capture the assigned port. */
  async start(): Promise<void> {
    this.signal.throwIfAborted();
    if (this._server) return;

    const clientInfo = await this.waitForLifetime(
      this.readStored<OAuthClientInformationMixed>("client"),
    );
    this.signal.throwIfAborted();
    if (this._server) return;
    const preferredPort = this.preferredCallbackPort(clientInfo);

    // Keep answering replays even after the attempt has settled.
    this._server = http.createServer((req, res) =>
      this.handleCallback(req, res),
    );

    try {
      if (preferredPort) {
        try {
          await this.listenOnPort(preferredPort);
          this.signal.throwIfAborted();
          this.onLog?.(
            `[mcp:${this.serverName}] callback server bound to preferred cached redirect port ${preferredPort}`,
          );
          return;
        } catch (err) {
          this.signal.throwIfAborted();
          const code = (err as NodeJS.ErrnoException | undefined)?.code;
          this.onLog?.(
            `[mcp:${this.serverName}] preferred cached redirect port ${preferredPort} unavailable (${code ?? "unknown"}); falling back to ephemeral callback port`,
          );
        }
      }

      await this.listenOnPort(0);
      this.signal.throwIfAborted();
      this.onLog?.(
        `[mcp:${this.serverName}] callback server bound to port ${this._port}${preferredPort ? ` (fallback from preferred ${preferredPort})` : ""}`,
      );
    } catch (err) {
      this._server?.close();
      this._server = null;
      this._port = 0;
      throw err;
    }
  }

  /** Permanently cancel this provider lifetime and stop its callback server. */
  stop(): void {
    this.lifetime.abort(
      new DOMException(
        `OAuth authorization cancelled for "${this.serverName}"`,
        "AbortError",
      ),
    );
    this._server?.close();
    this._server = null;
    this._port = 0;
  }

  // ── OAuthClientProvider interface ──────────────────────────────────────

  state(): string {
    return crypto.randomBytes(32).toString("base64url");
  }

  get redirectUrl(): string {
    return `http://localhost:${this._port}/callback`;
  }

  /**
   * CIMD client_id, used instead of Dynamic Client Registration when the
   * authorization server advertises `client_id_metadata_document_supported`.
   * The published document lists `http://localhost/callback`; CIMD servers
   * accept any loopback port, so the ephemeral callback port still matches.
   */
  get clientMetadataUrl(): string | undefined {
    return this.forceDcr ? undefined : AGENTLINK_OAUTH_CLIENT_METADATA_URL;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "AgentLink",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  private redirectUrisForClient(
    info: OAuthClientInformationMixed | undefined,
  ): string[] | undefined {
    return info && "redirect_uris" in info && Array.isArray(info.redirect_uris)
      ? info.redirect_uris
      : undefined;
  }

  private hasRedirectUriMismatch(
    info: OAuthClientInformationMixed | undefined,
  ): boolean {
    const redirectUris = this.redirectUrisForClient(info);
    return Boolean(redirectUris && !redirectUris.includes(this.redirectUrl));
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const info = await this.readStored<OAuthClientInformationMixed>("client");

    const redirectUris = this.redirectUrisForClient(info);
    if (redirectUris && !redirectUris.includes(this.redirectUrl)) {
      this.onLog?.(
        `[mcp:${this.serverName}] cached client redirect URIs do not include current redirectUrl; keeping cached client to allow refresh-token flow first current=${this.redirectUrl} cached=${JSON.stringify(redirectUris)}`,
      );
    }

    return info;
  }

  async saveClientInformation(
    info: OAuthClientInformationMixed,
  ): Promise<void> {
    this.signal.throwIfAborted();
    this.onLog?.(
      `[mcp:${this.serverName}] saveClientInformation() ${this.clientSummary(info)}`,
    );
    await this.storage.update(this.key("client"), info);
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return this.readStored<OAuthTokens>("tokens");
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    this.signal.throwIfAborted();
    this.onLog?.(
      `[mcp:${this.serverName}] saveTokens() ${this.tokenSummary(tokens)}`,
    );
    await this.storage.update(this.key("tokens"), tokens);
    this.signal.throwIfAborted();
    if (this.authorizationAttempt) {
      await this.onTokensSaved?.(this.authorizationAttempt);
    }
  }

  saveCodeVerifier(verifier: string): void {
    this.signal.throwIfAborted();
    this._codeVerifier = verifier;
  }

  codeVerifier(): string {
    return this._codeVerifier;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.signal.throwIfAborted();
    this._discoveryState = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this._discoveryState;
  }

  async invalidateCredentials(
    scope: "all" | "client" | "tokens" | "verifier" | "discovery",
  ): Promise<void> {
    // The SDK now invalidates "client" then "tokens" separately on
    // invalid_client / unauthorized_client; only "all" also drops discovery.
    if (scope === "all" || scope === "discovery") {
      this._discoveryState = undefined;
    }
    if (scope === "all" || scope === "tokens") {
      await this.deleteStored("tokens");
    }
    if (scope === "all" || scope === "client") {
      await this.deleteStored("client");
    }
  }

  /**
   * Full async browser-based OAuth flow.
   * The SDK awaits this Promise, so tokens are saved before it returns.
   * After this resolves the SDK throws UnauthorizedError — the caller
   * (McpClientHub) retries the connection immediately with the new token.
   */
  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    this.signal.throwIfAborted();
    const authRedirectUri = authorizationUrl.searchParams.get("redirect_uri");
    const [clientInfo, existingTokens] = await this.waitForLifetime(
      Promise.all([
        this.readStored<OAuthClientInformationMixed>("client"),
        this.readStored<OAuthTokens>("tokens"),
      ]),
    );
    this.signal.throwIfAborted();
    const hasSavedTokens = Boolean(existingTokens);
    const hasRefreshToken = Boolean(existingTokens?.refresh_token);

    const attempt = this.authorizationAttempt;
    const allowInteractiveAuth = attempt?.authMode === "interactive";
    this.onLog?.(
      `[mcp:${this.serverName}] oauth authorization request redirect_uri=${authRedirectUri ?? "none"} local_redirect=${this.redirectUrl} hasSavedTokens=${hasSavedTokens} hasRefreshToken=${hasRefreshToken} authMode=${attempt?.authMode ?? "missing"} trigger=${attempt?.trigger ?? "missing"} attemptId=${attempt?.attemptId ?? "missing"}`,
    );

    if (!attempt || !allowInteractiveAuth) {
      if (attempt) {
        this.onAuthEvent?.({
          type: "browser_open_blocked",
          ...this.authEventBase(attempt),
          hasSavedTokens,
          hasRefreshToken,
          decisionReason: "suppressed_noninteractive",
        });
      }
      const suffix = hasRefreshToken
        ? " after refresh token failure"
        : hasSavedTokens
          ? " after saved token rejection"
          : "";
      this.onLog?.(
        `[mcp:${this.serverName}] suppressing interactive OAuth${suffix}; manual reauthentication required`,
      );
      throw new McpOAuthError(
        "interactive_required",
        `OAuth authorization deferred for "${this.serverName}"${suffix}`,
      );
    }

    const decision =
      this.preauthorizedDecision ??
      (await this.acquireAuthorizationDecision(attempt));
    this.preauthorizedDecision = undefined;
    if (!decision?.allowed) {
      const reason = decision?.reason ?? "blocked_manual_reauth";
      throw new McpOAuthError(
        "authorization_error",
        `OAuth authorization blocked for "${this.serverName}": ${reason}`,
      );
    }

    try {
      this.signal.throwIfAborted();
      const currentTokenGeneration = await this.waitForLifetime(
        Promise.resolve(this.readTokenGeneration?.(attempt.serverIdentityHash)),
      );
      this.signal.throwIfAborted();
      if (
        !attempt.userInitiated &&
        currentTokenGeneration !== undefined &&
        currentTokenGeneration > attempt.tokenGenerationBefore
      ) {
        this.onLog?.(
          `[mcp:${this.serverName}] oauth tokens changed during connect; suppressing browser authorization and requesting silent retry generation=${attempt.tokenGenerationBefore}->${currentTokenGeneration}`,
        );
        this.onAuthEvent?.({
          type: "browser_open_blocked",
          ...this.authEventBase(attempt),
          hasSavedTokens,
          hasRefreshToken,
          tokenGenerationAfter: currentTokenGeneration,
          decisionReason: "token_generation_advanced",
        });
        throw new McpOAuthError(
          "credentials_updated",
          `OAuth credentials for "${this.serverName}" were refreshed by another connection`,
        );
      }

      if (hasRefreshToken) {
        this.onAuthEvent?.({
          type: "refresh_fallback",
          ...this.authEventBase(attempt),
          hasSavedTokens,
          hasRefreshToken,
          errorKind: "refresh_failed",
        });
        this.onLog?.(
          `[mcp:${this.serverName}] falling back to interactive OAuth despite saved refresh token; likely refresh-token grant failed or was rejected by provider. client=${this.clientSummary(clientInfo)} tokens=${this.tokenSummary(existingTokens)}`,
        );
        if (this.suppressRefreshTokenReauthPrompt) {
          this.onLog?.(
            `[mcp:${this.serverName}] suppressing interactive reauthentication prompt after refresh-token fallback; entering manual reauthenticate required state`,
          );
          throw new McpOAuthError(
            "authorization_error",
            `OAuth authorization blocked for "${this.serverName}": manual reauthentication required after refresh token failure`,
          );
        }

        const reauthAction = "Reauthenticate now";
        const selection = await this.waitForLifetime(
          vscode.window.showWarningMessage(
            `AgentLink: Automatic token refresh failed for "${this.serverName}". Reauthenticate within 60 seconds, or use Reauthenticate in MCP settings later.`,
            reauthAction,
          ),
          {
            ms: 60_000,
            message: `OAuth authorization prompt timed out for "${this.serverName}": manual reauthentication required. Use Reauthenticate in MCP settings.`,
          },
        );
        this.signal.throwIfAborted();
        if (selection !== reauthAction) {
          this.onLog?.(
            `[mcp:${this.serverName}] user deferred interactive reauthentication after refresh-token fallback; entering manual reauthenticate required state`,
          );
          throw new McpOAuthError(
            "authorization_error",
            `OAuth authorization blocked for "${this.serverName}": manual reauthentication required after refresh token failure`,
          );
        }
        this.onLog?.(
          `[mcp:${this.serverName}] user accepted interactive reauthentication after refresh-token fallback`,
        );
      } else if (hasSavedTokens) {
        this.onLog?.(
          `[mcp:${this.serverName}] falling back to interactive OAuth with saved tokens but no refresh token available. client=${this.clientSummary(clientInfo)} tokens=${this.tokenSummary(existingTokens)}`,
        );
      }

      const hasClientRedirectMismatch = this.hasRedirectUriMismatch(clientInfo);
      if (hasClientRedirectMismatch) {
        this.onLog?.(
          `[mcp:${this.serverName}] stale oauth client registration detected before interactive auth; cached redirect URIs do not include active redirect. request retry with fresh client registration. current=${this.redirectUrl} client=${this.clientSummary(clientInfo)}`,
        );
        throw new McpOAuthError(
          "stale_client_redirect",
          `OAuth client registration for "${this.serverName}" does not match the active redirect URI`,
        );
      }

      this.onAuthEvent?.({
        type: "browser_open_requested",
        ...this.authEventBase(attempt),
        hasSavedTokens,
        hasRefreshToken,
        leaseOutcome:
          decision.lease.outcome === "acquired" ? "acquired" : "error",
        leaseWaitMs: decision.lease.waitMs,
        decisionReason:
          decision.lease.outcome === "acquired" ? "allowed" : "lease_error",
      });
      this.onLog?.(
        `[mcp:${this.serverName}] opening browser for oauth authorization trigger=${attempt.trigger} attemptId=${attempt.attemptId} lease=${decision.lease.outcome}`,
      );
      this.signal.throwIfAborted();
      void vscode.window.showInformationMessage(
        `AgentLink: Opening browser to authorize "${this.serverName}"…`,
      );

      const [state, ...extra] = authorizationUrl.searchParams.getAll("state");
      if (!state || extra.length) {
        throw new McpOAuthError(
          "authorization_error",
          "Missing or ambiguous OAuth authorization state",
        );
      }
      const callback = await this.waitForCallback(state, async () => {
        let browserOpened: boolean;
        try {
          browserOpened = await vscode.env.openExternal(
            vscode.Uri.parse(authorizationUrl.toString()),
          );
        } catch {
          // The host error may include the full authorization URL.
          throw new McpOAuthError(
            "authorization_error",
            "Could not open the OAuth sign-in page",
          );
        }
        this.signal.throwIfAborted();
        this.onAuthEvent?.({
          type: "browser_open_result",
          ...this.authEventBase(attempt),
          browserOpened,
        });

        if (!browserOpened) {
          this.onLog?.(
            `[mcp:${this.serverName}] oauth browser launch cancelled or denied`,
          );
          throw new McpOAuthError(
            "authorization_error",
            `OAuth authorization failed for "${this.serverName}": browser launch cancelled by user`,
          );
        }
      });
      this.signal.throwIfAborted();

      this.onAuthEvent?.({
        type: "oauth_callback",
        ...this.authEventBase(attempt),
        callbackOutcome: callback.oauthError ? "error" : "success",
        ...(callback.oauthError ? { errorKind: "authorization_error" } : {}),
      });
      this.onLog?.(
        `[mcp:${this.serverName}] oauth callback received hasCode=${callback.hasCode} hasError=${Boolean(callback.oauthError)}`,
      );

      if (callback.oauthError) {
        throw new McpOAuthError(
          "authorization_error",
          `OAuth authorization failed for "${this.serverName}": ${callback.oauthError}${callback.oauthErrorDescription ? ` (${callback.oauthErrorDescription})` : ""}`,
        );
      }

      const code = callback.url.searchParams.get("code");
      if (!code) {
        throw new McpOAuthError(
          "callback_missing_code",
          `OAuth callback for "${this.serverName}" did not include an authorization code`,
        );
      }

      // RFC 9207: forward the callback issuer so the SDK can reject a
      // response from a different authorization server before exchanging.
      const iss = callback.url.searchParams.get("iss") ?? undefined;

      await this.waitForLifetime(
        this.debugStateSnapshot("before authorizationCode exchange"),
      );
      this.signal.throwIfAborted();
      this.onLog?.(
        `[mcp:${this.serverName}] exchanging authorization code for tokens`,
      );

      try {
        // Exchange the code for tokens (saves them via saveTokens)
        await this.waitForLifetime(
          auth(this, {
            serverUrl: this.serverUrl,
            authorizationCode: code,
            ...(iss ? { iss } : {}),
            fetchFn: this.authFetch,
          }),
        );
        this.signal.throwIfAborted();
      } catch (err) {
        this.signal.throwIfAborted();
        const detail =
          err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        this.onLog?.(
          `[mcp:${this.serverName}] authorizationCode exchange failed ${detail}`,
        );
        await this.debugStateSnapshot(
          "after failed authorizationCode exchange",
        );
        throw err;
      }

      await this.waitForLifetime(
        this.debugStateSnapshot("after authorizationCode exchange"),
      );
      this.signal.throwIfAborted();
      void vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `AgentLink: "${this.serverName}" authorized successfully`,
          cancellable: false,
        },
        () =>
          new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              this.signal.removeEventListener("abort", finish);
              resolve();
            };
            const timer = setTimeout(finish, 4_000);
            if (this.signal.aborted) finish();
            else this.signal.addEventListener("abort", finish, { once: true });
          }),
      );
    } finally {
      await decision.lease.complete();
    }
  }

  /** Clear saved tokens (e.g. on /mcp-refresh for a broken server). */
  async clearTokens(): Promise<void> {
    await this.deleteStored("tokens");
  }

  /**
   * Force a completely fresh OAuth browser flow.
   * Clears all stored credentials, then proactively calls auth() which
   * triggers redirectToAuthorization (opens browser) since nothing is cached.
   * Call this before reconnecting so the new tokens are ready.
   */
  async forceReauth(): Promise<void> {
    this.signal.throwIfAborted();
    const attempt = this.authorizationAttempt;
    if (!attempt) {
      throw new McpOAuthError(
        "authorization_error",
        `OAuth authorization blocked for "${this.serverName}": missing authorization attempt`,
      );
    }
    const decision = await this.acquireAuthorizationDecision(attempt);
    if (!decision?.allowed) {
      throw new McpOAuthError(
        "authorization_error",
        `OAuth authorization blocked for "${this.serverName}": ${decision?.reason ?? "blocked_manual_reauth"}`,
      );
    }
    this.preauthorizedDecision = decision;
    try {
      this.signal.throwIfAborted();
      // Hold the cross-window lease before clearing globally shared credentials.
      await this.waitForLifetime(this.invalidateCredentials("all"));
      this.signal.throwIfAborted();
      // auth() with no authorizationCode will discover the server and call
      // redirectToAuthorization() since we have no tokens or client info.
      await this.waitForLifetime(
        auth(this, {
          serverUrl: this.serverUrl,
          fetchFn: this.authFetch,
        }),
      );
      this.signal.throwIfAborted();
    } finally {
      if (this.preauthorizedDecision === decision) {
        this.preauthorizedDecision = undefined;
        await decision.lease.complete();
      }
    }
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private async waitForCallback(
    state: string,
    launch: () => Promise<void>,
  ): Promise<OAuthCallbackResult> {
    this.signal.throwIfAborted();
    if (!this._server || this.pendingCallback) {
      throw new McpOAuthError(
        "authorization_error",
        "OAuth callback server is unavailable or busy",
      );
    }
    // Arm before openExternal: an already signed-in browser can immediately redirect.
    const callback = new Promise<OAuthCallbackResult>((resolve) => {
      this.pendingCallback = { state, resolve };
    });
    const pending = this.pendingCallback;
    try {
      const [result] = await this.waitForLifetime(
        Promise.all([callback, launch()]),
        {
          ms: 10 * 60 * 1000,
          kind: "callback_timeout",
          message: `OAuth timeout waiting for callback for "${this.serverName}"`,
        },
      );
      return result;
    } finally {
      if (this.pendingCallback === pending) this.pendingCallback = undefined;
    }
  }

  private handleCallback(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const base = `http://localhost:${this._port}`;
    const target = req.url ?? "/";
    const url = URL.canParse(target, base) ? new URL(target, base) : undefined;
    if (req.method !== "GET" || url?.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const pending = this.pendingCallback;
    const states = url.searchParams.getAll("state");
    if (!pending || states.length !== 1 || states[0] !== pending.state) {
      res.writeHead(400, {
        "Content-Type": "text/plain",
        "Cache-Control": "no-store",
      });
      res.end(
        "Missing, invalid or expired OAuth state. Return to the original sign-in tab.",
      );
      return;
    }
    this.pendingCallback = undefined;

    // Provider error text can echo request parameters and reach upstream logs.
    url.searchParams.delete("state");
    const oauthError = url.searchParams.has("error")
      ? url.searchParams
          .get("error")
          ?.replaceAll(pending.state, "[redacted]") || "authorization_error"
      : undefined;
    const oauthErrorDescription = url.searchParams
      .get("error_description")
      ?.replaceAll(pending.state, "[redacted]");
    const hasCode = Boolean(url.searchParams.get("code"));

    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(
      renderMcpOAuthCallbackPage({
        serverName: this.serverName,
        oauthError,
        oauthErrorDescription,
      }),
    );

    pending.resolve({
      url,
      oauthError,
      oauthErrorDescription,
      hasCode,
    });
  }
}
