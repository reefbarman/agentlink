import { execFile } from "node:child_process";
import { createReadStream, promises as fs } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

import { tokensMatch } from "./commandWorkerProtocol.js";
import { SERVER_BUILD } from "./serverBuild.js";
import {
  DEPENDABOT,
  DEPENDABOT_BRANCH_PREFIX,
  GitHubError,
  createGitHubApi,
  isAppPrivateKey,
  parseGitHubRepository,
  type DependencyUpdate,
  type RelatedPull,
  type GitHubApi,
  type GitHubAppKey,
  type GitHubRepository,
  type PullComment,
  type PullRequest,
  type ReachableRepository,
} from "./githubApi.js";
import {
  CONNECTION_ID_PATTERN,
  openCredentialVault,
  type CredentialVault,
  type StoredBotCredential,
  type StoredCredential,
  type StoredTokenCredential,
} from "./publisherVault.js";
import { PULL_COMMENT_KEY_PATTERN } from "./pullCommentMarker.js";
import { markedPullBody, pullTextUpdate } from "./pullText.js";
import { TASK_BRANCH_PREFIX, isSafeBranchName } from "./taskStore.js";

/**
 * The publisher holds every GitHub connection's token and makes the only
 * GitHub effects a task can have: push its commit to its own `agentlink/*`
 * branch (never forced), open or update its draft pull request, and comment
 * on that pull request. It also lists Dependabot's open pull requests, and
 * may comment on those: it never pushes to, approves or merges them.
 * It runs in its own container with the task workspaces mounted read-only, and
 * answers only the assistant server, which authenticates with a shared
 * token over a private network. Tokens never leave this process.
 *
 * It never runs git inside a task's clone: the agent controls that folder,
 * including its hooks and config. Each publish fetches the task branch into
 * a scratch repository of its own, checks it is exactly the commit asked
 * for, and pushes from there.
 *
 * It also fetches a repository's base branch for a new task (`snapshot`),
 * so private repositories can be cloned without their token reaching the
 * server: the server receives a git bundle and clones from that. And it
 * lists the repositories each connection can reach (names and metadata
 * only), so the assistant can find them without a token.
 */

export const PUBLISHER_PROTOCOL = 1;
const MAX_BODY_BYTES = 256 * 1024;
/** Files asked about in one request for related pull requests. */
export const MAX_RELATED_FILES = 100;
const MAX_TITLE_LENGTH = 256;
const MAX_PR_BODY_LENGTH = 60_000;
/** Refresh a token this long before it expires. */
const REFRESH_MARGIN_MS = 5 * 60 * 1_000;
const GIT_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_GIT_OUTPUT = 64 * 1024;
/** Times a download from GitHub is tried when the connection fails. */
const MAX_DOWNLOAD_ATTEMPTS = 3;
/** Wait before the second attempt; twice this before the third. */
const DOWNLOAD_RETRY_DELAY_MS = 2_000;
/**
 * No new attempt after this long: with `GIT_TIMEOUT_MS` for the last one,
 * the server's request (15 minutes) still gets an answer.
 */
const DOWNLOAD_RETRY_WINDOW_MS = 4 * 60 * 1_000;
/** What git and curl say when the connection, or GitHub itself, failed. */
const CONNECTION_FAULT =
  /could not resolve host|failed to connect|couldn't connect|connection (?:was )?(?:reset|refused|timed out|closed)|operation timed out|network is unreachable|early eof|unexpected disconnect|hung up unexpectedly|empty reply from server|transfer closed|was not closed cleanly|unexpected eof|ssl_error_syscall|gnutls_handshake|gnutls recv error|\b(?:error:|http) 5\d\d\b/iu;
/** GitHub's own answer, which stays the same however often it is asked. */
const REFUSED =
  /\b(?:error:|http) 4\d\d\b|authentication failed|could not read (?:username|password)|repository not found|couldn't find remote ref|certificate/iu;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/u;
const TOKEN_PATTERN = /^[A-Za-z0-9_]{20,255}$/u;
/**
 * GitHub refuses a new branch whose workflow files differ from the default
 * branch's, even when only the default branch changed them.
 */
const WORKFLOW_REFUSAL = /refusing to allow .* workflow .* without/iu;
/** Header naming the branch a snapshot bundle holds. */
export const SNAPSHOT_BRANCH_HEADER = "x-agentlink-branch";
/** Header naming the commit an archive holds. */
export const ARCHIVE_COMMIT_HEADER = "x-agentlink-commit";
/** Largest repository archive (a tar of one commit's files) sent. */
export const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;

export class PublisherError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "PublisherError";
  }
}

export interface GitRunResult {
  readonly exitCode: number | undefined;
  readonly output: string;
}

/** Runs git on this machine with exactly the given environment. */
export type LocalGit = (
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly environment: Readonly<Record<string, string>>;
  },
) => Promise<GitRunResult>;

export interface PublisherOptions {
  readonly host: string;
  readonly port: number;
  /** Shared with the assistant server. */
  readonly token: string;
  /** Where task workspaces are mounted (read-only), at the server's path. */
  readonly tasksRoot: string;
  /** Holds the encrypted connections and scratch repositories. */
  readonly dataDirectory: string;
  readonly vaultKey: Buffer;
  /** The GitHub App's client ID; without it only pasted tokens work. */
  readonly clientId?: string;
  readonly github?: GitHubApi;
  readonly git?: LocalGit;
  readonly gitExecutable?: string;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
}

export interface Publisher {
  readonly port: number;
  close(): Promise<void>;
}

/** What the server asks the publisher to publish. */
export interface PublishRequest {
  readonly connectionId: string;
  /** `https://github.com/<owner>/<name>`. */
  readonly repository: string;
  /** The task's clone, under the tasks root. */
  readonly workspace: string;
  /** `agentlink/...`. */
  readonly branch: string;
  /** The exact commit to publish; the branch must point at it. */
  readonly commit: string;
  readonly baseBranch: string;
  /** Not used on an open pull request whose text someone has edited. */
  readonly title: string;
  readonly body: string;
  /**
   * Only update this open pull request, and only while its branch is still
   * at `head`: never open another or build on someone else's push.
   */
  readonly update?: { readonly number: number; readonly head: string };
}

/**
 * A comment on the open pull request of a task's branch, or on one that
 * Dependabot opened, and no other.
 */
export interface PullCommentRequest extends PullComment {
  /** `https://github.com/<owner>/<name>`. */
  readonly repository: string;
  readonly number: number;
  /**
   * `agentlink/...` or `dependabot/...`: the pull request must be from this
   * branch, and the latter also opened by Dependabot.
   */
  readonly branch: string;
}

/** What the server asks for when a task starts on a connected repository. */
export interface SnapshotRequest {
  readonly connectionId: string;
  /** `https://github.com/<owner>/<name>`. */
  readonly repository: string;
  /** The branch to start from; the repository's default when absent. */
  readonly baseBranch?: string;
}

/**
 * What the server asks for to let a chat read a repository: the files of
 * its default branch head. Without a connection, only public repositories
 * can be fetched.
 */
export interface ArchiveRequest {
  readonly connectionId?: string;
  /** `https://github.com/<owner>/<name>`. */
  readonly repository: string;
}

/** A tar of one commit's files, in the publisher's scratch area. */
export interface Archive {
  readonly file: string;
  readonly branch: string;
  readonly commit: string;
  release(): Promise<void>;
}

/** A git bundle of one branch, in the publisher's scratch area. */
export interface Snapshot {
  readonly bundle: string;
  readonly branch: string;
  /** Delete the bundle once it has been sent. */
  release(): Promise<void>;
}

/** What a connection can reach, for the server's repository directory. */
export interface ReachableRepositories {
  readonly login: string;
  readonly repositories: readonly ReachableRepository[];
  /** More than `MAX_REACHABLE_REPOSITORIES`: the rest were left out. */
  readonly truncated: boolean;
}

export interface PublishResult {
  /** `created`: a new branch. `updated`: fast-forwarded. `unchanged`. */
  readonly push: "created" | "updated" | "unchanged";
  readonly pullRequest: PullRequest & { readonly created: boolean };
}

export type ConnectionStatus =
  | {
      readonly status: "pending";
      readonly userCode: string;
      readonly verificationUri: string;
      readonly expiresAt: number;
    }
  | {
      readonly status: "connected";
      readonly kind: StoredCredential["kind"];
      readonly login: string;
      /** The connection can still get a working token without a sign-in. */
      readonly signedIn: boolean;
      readonly accessTokenExpiresAt?: number;
      readonly refreshTokenExpiresAt?: number;
    }
  | { readonly status: "denied" | "expired" | "missing" }
  | { readonly status: "failed"; readonly error: string };

interface DeviceFlow {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: number;
  result: ConnectionStatus | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export async function startPublisher(
  options: PublisherOptions,
): Promise<Publisher> {
  if (!options.token.trim()) throw new Error("Publisher token is empty");
  if (!path.isAbsolute(options.tasksRoot)) {
    throw new Error(`--tasks-root must be absolute: ${options.tasksRoot}`);
  }
  const tasksRoot = await fs.realpath(options.tasksRoot);
  await fs.mkdir(options.dataDirectory, { recursive: true, mode: 0o700 });
  const vault = await openCredentialVault({
    file: path.join(options.dataDirectory, "connections.enc"),
    key: options.vaultKey,
  });
  const scratchRoot = path.join(options.dataDirectory, "scratch");
  // Leftovers from a publish a previous process did not finish.
  await fs.rm(scratchRoot, { recursive: true, force: true });
  await fs.mkdir(scratchRoot, { recursive: true, mode: 0o700 });

  const github = options.github ?? createGitHubApi();
  const git = options.git ?? localGit(options.gitExecutable ?? "/usr/bin/git");
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const flows = new Map<string, DeviceFlow>();
  const refreshes = new Map<string, Promise<StoredTokenCredential>>();
  /** One publish per connection and branch at a time. */
  const publishing = new Set<string>();

  const service = createPublisherService({
    vault,
    github,
    git,
    tasksRoot,
    scratchRoot,
    clientId: options.clientId,
    now,
    log,
    flows,
    refreshes,
    publishing,
  });

  const sockets = new Set<Socket>();
  const server = http.createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (error instanceof PublisherError) {
        sendJson(response, error.status, {
          error: error.code,
          ...(error.detail ? { detail: error.detail } : {}),
        });
        return;
      }
      log(`publisher: ${describe(error)}`);
      sendJson(response, 500, { error: "publisher_error" });
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  async function handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const header = request.headers.authorization;
    const presented =
      typeof header === "string" && header.startsWith("Bearer ")
        ? header.slice("Bearer ".length)
        : undefined;
    if (!tokensMatch(options.token, presented)) {
      log("publisher: rejected a request with a bad token");
      throw new PublisherError(401, "unauthorized");
    }
    const url = new URL(request.url ?? "/", "http://publisher");
    const method = request.method ?? "GET";
    if (url.pathname === "/v1/health" && method === "GET") {
      sendJson(response, 200, {
        protocol: PUBLISHER_PROTOCOL,
        build: SERVER_BUILD,
        deviceFlow: options.clientId !== undefined,
      });
      return;
    }
    if (url.pathname === "/v1/publish" && method === "POST") {
      const body = await readBody(request);
      sendJson(response, 200, await service.publish(parsePublish(body)));
      return;
    }
    if (url.pathname === "/v1/snapshot" && method === "POST") {
      const body = await readBody(request);
      const snapshot = await service.snapshot(parseSnapshot(body));
      try {
        const { size } = await fs.stat(snapshot.bundle);
        response.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": size,
          "cache-control": "no-store",
          [SNAPSHOT_BRANCH_HEADER]: snapshot.branch,
        });
        await pipeline(createReadStream(snapshot.bundle), response);
      } finally {
        await snapshot.release();
      }
      return;
    }
    if (url.pathname === "/v1/archive" && method === "POST") {
      const body = await readBody(request);
      const archive = await service.archive(parseArchive(body));
      try {
        const { size } = await fs.stat(archive.file);
        response.writeHead(200, {
          "content-type": "application/x-tar",
          "content-length": size,
          "cache-control": "no-store",
          [SNAPSHOT_BRANCH_HEADER]: archive.branch,
          [ARCHIVE_COMMIT_HEADER]: archive.commit,
        });
        await pipeline(createReadStream(archive.file), response);
      } finally {
        await archive.release();
      }
      return;
    }
    const match =
      /^\/v1\/connections\/([^/]+)(\/device|\/token|\/key|\/repositories|\/pull-activity|\/pull-comment|\/dependency-updates|\/related-pulls)?$/u.exec(
        url.pathname,
      );
    if (match) {
      const id = match[1]!;
      if (!CONNECTION_ID_PATTERN.test(id)) {
        throw new PublisherError(400, "connection_id_invalid");
      }
      const action = match[2];
      if (!action && method === "GET") {
        sendJson(response, 200, await service.status(id));
        return;
      }
      if (!action && method === "DELETE") {
        sendJson(response, 200, { removed: await service.remove(id) });
        return;
      }
      if (action === "/device" && method === "POST") {
        sendJson(response, 200, await service.startDeviceFlow(id));
        return;
      }
      if (action === "/pull-activity" && method === "POST") {
        const { repository, number } = await readBody(request);
        if (
          typeof repository !== "string" ||
          typeof number !== "number" ||
          !Number.isSafeInteger(number) ||
          number < 1
        )
          throw new PublisherError(400, "pull_invalid");
        sendJson(
          response,
          200,
          await service.pullActivity(id, repository, number),
        );
        return;
      }
      if (action === "/pull-comment" && method === "POST") {
        const comment = parsePullComment(await readBody(request));
        sendJson(response, 200, await service.commentOnPull(id, comment));
        return;
      }
      if (action === "/dependency-updates" && method === "POST") {
        const { repository, ...rest } = await readBody(request);
        if (typeof repository !== "string" || Object.keys(rest).length > 0) {
          throw new PublisherError(400, "repository_invalid");
        }
        sendJson(response, 200, {
          updates: await service.dependencyUpdates(id, repository),
        });
        return;
      }
      if (action === "/related-pulls" && method === "POST") {
        const { repository, files, ...rest } = await readBody(request);
        if (
          typeof repository !== "string" ||
          !Array.isArray(files) ||
          files.length === 0 ||
          files.length > MAX_RELATED_FILES ||
          !files.every((file) => typeof file === "string") ||
          Object.keys(rest).length > 0
        ) {
          throw new PublisherError(400, "related_pulls_invalid");
        }
        // Stop asking GitHub once the server no longer waits for the answer.
        const gone = new AbortController();
        response.once("close", () => gone.abort());
        try {
          sendJson(response, 200, {
            pulls: await service.relatedPulls(
              id,
              repository,
              files,
              gone.signal,
            ),
          });
        } catch (error) {
          if (!gone.signal.aborted) throw error;
        }
        return;
      }
      if (action === "/repositories" && method === "GET") {
        sendJson(response, 200, await service.listRepositories(id));
        return;
      }
      if (action === "/token" && method === "PUT") {
        const body = await readBody(request);
        if (typeof body.token !== "string") {
          throw new PublisherError(400, "token_required");
        }
        sendJson(response, 200, await service.importToken(id, body.token));
        return;
      }
      if (action === "/key" && method === "PUT") {
        const body = await readBody(request);
        if (typeof body.privateKey !== "string") {
          throw new PublisherError(400, "app_key_required");
        }
        sendJson(response, 200, await service.importKey(id, body.privateKey));
        return;
      }
    }
    throw new PublisherError(404, "not_found");
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    port,
    async close() {
      for (const flow of flows.values()) {
        if (flow.timer) clearTimeout(flow.timer);
      }
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      for (const socket of sockets) socket.destroy();
      await closed;
    },
  };
}

/** The publisher's behaviour, without its HTTP listener (for tests too). */
export function createPublisherService(dependencies: {
  readonly vault: CredentialVault;
  readonly github: GitHubApi;
  readonly git: LocalGit;
  readonly tasksRoot: string;
  readonly scratchRoot: string;
  readonly clientId: string | undefined;
  readonly now: () => number;
  readonly log: (line: string) => void;
  readonly flows?: Map<string, DeviceFlow>;
  readonly refreshes?: Map<string, Promise<StoredTokenCredential>>;
  readonly publishing?: Set<string>;
  /** Largest archive sent (defaults to `MAX_ARCHIVE_BYTES`). */
  readonly maxArchiveBytes?: number;
  /** Defaults to `DOWNLOAD_RETRY_DELAY_MS`. */
  readonly downloadRetryDelayMs?: number;
}) {
  const { vault, github, git, now, log } = dependencies;
  const maxArchiveBytes = dependencies.maxArchiveBytes ?? MAX_ARCHIVE_BYTES;
  const flows = dependencies.flows ?? new Map<string, DeviceFlow>();
  const refreshes =
    dependencies.refreshes ?? new Map<string, Promise<StoredTokenCredential>>();
  const publishing = dependencies.publishing ?? new Set<string>();
  const downloads = {
    git,
    log,
    retryDelayMs: dependencies.downloadRetryDelayMs,
  };

  const connected = (credential: StoredCredential): ConnectionStatus => {
    if (credential.kind === "bot") {
      return {
        status: "connected",
        kind: "bot",
        login: credential.login,
        signedIn: dependencies.clientId !== undefined,
      };
    }
    const signedIn =
      credential.accessTokenExpiresAt === undefined ||
      credential.accessTokenExpiresAt > now() ||
      (credential.refreshToken !== undefined &&
        (credential.refreshTokenExpiresAt === undefined ||
          credential.refreshTokenExpiresAt > now()));
    return {
      status: "connected",
      kind: credential.kind,
      login: credential.login,
      signedIn,
      ...(credential.accessTokenExpiresAt !== undefined
        ? { accessTokenExpiresAt: credential.accessTokenExpiresAt }
        : {}),
      ...(credential.refreshTokenExpiresAt !== undefined
        ? { refreshTokenExpiresAt: credential.refreshTokenExpiresAt }
        : {}),
    };
  };

  const expiry = (seconds: number | undefined) =>
    seconds === undefined ? undefined : now() + seconds * 1_000;

  const tokenCredential = (
    id: string,
    kind: StoredTokenCredential["kind"],
    token: {
      accessToken: string;
      expiresIn?: number;
      refreshToken?: string;
      refreshTokenExpiresIn?: number;
    },
    login: string,
  ): StoredTokenCredential => {
    const accessTokenExpiresAt = expiry(token.expiresIn);
    const refreshTokenExpiresAt = expiry(token.refreshTokenExpiresIn);
    return {
      id,
      kind,
      login,
      accessToken: token.accessToken,
      ...(accessTokenExpiresAt !== undefined ? { accessTokenExpiresAt } : {}),
      ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}),
      ...(refreshTokenExpiresAt !== undefined ? { refreshTokenExpiresAt } : {}),
      updatedAt: now(),
    };
  };

  const storeToken = async (
    ...parts: Parameters<typeof tokenCredential>
  ): Promise<StoredTokenCredential> => {
    const credential = tokenCredential(...parts);
    await vault.put(credential);
    return credential;
  };

  const requireCredential = (id: string): StoredCredential => {
    const credential = vault.get(id);
    if (!credential) throw new PublisherError(404, "connection_missing");
    return credential;
  };

  const appKey = (credential: StoredBotCredential): GitHubAppKey => {
    if (!dependencies.clientId) {
      throw new PublisherError(409, "github_app_not_configured");
    }
    return {
      clientId: dependencies.clientId,
      privateKey: credential.privateKey,
    };
  };

  /**
   * A token that works now for `repository`. The bot gets a new one each
   * time, for that repository only, so nothing stale is ever kept.
   */
  const usableToken = async (
    id: string,
    repository: GitHubRepository,
  ): Promise<string> => {
    const credential = requireCredential(id);
    return credential.kind === "bot"
      ? github.botToken(appKey(credential), repository).catch(rethrowGitHub)
      : accountToken(credential);
  };

  /** The account's token, refreshed first when it is about to expire. */
  const accountToken = async (
    credential: StoredTokenCredential,
  ): Promise<string> => {
    const { id } = credential;
    if (
      credential.accessTokenExpiresAt === undefined ||
      credential.accessTokenExpiresAt - REFRESH_MARGIN_MS > now()
    ) {
      return credential.accessToken;
    }
    const refreshable =
      credential.refreshToken !== undefined &&
      dependencies.clientId !== undefined &&
      (credential.refreshTokenExpiresAt === undefined ||
        credential.refreshTokenExpiresAt > now());
    if (!refreshable) {
      throw new PublisherError(409, "connection_signed_out");
    }
    // A refresh token works once: concurrent requests share one refresh.
    let pending = refreshes.get(id);
    if (!pending) {
      pending = (async () => {
        try {
          const token = await github.refreshToken(
            dependencies.clientId!,
            credential.refreshToken!,
          );
          const refreshed = tokenCredential(
            id,
            credential.kind,
            token,
            credential.login,
          );
          // Replaced or removed meanwhile (for example by the app's key):
          // finish this request, but do not bring the old account back.
          await vault.replace(credential, refreshed);
          return refreshed;
        } finally {
          refreshes.delete(id);
        }
      })();
      refreshes.set(id, pending);
    }
    try {
      return (await pending).accessToken;
    } catch (error) {
      log(`publisher: refreshing connection ${id} failed: ${describe(error)}`);
      throw new PublisherError(
        409,
        "connection_signed_out",
        error instanceof GitHubError ? error.detail : undefined,
      );
    }
  };

  /**
   * Counts how often each connection was set or removed. A key or token is
   * stored only if nothing newer happened while GitHub was checking it.
   */
  const changes = new Map<string, number>();
  const beginChange = (id: string) => {
    const mine = (changes.get(id) ?? 0) + 1;
    changes.set(id, mine);
    return () => {
      if (changes.get(id) !== mine) {
        throw new PublisherError(409, "connection_changed_meanwhile");
      }
    };
  };

  /** Comments being posted, by key. */
  const commenting = new Map<string, Promise<{ readonly url: string }>>();

  const pollLater = (id: string, flow: DeviceFlow, deviceCode: string) => {
    let interval = 5;
    const poll = async () => {
      flow.timer = undefined;
      if (flows.get(id) !== flow || flow.result) return;
      if (now() >= flow.expiresAt) {
        flow.result = { status: "expired" };
        return;
      }
      try {
        const result = await github.pollDeviceToken(
          dependencies.clientId!,
          deviceCode,
        );
        if (flows.get(id) !== flow) return;
        switch (result.kind) {
          case "pending":
            break;
          case "slow_down":
            interval = result.interval ?? interval + 5;
            break;
          case "expired":
          case "denied":
            flow.result = { status: result.kind };
            return;
          case "token": {
            const { login } = await github.user(result.token.accessToken);
            // Removed or connected another way during that lookup.
            if (flows.get(id) !== flow) return;
            const credential = await storeToken(id, "app", result.token, login);
            flow.result = connected(credential);
            log(`publisher: connection ${id} signed in as ${login}`);
            return;
          }
        }
      } catch (error) {
        flow.result = {
          status: "failed",
          error:
            error instanceof GitHubError ? error.code : "device_flow_failed",
        };
        log(`publisher: connection ${id} sign-in failed: ${describe(error)}`);
        return;
      }
      flow.timer = setTimeout(() => void poll(), interval * 1_000);
      flow.timer.unref?.();
    };
    flow.timer = setTimeout(() => void poll(), interval * 1_000);
    flow.timer.unref?.();
  };

  return {
    async startDeviceFlow(id: string) {
      if (!dependencies.clientId) {
        throw new PublisherError(409, "github_app_not_configured");
      }
      const requireCurrent = beginChange(id);
      const previous = flows.get(id);
      if (previous?.timer) clearTimeout(previous.timer);
      const code = await github
        .requestDeviceCode(dependencies.clientId)
        .catch((error: unknown) => {
          throw new PublisherError(
            502,
            "device_flow_failed",
            error instanceof GitHubError ? error.detail : undefined,
          );
        });
      requireCurrent();
      const flow: DeviceFlow = {
        userCode: code.userCode,
        verificationUri: code.verificationUri,
        expiresAt: now() + code.expiresIn * 1_000,
        result: undefined,
        timer: undefined,
      };
      flows.set(id, flow);
      pollLater(id, flow, code.deviceCode);
      return {
        status: "pending" as const,
        userCode: flow.userCode,
        verificationUri: flow.verificationUri,
        expiresAt: flow.expiresAt,
      };
    },
    async status(id: string): Promise<ConnectionStatus> {
      const flow = flows.get(id);
      if (flow) {
        if (!flow.result && now() >= flow.expiresAt) {
          flow.result = { status: "expired" };
        }
        if (!flow.result) {
          return {
            status: "pending",
            userCode: flow.userCode,
            verificationUri: flow.verificationUri,
            expiresAt: flow.expiresAt,
          };
        }
        if (flow.result.status !== "connected") return flow.result;
      }
      const credential = vault.get(id);
      return credential ? connected(credential) : { status: "missing" };
    },
    async importToken(id: string, token: string) {
      if (!TOKEN_PATTERN.test(token)) {
        throw new PublisherError(400, "token_invalid");
      }
      const requireCurrent = beginChange(id);
      const user = await github.user(token).catch((error: unknown) => {
        throw new PublisherError(
          400,
          "token_rejected",
          error instanceof GitHubError ? error.detail : undefined,
        );
      });
      requireCurrent();
      const flow = flows.get(id);
      if (flow?.timer) clearTimeout(flow.timer);
      flows.delete(id);
      return connected(
        await storeToken(id, "token", { accessToken: token }, user.login),
      );
    },
    /** Act as the app's bot from now on, with the app's private key. */
    async importKey(id: string, privateKey: string) {
      if (!dependencies.clientId) {
        throw new PublisherError(409, "github_app_not_configured");
      }
      if (!isAppPrivateKey(privateKey)) {
        throw new PublisherError(
          400,
          "app_key_invalid",
          "This is not a GitHub App private key (.pem).",
        );
      }
      const requireCurrent = beginChange(id);
      const bot = await github
        .bot({ clientId: dependencies.clientId, privateKey })
        .catch((error: unknown) => {
          if (
            error instanceof GitHubError &&
            error.code !== "github_unauthorized"
          ) {
            return rethrowGitHub(error);
          }
          throw new PublisherError(
            400,
            "app_key_rejected",
            "GitHub did not accept this key for the configured app. Use a key from the same app.",
          );
        });
      requireCurrent();
      const flow = flows.get(id);
      if (flow?.timer) clearTimeout(flow.timer);
      flows.delete(id);
      const credential: StoredBotCredential = {
        id,
        kind: "bot",
        login: bot.login,
        privateKey,
        updatedAt: now(),
      };
      await vault.put(credential);
      log(`publisher: connection ${id} acts as ${bot.login}`);
      return connected(credential);
    },
    async pullActivity(id: string, url: string, number: number) {
      const repository = parseGitHubRepository(url);
      if (!repository) throw new PublisherError(400, "repository_invalid");
      return github
        .pullActivity(await usableToken(id, repository), repository, number)
        .catch(rethrowGitHub);
    },
    /** Dependabot's open pull requests in a repository. */
    async dependencyUpdates(
      id: string,
      url: string,
    ): Promise<readonly DependencyUpdate[]> {
      const repository = parseGitHubRepository(url);
      if (!repository) throw new PublisherError(400, "repository_invalid");
      return github
        .dependencyUpdates(await usableToken(id, repository), repository)
        .catch(rethrowGitHub);
    },
    /** Open pull requests, whoever opened them, that change these files. */
    async relatedPulls(
      id: string,
      url: string,
      files: readonly string[],
      signal?: AbortSignal,
    ): Promise<readonly RelatedPull[]> {
      const repository = parseGitHubRepository(url);
      if (!repository) throw new PublisherError(400, "repository_invalid");
      return github
        .relatedPulls(
          await usableToken(id, repository),
          repository,
          files,
          signal,
        )
        .catch(rethrowGitHub);
    },
    /**
     * Comment on a task's own open pull request, or one of Dependabot's, at
     * most once per key.
     */
    async commentOnPull(id: string, request: PullCommentRequest) {
      const { key, body, thread } = request;
      const post = async () => {
        const repository = parseGitHubRepository(request.repository);
        if (!repository) throw new PublisherError(400, "repository_invalid");
        const token = await usableToken(id, repository);
        const open = await github
          .findOpenPull(token, repository, request.branch)
          .catch(rethrowGitHub);
        if (
          open?.number !== request.number ||
          (request.branch.startsWith(DEPENDABOT_BRANCH_PREFIX) &&
            open.author !== DEPENDABOT)
        ) {
          throw new PublisherError(409, "pull_request_changed");
        }
        return github
          .commentOnPull(token, repository, request.number, {
            key,
            body,
            ...(thread === undefined ? {} : { thread }),
          })
          .catch(rethrowGitHub);
      };
      // A restarted server can ask again while its first request still runs:
      // neither would find the other's comment.
      const running = commenting.get(key);
      if (running) return running;
      const posting = post().finally(() => commenting.delete(key));
      commenting.set(key, posting);
      return posting;
    },
    /** The repositories this connection can reach; never its token. */
    async listRepositories(id: string): Promise<ReachableRepositories> {
      const credential = requireCredential(id);
      const listed = await (
        credential.kind === "bot"
          ? github.listBotRepositories(appKey(credential))
          : github.listRepositories(
              await accountToken(credential),
              credential.kind,
            )
      ).catch(rethrowGitHub);
      return {
        login: credential.login,
        repositories: listed.repositories,
        truncated: listed.truncated,
      };
    },
    async remove(id: string): Promise<boolean> {
      beginChange(id);
      const flow = flows.get(id);
      if (flow?.timer) clearTimeout(flow.timer);
      const hadFlow = flows.delete(id);
      return (await vault.delete(id)) || hadFlow;
    },
    async publish(request: PublishRequest): Promise<PublishResult> {
      const repository = parseGitHubRepository(request.repository);
      if (!repository) throw new PublisherError(400, "repository_invalid");
      const workspace = await canonicalWorkspace(
        request.workspace,
        dependencies.tasksRoot,
      );
      const lock = `${request.connectionId}:${request.repository}:${request.branch}`;
      if (publishing.has(lock)) throw new PublisherError(409, "publish_busy");
      publishing.add(lock);
      try {
        const token = await usableToken(request.connectionId, repository);
        const { update } = request;
        if (update) {
          const open = await github
            .findOpenPull(token, repository, request.branch)
            .catch(rethrowGitHub);
          if (open?.number !== update.number) {
            throw new PublisherError(409, "pull_request_changed");
          }
        }
        const push = await pushCommit({
          git,
          scratchRoot: dependencies.scratchRoot,
          workspace,
          remote: `https://github.com/${repository.owner}/${repository.name}.git`,
          branch: request.branch,
          commit: request.commit,
          token,
          ...(update ? { expectedHead: update.head } : {}),
        });
        const existing = await github
          .findOpenPull(token, repository, request.branch)
          .catch(rethrowGitHub);
        // Closed or replaced during the push: an update touches no other PR.
        if (update && existing?.number !== update.number) {
          throw new PublisherError(409, "pull_request_changed");
        }
        if (existing) {
          const { number, url, draft } = existing;
          const text = pullTextUpdate(existing, request);
          if (text) {
            await github
              .updatePull(token, repository, number, text)
              .catch(rethrowGitHub);
          } else {
            log(
              `publisher: kept the description of PR #${number} for ${repository.owner}/${repository.name}: it is not the one last published`,
            );
          }
          return { push, pullRequest: { number, url, draft, created: false } };
        }
        let created: PullRequest;
        try {
          created = await github.createDraftPull(token, repository, {
            branch: request.branch,
            base: request.baseBranch,
            title: request.title,
            body: markedPullBody(request),
          });
        } catch (error) {
          // Opened meanwhile (or a response was lost): use that one.
          const raced = await github
            .findOpenPull(token, repository, request.branch)
            .catch(() => undefined);
          if (raced) {
            const { number, url, draft } = raced;
            return {
              push,
              pullRequest: { number, url, draft, created: false },
            };
          }
          return rethrowGitHub(error);
        }
        log(
          `publisher: opened draft PR #${created.number} for ${repository.owner}/${repository.name} ${request.branch}`,
        );
        return { push, pullRequest: { ...created, created: true } };
      } finally {
        publishing.delete(lock);
      }
    },
    /**
     * The files of a repository's default branch head, fetched shallowly
     * (with the connection's token, or none for a public repository) and
     * archived as a tar. Nothing in it runs: git only fetches and archives.
     */
    async archive(request: ArchiveRequest): Promise<Archive> {
      const repository = parseGitHubRepository(request.repository);
      if (!repository) throw new PublisherError(400, "repository_invalid");
      const token = request.connectionId
        ? await usableToken(request.connectionId, repository)
        : "";
      const authenticated = token !== "";
      const scratch = await fs.mkdtemp(
        path.join(dependencies.scratchRoot, "archive-"),
      );
      const release = () => fs.rm(scratch, { recursive: true, force: true });
      try {
        const remote = `https://github.com/${repository.owner}/${repository.name}.git`;
        const { run } = githubGit({ ...downloads, scratch, token });
        const head = await run(
          ["ls-remote", "--symref", "--", remote, "HEAD"],
          "fetch_failed",
          { authenticated, download: true },
        );
        const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(head)?.[1];
        if (!branch || !isSafeBranchName(branch)) {
          throw new PublisherError(502, "default_branch_unknown");
        }
        await run(["init", "-q", "--bare", "."], "scratch_failed");
        await run(
          [
            "fetch",
            "-q",
            "--depth=1",
            "--no-tags",
            "--no-write-fetch-head",
            "--",
            remote,
            `+refs/heads/${branch}:refs/heads/${branch}`,
          ],
          "fetch_failed",
          { authenticated, download: true },
        );
        const commit = (
          await run(["rev-parse", `refs/heads/${branch}`], "fetch_failed")
        )
          .trim()
          .split("\n")
          .pop()!;
        const file = path.join(scratch, "files.tar");
        await run(
          ["archive", "--format=tar", "-o", file, `refs/heads/${branch}`],
          "archive_failed",
        );
        const { size } = await fs.stat(file);
        if (size > maxArchiveBytes) {
          throw new PublisherError(413, "repository_too_large");
        }
        return { file, branch, commit, release };
      } catch (error) {
        await release();
        throw error;
      }
    },
    /**
     * Fetch the base branch with the connection's token into a scratch
     * repository and bundle it. Works for private repositories; the token
     * stays here.
     */
    async snapshot(request: SnapshotRequest): Promise<Snapshot> {
      const repository = parseGitHubRepository(request.repository);
      if (!repository) throw new PublisherError(400, "repository_invalid");
      const token = await usableToken(request.connectionId, repository);
      const scratch = await fs.mkdtemp(
        path.join(dependencies.scratchRoot, "snapshot-"),
      );
      const release = () => fs.rm(scratch, { recursive: true, force: true });
      try {
        const remote = `https://github.com/${repository.owner}/${repository.name}.git`;
        const { run } = githubGit({ ...downloads, scratch, token });
        let branch = request.baseBranch;
        if (!branch) {
          const head = await run(
            ["ls-remote", "--symref", "--", remote, "HEAD"],
            "fetch_failed",
            { authenticated: true, download: true },
          );
          branch = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(head)?.[1];
          if (!branch || !isSafeBranchName(branch)) {
            throw new PublisherError(502, "default_branch_unknown");
          }
        }
        await run(["init", "-q", "--bare", "."], "scratch_failed");
        await run(
          [
            "fetch",
            "-q",
            "--no-tags",
            "--no-write-fetch-head",
            "--",
            remote,
            `+refs/heads/${branch}:refs/heads/${branch}`,
          ],
          "fetch_failed",
          { authenticated: true, download: true },
        );
        const bundle = path.join(scratch, "base.bundle");
        await run(
          ["bundle", "create", "-q", bundle, `refs/heads/${branch}`],
          "bundle_failed",
        );
        log(
          `publisher: fetched ${repository.owner}/${repository.name} ${branch} for a task`,
        );
        return { bundle, branch, release };
      } catch (error) {
        await release();
        throw error;
      }
    },
  };
}

/**
 * git in a scratch repository with no user or system config. With
 * `authenticated`, the token reaches git only through its environment, and
 * is redacted from any output reported. A `download` is tried again when the
 * connection fails, but not when GitHub refuses it.
 */
function githubGit(options: {
  readonly git: LocalGit;
  readonly scratch: string;
  readonly token: string;
  readonly log?: (line: string) => void;
  readonly retryDelayMs?: number | undefined;
}) {
  const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${options.token}`).toString("base64")}`;
  const redact = (text: string) =>
    (options.token
      ? text.split(options.token).join("[token]").split(header).join("[token]")
      : text
    )
      .trim()
      .slice(-2_000);
  const base: Record<string, string> = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: options.scratch,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
  const authenticated: Record<string, string> = {
    ...base,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: header,
  };
  const run = async (
    args: readonly string[],
    code: string,
    flags: {
      readonly authenticated?: boolean;
      readonly download?: boolean;
    } = {},
  ) => {
    const startedAt = performance.now();
    for (let attempt = 1; ; attempt += 1) {
      const result = await options.git(
        ["-c", "core.hooksPath=/dev/null", ...args],
        {
          cwd: options.scratch,
          environment: flags.authenticated ? authenticated : base,
        },
      );
      if (result.exitCode === 0) return result.output;
      const retry =
        flags.download === true &&
        attempt < MAX_DOWNLOAD_ATTEMPTS &&
        // No exit code: git was stopped for taking too long.
        result.exitCode !== undefined &&
        CONNECTION_FAULT.test(result.output) &&
        !REFUSED.test(result.output) &&
        performance.now() - startedAt < DOWNLOAD_RETRY_WINDOW_MS;
      if (!retry) {
        throw new PublisherError(
          code === "push_rejected" ? 409 : 502,
          code,
          redact(result.output),
        );
      }
      options.log?.(
        `publisher: the connection to GitHub failed; trying again (${attempt + 1} of ${MAX_DOWNLOAD_ATTEMPTS})`,
      );
      await delay(attempt * (options.retryDelayMs ?? DOWNLOAD_RETRY_DELAY_MS));
    }
  };
  return { run, redact, base, authenticated };
}

function rethrowGitHub(error: unknown): never {
  if (error instanceof PublisherError) throw error;
  if (error instanceof GitHubError) {
    if (error.code === "app_not_installed") {
      throw new PublisherError(
        409,
        error.code,
        "Install the GitHub App on this repository at github.com/settings/installations.",
      );
    }
    throw new PublisherError(
      error.code === "github_unauthorized" ? 409 : 502,
      error.code === "github_unauthorized"
        ? "connection_signed_out"
        : error.code,
      error.detail,
    );
  }
  throw error;
}

/** The workspace's real path, which must be inside the tasks root. */
async function canonicalWorkspace(
  workspace: string,
  tasksRoot: string,
): Promise<string> {
  if (!path.isAbsolute(workspace) || workspace.includes("\0")) {
    throw new PublisherError(400, "workspace_invalid");
  }
  const canonical = await fs.realpath(workspace).catch(() => undefined);
  const relative = canonical ? path.relative(tasksRoot, canonical) : "..";
  if (
    canonical !== workspace ||
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new PublisherError(400, "workspace_invalid");
  }
  return canonical;
}

/**
 * Fetch the task branch from the clone into a fresh scratch repository,
 * check it is exactly `commit`, and push that commit to the branch without
 * force. The token reaches git only through its environment.
 */
async function pushCommit(options: {
  readonly git: LocalGit;
  readonly scratchRoot: string;
  readonly workspace: string;
  readonly remote: string;
  readonly branch: string;
  readonly commit: string;
  readonly token: string;
  /** Refuse unless the remote branch is here (or already at `commit`). */
  readonly expectedHead?: string;
}): Promise<PublishResult["push"]> {
  const scratch = await fs.mkdtemp(path.join(options.scratchRoot, "push-"));
  const { run, redact, authenticated } = githubGit({
    git: options.git,
    scratch,
    token: options.token,
  });
  try {
    await run(["init", "-q", "--bare", "."], "scratch_failed");
    await run(
      [
        "-c",
        "protocol.file.allow=always",
        "fetch",
        "-q",
        "--no-tags",
        "--no-write-fetch-head",
        "--",
        options.workspace,
        `+refs/heads/${options.branch}:refs/heads/task`,
      ],
      "fetch_failed",
    );
    const head = (await run(["rev-parse", "refs/heads/task"], "fetch_failed"))
      .trim()
      .split("\n")
      .pop();
    if (head !== options.commit) {
      throw new PublisherError(
        409,
        "commit_moved",
        `${options.branch} is at ${head ?? "nothing"}, not ${options.commit}`,
      );
    }
    const ref = `refs/heads/${options.branch}`;
    /** Where the branch is on GitHub; undefined when it is not there. */
    const remoteHead = async () =>
      (
        await run(["ls-remote", "--", options.remote, ref], "fetch_failed", {
          authenticated: true,
        })
      )
        .split("\n")
        .find((line) => line.trim().endsWith(`\t${ref}`))
        ?.split("\t")[0];
    let lease: string | undefined;
    if (options.expectedHead) {
      const current = await remoteHead();
      if (current !== options.expectedHead && current !== options.commit) {
        throw new PublisherError(
          409,
          "branch_moved",
          `${options.branch} is at ${current ?? "nothing"} on GitHub, not ${options.expectedHead}`,
        );
      }
      await run(
        ["merge-base", "--is-ancestor", current, options.commit],
        "push_rejected",
      );
      // GitHub applies the push only if the branch is still exactly there.
      // The commit descends from it, so this adds commits and drops none.
      lease = `--force-with-lease=${ref}:${current}`;
    }
    const pushed = await options.git(
      [
        "-c",
        "core.hooksPath=/dev/null",
        "push",
        "--porcelain",
        ...(lease ? [lease] : []),
        "--",
        options.remote,
        `${options.commit}:refs/heads/${options.branch}`,
      ],
      { cwd: scratch, environment: authenticated },
    );
    const output = pushed.output;
    const line = output
      .split("\n")
      .find((entry) => entry.includes(`refs/heads/${options.branch}`));
    if (pushed.exitCode !== 0) {
      // The caller may rewrite the branch after this one, so it also says
      // that the branch is not on GitHub.
      const workflow =
        line?.startsWith("!") === true &&
        WORKFLOW_REFUSAL.test(output) &&
        (await remoteHead().then(
          (head) => head === undefined,
          () => false,
        ));
      throw new PublisherError(
        line?.startsWith("!") ? 409 : 502,
        !line?.startsWith("!")
          ? "push_failed"
          : lease && line.includes("stale info")
            ? "branch_moved"
            : workflow
              ? "workflow_permission"
              : "push_rejected",
        redact(output),
      );
    }
    if (line?.startsWith("=")) return "unchanged";
    if (line?.startsWith("*")) return "created";
    return "updated";
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

/** Validate a publish request from the server. Unknown keys are refused. */
export function parsePublish(body: Record<string, unknown>): PublishRequest {
  const keys = [
    "connectionId",
    "repository",
    "workspace",
    "branch",
    "commit",
    "baseBranch",
    "title",
    "body",
    "update",
  ];
  if (Object.keys(body).some((key) => !keys.includes(key))) {
    throw new PublisherError(400, "field_unknown");
  }
  const text = (key: string) => {
    const value = body[key];
    if (typeof value !== "string") {
      throw new PublisherError(400, `${key}_invalid`);
    }
    return value;
  };
  let update: PublishRequest["update"];
  if (body.update !== undefined) {
    const { number, head, ...rest } = (body.update ?? {}) as Record<
      string,
      unknown
    >;
    if (
      typeof number !== "number" ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      typeof head !== "string" ||
      !COMMIT_PATTERN.test(head) ||
      Object.keys(rest).length > 0
    ) {
      throw new PublisherError(400, "update_invalid");
    }
    update = { number, head };
  }
  const request: PublishRequest = {
    connectionId: text("connectionId"),
    repository: text("repository"),
    workspace: text("workspace"),
    branch: text("branch"),
    commit: text("commit"),
    baseBranch: text("baseBranch"),
    title: text("title"),
    body: text("body"),
    ...(update ? { update } : {}),
  };
  if (!CONNECTION_ID_PATTERN.test(request.connectionId)) {
    throw new PublisherError(400, "connectionId_invalid");
  }
  if (
    !request.branch.startsWith(TASK_BRANCH_PREFIX) ||
    !isSafeBranchName(request.branch)
  ) {
    throw new PublisherError(400, "branch_not_allowed");
  }
  if (!isSafeBranchName(request.baseBranch)) {
    throw new PublisherError(400, "baseBranch_invalid");
  }
  if (!COMMIT_PATTERN.test(request.commit)) {
    throw new PublisherError(400, "commit_invalid");
  }
  if (!request.title.trim() || request.title.length > MAX_TITLE_LENGTH) {
    throw new PublisherError(400, "title_invalid");
  }
  if (request.body.length > MAX_PR_BODY_LENGTH) {
    throw new PublisherError(400, "body_invalid");
  }
  return request;
}

/** Validate a comment request from the server. Unknown keys are refused. */
export function parsePullComment(
  value: Record<string, unknown>,
): PullCommentRequest {
  const { repository, number, branch, key, body, thread, ...rest } = value;
  const isId = (id: unknown): id is number =>
    typeof id === "number" && Number.isSafeInteger(id) && id > 0;
  if (Object.keys(rest).length > 0) {
    throw new PublisherError(400, "field_unknown");
  }
  if (typeof repository !== "string") {
    throw new PublisherError(400, "repository_invalid");
  }
  if (!isId(number)) throw new PublisherError(400, "pull_invalid");
  const update =
    typeof branch === "string" && branch.startsWith(DEPENDABOT_BRANCH_PREFIX);
  if (
    typeof branch !== "string" ||
    !(update || branch.startsWith(TASK_BRANCH_PREFIX)) ||
    !isSafeBranchName(branch)
  ) {
    throw new PublisherError(400, "branch_not_allowed");
  }
  if (typeof key !== "string" || !PULL_COMMENT_KEY_PATTERN.test(key)) {
    throw new PublisherError(400, "key_invalid");
  }
  if (
    typeof body !== "string" ||
    !body.trim() ||
    body.length > MAX_PR_BODY_LENGTH ||
    // Dependabot takes orders in comments, including to merge.
    (update && /@\W*dependabot/iu.test(body))
  ) {
    throw new PublisherError(400, "body_invalid");
  }
  if (thread !== undefined && !isId(thread)) {
    throw new PublisherError(400, "thread_invalid");
  }
  return {
    repository,
    number,
    branch,
    key,
    body,
    ...(thread === undefined ? {} : { thread }),
  };
}

/** Validate an archive request from the server. Unknown keys are refused. */
export function parseArchive(body: Record<string, unknown>): ArchiveRequest {
  if (
    Object.keys(body).some(
      (key) => !["connectionId", "repository"].includes(key),
    )
  ) {
    throw new PublisherError(400, "field_unknown");
  }
  const { connectionId, repository } = body;
  if (
    connectionId !== undefined &&
    (typeof connectionId !== "string" ||
      !CONNECTION_ID_PATTERN.test(connectionId))
  ) {
    throw new PublisherError(400, "connectionId_invalid");
  }
  if (typeof repository !== "string") {
    throw new PublisherError(400, "repository_invalid");
  }
  return {
    repository,
    ...(connectionId !== undefined ? { connectionId } : {}),
  };
}

/** Validate a snapshot request from the server. Unknown keys are refused. */
export function parseSnapshot(body: Record<string, unknown>): SnapshotRequest {
  if (
    Object.keys(body).some(
      (key) => !["connectionId", "repository", "baseBranch"].includes(key),
    )
  ) {
    throw new PublisherError(400, "field_unknown");
  }
  const { connectionId, repository, baseBranch } = body;
  if (
    typeof connectionId !== "string" ||
    !CONNECTION_ID_PATTERN.test(connectionId)
  ) {
    throw new PublisherError(400, "connectionId_invalid");
  }
  if (typeof repository !== "string") {
    throw new PublisherError(400, "repository_invalid");
  }
  if (
    baseBranch !== undefined &&
    (typeof baseBranch !== "string" || !isSafeBranchName(baseBranch))
  ) {
    throw new PublisherError(400, "baseBranch_invalid");
  }
  return {
    connectionId,
    repository,
    ...(baseBranch !== undefined ? { baseBranch } : {}),
  };
}

function localGit(executable: string): LocalGit {
  return (args, options) =>
    new Promise((resolve) => {
      execFile(
        executable,
        [...args],
        {
          cwd: options.cwd,
          env: { ...options.environment },
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: MAX_GIT_OUTPUT * 4,
          encoding: "utf8",
        },
        (error, stdout, stderr) => {
          const output = `${stdout}${stderr}`.slice(-MAX_GIT_OUTPUT);
          if (!error) {
            resolve({ exitCode: 0, output });
            return;
          }
          const code = (error as { code?: unknown }).code;
          resolve({
            exitCode: typeof code === "number" ? code : undefined,
            output: output || error.message,
          });
        },
      );
    });
}

async function readBody(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new PublisherError(413, "body_too_large");
    chunks.push(chunk as Buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new PublisherError(400, "body_invalid");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PublisherError(400, "body_invalid");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.headersSent) return;
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
