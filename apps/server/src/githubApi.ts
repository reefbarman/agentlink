import { createHash, createPrivateKey, sign } from "node:crypto";

/**
 * The few GitHub calls the publisher makes: the GitHub App device flow and
 * its token refresh, the app's own (bot) tokens, the signed-in user, the
 * repositories a connection can reach, finding, opening, updating and
 * commenting on a task's draft pull request, and listing Dependabot's.
 * Only `github.com` and `api.github.com` are ever contacted. Errors carry
 * GitHub's message but never a token.
 */

import { readPullActivity, type PullActivity } from "./pullActivity.js";
import { pullCommentMarker } from "./pullCommentMarker.js";
export const GITHUB_WEB = "https://github.com";
export const GITHUB_API = "https://api.github.com";
const API_VERSION = "2022-11-28";
const USER_AGENT = "agentlink-assistant-publisher";
const MAX_ERROR_DETAIL = 500;

export type Fetch = typeof fetch;

export class GitHubError extends Error {
  constructor(
    /** Stable code for the caller. */
    readonly code: string,
    /** GitHub's own words, shortened; never contains a token. */
    readonly detail?: string,
    readonly status?: number,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "GitHubError";
  }
}

export interface GitHubRepository {
  readonly owner: string;
  readonly name: string;
}

const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/u;

/** `https://github.com/<owner>/<name>[.git]`, or undefined for anything else. */
export function parseGitHubRepository(
  repository: string,
): GitHubRepository | undefined {
  let url: URL;
  try {
    url = new URL(repository);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname.toLowerCase() !== "github.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    return undefined;
  }
  const parts = url.pathname
    .replace(/\/+$/u, "")
    .replace(/\.git$/iu, "")
    .split("/")
    .filter(Boolean);
  if (parts.length !== 2) return undefined;
  const [owner, name] = parts as [string, string];
  if (!NAME_PATTERN.test(owner) || !NAME_PATTERN.test(name)) return undefined;
  if (name === "." || name === "..") return undefined;
  return { owner, name };
}

export interface DeviceCode {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  /** Seconds between polls. */
  readonly interval: number;
  /** Seconds until the code expires. */
  readonly expiresIn: number;
}

export interface UserToken {
  readonly accessToken: string;
  /** Absent when the app's tokens do not expire. */
  readonly expiresIn?: number;
  readonly refreshToken?: string;
  readonly refreshTokenExpiresIn?: number;
}

/** What the GitHub App needs to act as itself (its bot) rather than a user. */
export interface GitHubAppKey {
  readonly clientId: string;
  /** PEM, as downloaded from the app's settings. */
  readonly privateKey: string;
}

/** Whether `pem` is an unencrypted RSA private key, the kind GitHub issues. */
export function isAppPrivateKey(pem: string): boolean {
  try {
    return createPrivateKey(pem).asymmetricKeyType === "rsa";
  } catch {
    return false;
  }
}

/** The short-lived token that proves a request comes from the app itself. */
function appToken(key: GitHubAppKey, now: number): string {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const seconds = Math.floor(now / 1_000);
  // Backdated a minute and under GitHub's 10-minute limit, for clock drift.
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iat: seconds - 60,
    exp: seconds + 8 * 60,
    iss: key.clientId,
  })}`;
  const signature = sign("RSA-SHA256", Buffer.from(unsigned), key.privateKey);
  return `${unsigned}.${signature.toString("base64url")}`;
}

/** A poll of the device flow: a token, or why not yet. */
export type DevicePoll =
  | { readonly kind: "token"; readonly token: UserToken }
  | { readonly kind: "pending" }
  | { readonly kind: "slow_down"; readonly interval?: number }
  | { readonly kind: "expired" }
  | { readonly kind: "denied" };

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  readonly draft: boolean;
}

/** An open pull request with what it says now. */
export interface OpenPullRequest extends PullRequest {
  readonly title: string;
  readonly body: string;
  /** The GitHub login that opened it. */
  readonly author?: string;
}

/** Dependabot's own account; nobody else can have this login. */
export const DEPENDABOT = "dependabot[bot]";
export const DEPENDABOT_BRANCH_PREFIX = "dependabot/";
/** Dependabot pull requests looked at in one go. */
const MAX_UPDATES = 100;
const MAX_UPDATE_BODY_LENGTH = 6_000;

/** An open pull request that Dependabot opened in the repository itself. */
export interface DependencyUpdate {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly branch: string;
  readonly head: string;
  /** The same while it proposes the same versions, also after a rebase. */
  readonly fingerprint: string;
  /** Release notes and commits, shortened. Written by others: untrusted. */
  readonly body: string;
  /** ISO time of its last change of any kind. */
  readonly updatedAt: string;
}

/** One pull request from GitHub's JSON, or undefined when not Dependabot's. */
function dependencyUpdate(
  item: unknown,
  repository: GitHubRepository,
): DependencyUpdate | undefined {
  const pull = item as {
    number?: unknown;
    html_url?: unknown;
    title?: unknown;
    body?: unknown;
    updated_at?: unknown;
    user?: { login?: unknown } | null;
    head?: {
      ref?: unknown;
      sha?: unknown;
      repo?: { full_name?: unknown } | null;
    } | null;
  } | null;
  const { ref, sha, repo } = pull?.head ?? {};
  if (
    pull?.user?.login !== DEPENDABOT ||
    typeof pull.number !== "number" ||
    typeof pull.html_url !== "string" ||
    typeof pull.title !== "string" ||
    typeof pull.updated_at !== "string" ||
    typeof ref !== "string" ||
    !ref.startsWith(DEPENDABOT_BRANCH_PREFIX) ||
    typeof sha !== "string" ||
    !/^[0-9a-f]{40}$/u.test(sha) ||
    typeof repo?.full_name !== "string" ||
    repo.full_name.toLowerCase() !==
      `${repository.owner}/${repository.name}`.toLowerCase()
  ) {
    return undefined;
  }
  // Dependabot says at the top while it rebases, which changes nothing else.
  const body = (typeof pull.body === "string" ? pull.body : "")
    .replace(/\r\n?/gu, "\n")
    .replace(
      /\[\/\/\]: # \(dependabot-start\)[\s\S]*?\[\/\/\]: # \(dependabot-end\)/gu,
      "",
    )
    .trim();
  // The versions it proposes. Release notes may change without them.
  const versions = body.match(
    /^(?:(?:Bumps|Updates) .+ from \S+ to \S+|\|.+\| `.+` \| `.+` \|)$/gmu,
  );
  return {
    number: pull.number,
    url: pull.html_url,
    title: pull.title.slice(0, 300),
    branch: ref,
    head: sha,
    fingerprint: createHash("sha256")
      .update(JSON.stringify([pull.title, versions ?? body]))
      .digest("hex"),
    body: body.slice(0, MAX_UPDATE_BODY_LENGTH),
    updatedAt: pull.updated_at,
  };
}

/** Pages of files read for one pull request, 100 on each. */
const MAX_PULL_FILE_PAGES = 3;
const MAX_PATCH_LENGTH = 4_000;
const MAX_PULL_DESCRIPTION_LENGTH = 1_000;

/**
 * An open pull request, whoever opened it, that changes files someone asked
 * about. All text is written by others: untrusted.
 */
export interface RelatedPull {
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly author?: string;
  readonly draft: boolean;
  /** Shortened. */
  readonly description: string;
  /** Only the files asked about, in that order. */
  readonly files: readonly {
    readonly path: string;
    /** Shortened, with `…` at the end; absent for a binary or huge file. */
    readonly patch?: string;
  }[];
}

function shortened(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

export interface PullComment {
  /** Unique to this comment; it is posted at most once. */
  readonly key: string;
  readonly body: string;
  /** Reply to this inline review comment instead of the pull request. */
  readonly thread?: number;
}

/** A repository a connection can reach: names and metadata, nothing else. */
export interface ReachableRepository {
  readonly owner: string;
  readonly name: string;
  readonly private: boolean;
  readonly archived: boolean;
  readonly defaultBranch?: string;
  /** Shortened to `MAX_DESCRIPTION_LENGTH`. */
  readonly description?: string;
  /** ISO time of the last push, when GitHub says. */
  readonly pushedAt?: string;
}

/** At most this many repositories per connection. */
export const MAX_REACHABLE_REPOSITORIES = 1_000;
const MAX_DESCRIPTION_LENGTH = 200;
const PAGE_SIZE = 100;
/** Pages read per list, whatever GitHub answers. */
const MAX_PAGES = MAX_REACHABLE_REPOSITORIES / PAGE_SIZE + 1;
/** Installations looked at per app connection. */
const MAX_INSTALLATIONS = 50;

/** One repository from GitHub's JSON, or undefined when it is malformed. */
export function reachableRepository(
  item: unknown,
): ReachableRepository | undefined {
  if (!item || typeof item !== "object") return undefined;
  const record = item as Record<string, unknown>;
  const fullName = record.full_name;
  if (typeof fullName !== "string") return undefined;
  const [owner, name, ...rest] = fullName.split("/");
  if (
    rest.length > 0 ||
    !owner ||
    !name ||
    !NAME_PATTERN.test(owner) ||
    !NAME_PATTERN.test(name)
  ) {
    return undefined;
  }
  const description =
    typeof record.description === "string"
      ? record.description.replace(/\s+/gu, " ").trim()
      : "";
  return {
    owner,
    name,
    private: record.private === true,
    archived: record.archived === true,
    ...(typeof record.default_branch === "string" && record.default_branch
      ? { defaultBranch: record.default_branch }
      : {}),
    ...(description
      ? { description: description.slice(0, MAX_DESCRIPTION_LENGTH) }
      : {}),
    ...(typeof record.pushed_at === "string"
      ? { pushedAt: record.pushed_at }
      : {}),
  };
}

export interface GitHubApi {
  pullActivity(
    token: string,
    repository: GitHubRepository,
    number: number,
  ): Promise<PullActivity>;
  requestDeviceCode(clientId: string): Promise<DeviceCode>;
  pollDeviceToken(clientId: string, deviceCode: string): Promise<DevicePoll>;
  /** Device-flow tokens refresh with the client ID alone. */
  refreshToken(clientId: string, refreshToken: string): Promise<UserToken>;
  /** The account a token belongs to. */
  user(token: string): Promise<{ readonly login: string }>;
  /** The app's bot account (`<app>[bot]`), which also checks the key. */
  bot(key: GitHubAppKey): Promise<{ readonly login: string }>;
  /**
   * A token for the app's bot, good for an hour and only this repository.
   * Fails with `app_not_installed` where the app is not installed.
   */
  botToken(key: GitHubAppKey, repository: GitHubRepository): Promise<string>;
  /** The repositories the app is installed on, bounded as below. */
  listBotRepositories(key: GitHubAppKey): Promise<{
    readonly repositories: readonly ReachableRepository[];
    readonly truncated: boolean;
  }>;
  /** The open pull request from `branch` in the same repository, if any. */
  findOpenPull(
    token: string,
    repository: GitHubRepository,
    branch: string,
  ): Promise<OpenPullRequest | undefined>;
  /** Dependabot's open pull requests here, oldest first. */
  dependencyUpdates(
    token: string,
    repository: GitHubRepository,
  ): Promise<readonly DependencyUpdate[]>;
  /**
   * The newest open pull requests here that change any of `files`, newest
   * first. It can take many requests: `signal` stops them.
   */
  relatedPulls(
    token: string,
    repository: GitHubRepository,
    files: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly RelatedPull[]>;
  createDraftPull(
    token: string,
    repository: GitHubRepository,
    request: {
      readonly branch: string;
      readonly base: string;
      readonly title: string;
      readonly body: string;
    },
  ): Promise<PullRequest>;
  updatePull(
    token: string,
    repository: GitHubRepository,
    number: number,
    /** Without a title, that stays as it is. */
    request: { readonly title?: string; readonly body: string },
  ): Promise<PullRequest>;
  /** Post a comment, or find it when it was already posted. */
  commentOnPull(
    token: string,
    repository: GitHubRepository,
    number: number,
    comment: PullComment,
  ): Promise<{ readonly url: string }>;
  /**
   * The repositories a token can reach: for a GitHub App user token, those
   * of the installations it can see; for a pasted token, `/user/repos`.
   * Stops at `MAX_REACHABLE_REPOSITORIES` (`truncated`).
   */
  listRepositories(
    token: string,
    kind: "app" | "token",
  ): Promise<{
    readonly repositories: readonly ReachableRepository[];
    readonly truncated: boolean;
  }>;
}

export function createGitHubApi(
  options: {
    readonly fetch?: Fetch;
    readonly timeoutMs?: number;
    readonly now?: () => number;
  } = {},
): GitHubApi {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const firstQueued = new Map<unknown, number>();

  const send = async (
    url: string,
    init: {
      readonly method: string;
      readonly token?: string;
      readonly body?: Record<string, unknown>;
      readonly form?: Record<string, string>;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: init.method,
        headers: {
          accept: url.startsWith(GITHUB_API)
            ? "application/vnd.github+json"
            : "application/json",
          "user-agent": USER_AGENT,
          ...(url.startsWith(GITHUB_API)
            ? { "x-github-api-version": API_VERSION }
            : {}),
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
          ...(init.body ? { "content-type": "application/json" } : {}),
          ...(init.form
            ? { "content-type": "application/x-www-form-urlencoded" }
            : {}),
        },
        ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        ...(init.form
          ? { body: new URLSearchParams(init.form).toString() }
          : {}),
        redirect: "error",
        signal: init.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new GitHubError(
        "github_unreachable",
        error instanceof Error ? error.message : String(error),
      );
    }
    const text = await response.text();
    let body: Record<string, unknown> = {};
    if (text) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        } else if (Array.isArray(parsed)) {
          body = { items: parsed };
        }
      } catch {
        body = {};
      }
    }
    return { status: response.status, body };
  };

  const fail = (
    code: string,
    result: { status: number; body: Record<string, unknown> },
  ): never => {
    const message =
      typeof result.body.message === "string"
        ? result.body.message
        : typeof result.body.error_description === "string"
          ? result.body.error_description
          : typeof result.body.error === "string"
            ? result.body.error
            : `HTTP ${result.status}`;
    throw new GitHubError(
      result.status === 401 ? "github_unauthorized" : code,
      message.slice(0, MAX_ERROR_DETAIL),
      result.status,
    );
  };

  const userToken = (body: Record<string, unknown>): UserToken => {
    if (typeof body.access_token !== "string" || !body.access_token) {
      throw new GitHubError("github_token_invalid");
    }
    return {
      accessToken: body.access_token,
      ...(typeof body.expires_in === "number"
        ? { expiresIn: body.expires_in }
        : {}),
      ...(typeof body.refresh_token === "string" && body.refresh_token
        ? { refreshToken: body.refresh_token }
        : {}),
      ...(typeof body.refresh_token_expires_in === "number"
        ? { refreshTokenExpiresIn: body.refresh_token_expires_in }
        : {}),
    };
  };

  const pullRequest = (body: Record<string, unknown>): PullRequest => {
    if (typeof body.number !== "number" || typeof body.html_url !== "string") {
      throw new GitHubError("github_response_invalid");
    }
    return {
      number: body.number,
      url: body.html_url,
      draft: body.draft === true,
    };
  };

  const repoPath = (repository: GitHubRepository) =>
    `${GITHUB_API}/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}`;

  /** A token for one installation, limited to `repository` when given. */
  const installationToken = async (
    key: GitHubAppKey,
    installation: number,
    repository?: GitHubRepository,
  ): Promise<string> => {
    const result = await send(
      `${GITHUB_API}/app/installations/${installation}/access_tokens`,
      {
        method: "POST",
        token: appToken(key, now()),
        body: repository ? { repositories: [repository.name] } : {},
      },
    );
    if (result.status !== 201 || typeof result.body.token !== "string") {
      return fail("app_token_failed", result);
    }
    return result.body.token;
  };

  /**
   * Installation IDs from a paged list, at most `MAX_INSTALLATIONS`
   * (`truncated` when there may be more).
   */
  const listInstallations = async (
    url: string,
    token: string,
    items: (body: Record<string, unknown>) => unknown,
  ): Promise<{ ids: number[]; truncated: boolean }> => {
    const installations: number[] = [];
    let complete = false;
    for (
      let page = 1;
      installations.length < MAX_INSTALLATIONS && page <= MAX_PAGES;
      page += 1
    ) {
      const result = await send(`${url}?per_page=${PAGE_SIZE}&page=${page}`, {
        method: "GET",
        token,
      });
      const list = items(result.body);
      if (result.status !== 200 || !Array.isArray(list)) {
        return fail("github_installations_failed", result);
      }
      for (const item of list as Record<string, unknown>[]) {
        // A suspended installation refuses its token: skip it.
        if (typeof item?.id === "number" && !item.suspended_at) {
          installations.push(item.id);
        }
      }
      if (list.length < PAGE_SIZE) {
        complete = true;
        break;
      }
    }
    return {
      ids: installations.slice(0, MAX_INSTALLATIONS),
      truncated: !complete || installations.length > MAX_INSTALLATIONS,
    };
  };

  /** Gathers repositories from paged lists, up to the per-connection limit. */
  const repositoryList = (incomplete = false) => {
    const found = new Map<string, ReachableRepository>();
    let truncated = incomplete;
    return {
      /** Read pages of `url` until one is short; false once full. */
      async collect(
        url: string,
        token: string,
        items: (body: Record<string, unknown>) => unknown,
      ): Promise<boolean> {
        for (let page = 1; page <= MAX_PAGES; page += 1) {
          const separator = url.includes("?") ? "&" : "?";
          const result = await send(
            `${url}${separator}per_page=${PAGE_SIZE}&page=${page}`,
            { method: "GET", token },
          );
          const list = items(result.body);
          if (result.status !== 200 || !Array.isArray(list)) {
            return fail("github_repositories_failed", result);
          }
          for (const item of list) {
            const repository = reachableRepository(item);
            if (!repository) continue;
            if (found.size >= MAX_REACHABLE_REPOSITORIES) {
              truncated = true;
              return false;
            }
            found.set(
              `${repository.owner}/${repository.name}`.toLowerCase(),
              repository,
            );
          }
          if (list.length < PAGE_SIZE) return true;
        }
        truncated = true;
        return false;
      },
      result: () => ({ repositories: [...found.values()], truncated }),
    };
  };

  return {
    async requestDeviceCode(clientId) {
      const result = await send(`${GITHUB_WEB}/login/device/code`, {
        method: "POST",
        form: { client_id: clientId },
      });
      const body = result.body;
      if (
        result.status !== 200 ||
        typeof body.device_code !== "string" ||
        typeof body.user_code !== "string" ||
        typeof body.verification_uri !== "string"
      ) {
        return fail("device_flow_failed", result);
      }
      return {
        deviceCode: body.device_code,
        userCode: body.user_code,
        verificationUri: body.verification_uri,
        interval: typeof body.interval === "number" ? body.interval : 5,
        expiresIn: typeof body.expires_in === "number" ? body.expires_in : 900,
      };
    },
    async pollDeviceToken(clientId, deviceCode) {
      const result = await send(`${GITHUB_WEB}/login/oauth/access_token`, {
        method: "POST",
        form: {
          client_id: clientId,
          device_code: deviceCode,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        },
      });
      const error = result.body.error;
      if (result.status === 200 && error === undefined) {
        return { kind: "token", token: userToken(result.body) };
      }
      switch (error) {
        case "authorization_pending":
          return { kind: "pending" };
        case "slow_down":
          return {
            kind: "slow_down",
            ...(typeof result.body.interval === "number"
              ? { interval: result.body.interval }
              : {}),
          };
        case "expired_token":
          return { kind: "expired" };
        case "access_denied":
          return { kind: "denied" };
        default:
          return fail("device_flow_failed", result);
      }
    },
    async refreshToken(clientId, refreshToken) {
      const result = await send(`${GITHUB_WEB}/login/oauth/access_token`, {
        method: "POST",
        form: {
          client_id: clientId,
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        },
      });
      if (result.status !== 200 || result.body.error !== undefined) {
        return fail("refresh_failed", result);
      }
      return userToken(result.body);
    },
    async user(token) {
      const result = await send(`${GITHUB_API}/user`, {
        method: "GET",
        token,
      });
      if (result.status !== 200 || typeof result.body.login !== "string") {
        return fail("github_user_failed", result);
      }
      return { login: result.body.login };
    },
    async bot(key) {
      const result = await send(`${GITHUB_API}/app`, {
        method: "GET",
        token: appToken(key, now()),
      });
      if (result.status !== 200 || typeof result.body.slug !== "string") {
        return fail("github_app_failed", result);
      }
      return { login: `${result.body.slug}[bot]` };
    },
    async botToken(key, repository) {
      const result = await send(`${repoPath(repository)}/installation`, {
        method: "GET",
        token: appToken(key, now()),
      });
      if (result.status === 404) return fail("app_not_installed", result);
      if (result.status !== 200 || typeof result.body.id !== "number") {
        return fail("github_installations_failed", result);
      }
      return installationToken(key, result.body.id, repository);
    },
    async listBotRepositories(key) {
      const installations = await listInstallations(
        `${GITHUB_API}/app/installations`,
        appToken(key, now()),
        (body) => body.items,
      );
      const list = repositoryList(installations.truncated);
      for (const id of installations.ids) {
        const more = await list.collect(
          `${GITHUB_API}/installation/repositories`,
          await installationToken(key, id),
          (body) => body.repositories,
        );
        if (!more) break;
      }
      return list.result();
    },
    async pullActivity(token, repository, number) {
      const get = async (route: string) => {
        const result = await send(`${repoPath(repository)}${route}`, {
          method: "GET",
          token,
        });
        // A publishing connection can read PRs but lack Checks permission.
        // Still surface reviews and explicitly flag the gap in Inbox.
        if (
          result.status === 403 &&
          route.includes("/check-runs?") &&
          result.body.message === "Resource not accessible by integration"
        ) {
          return { check_runs: [], checksUnavailable: true };
        }
        if (result.status !== 200) return fail("pull_activity_failed", result);
        return result.body;
      };
      return readPullActivity(number, get, now(), firstQueued);
    },
    async findOpenPull(token, repository, branch) {
      const query = new URLSearchParams({
        head: `${repository.owner}:${branch}`,
        state: "open",
        per_page: "10",
      });
      const result = await send(`${repoPath(repository)}/pulls?${query}`, {
        method: "GET",
        token,
      });
      if (result.status !== 200 || !Array.isArray(result.body.items)) {
        return fail("github_pulls_failed", result);
      }
      const [first] = result.body.items as Record<string, unknown>[];
      return first
        ? {
            ...pullRequest(first),
            title: typeof first.title === "string" ? first.title : "",
            body: typeof first.body === "string" ? first.body : "",
            ...(typeof (first.user as { login?: unknown } | null | undefined)
              ?.login === "string"
              ? { author: (first.user as { login: string }).login }
              : {}),
          }
        : undefined;
    },
    async dependencyUpdates(token, repository) {
      const found: DependencyUpdate[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const result = await send(
          `${repoPath(repository)}/pulls?state=open&sort=created&direction=asc&per_page=${PAGE_SIZE}&page=${page}`,
          { method: "GET", token },
        );
        const list = result.body.items;
        if (result.status !== 200 || !Array.isArray(list)) {
          return fail("github_pulls_failed", result);
        }
        for (const item of list) {
          const update = dependencyUpdate(item, repository);
          if (update) found.push(update);
        }
        if (list.length < PAGE_SIZE || found.length >= MAX_UPDATES) break;
      }
      return found.slice(0, MAX_UPDATES);
    },
    async relatedPulls(token, repository, files, signal) {
      const list = async (route: string) => {
        signal?.throwIfAborted();
        const result = await send(`${repoPath(repository)}${route}`, {
          method: "GET",
          token,
          signal,
        });
        if (result.status !== 200 || !Array.isArray(result.body.items)) {
          return fail("github_pulls_failed", result);
        }
        return result.body.items as Record<string, unknown>[];
      };
      const found: RelatedPull[] = [];
      for (const item of await list(
        `/pulls?state=open&sort=created&direction=desc&per_page=${PAGE_SIZE}`,
      )) {
        const { number, url } = pullRequest(item);
        const patches = new Map<string, string | undefined>();
        for (let page = 1; page <= MAX_PULL_FILE_PAGES; page += 1) {
          const changed = await list(
            `/pulls/${number}/files?per_page=${PAGE_SIZE}&page=${page}`,
          );
          for (const { filename, previous_filename, patch } of changed) {
            for (const name of [filename, previous_filename]) {
              if (typeof name !== "string" || !files.includes(name)) continue;
              patches.set(
                name,
                typeof patch === "string"
                  ? shortened(patch, MAX_PATCH_LENGTH)
                  : undefined,
              );
            }
          }
          if (changed.length < PAGE_SIZE) break;
        }
        if (patches.size === 0) continue;
        const author = (item.user as { login?: unknown } | null | undefined)
          ?.login;
        found.push({
          number,
          url,
          title:
            typeof item.title === "string" ? shortened(item.title, 300) : "",
          ...(typeof author === "string" ? { author } : {}),
          draft: item.draft === true,
          description:
            typeof item.body === "string"
              ? shortened(item.body, MAX_PULL_DESCRIPTION_LENGTH)
              : "",
          files: files.flatMap((path) => {
            if (!patches.has(path)) return [];
            const patch = patches.get(path);
            return [{ path, ...(patch === undefined ? {} : { patch }) }];
          }),
        });
      }
      return found;
    },
    async createDraftPull(token, repository, request) {
      const result = await send(`${repoPath(repository)}/pulls`, {
        method: "POST",
        token,
        body: {
          title: request.title,
          head: request.branch,
          base: request.base,
          body: request.body,
          draft: true,
          maintainer_can_modify: false,
        },
      });
      if (result.status !== 201) return fail("pull_request_failed", result);
      return pullRequest(result.body);
    },
    async updatePull(token, repository, number, request) {
      const result = await send(`${repoPath(repository)}/pulls/${number}`, {
        method: "PATCH",
        token,
        body: {
          ...(request.title === undefined ? {} : { title: request.title }),
          body: request.body,
        },
      });
      if (result.status !== 200) return fail("pull_request_failed", result);
      return pullRequest(result.body);
    },
    async commentOnPull(token, repository, number, { key, body, thread }) {
      const route = `${repoPath(repository)}/${thread === undefined ? "issues" : "pulls"}/${number}/comments`;
      const marker = pullCommentMarker(key);
      const posted = (comment: Record<string, unknown>) => {
        if (typeof comment.html_url !== "string") {
          throw new GitHubError("github_response_invalid");
        }
        return { url: comment.html_url };
      };
      // An earlier try may have gone through although its answer was lost.
      for (let page = 1; ; page += 1) {
        // Not knowing whether it is there, do not risk posting it twice.
        if (page > MAX_PAGES) throw new GitHubError("pull_comments_too_many");
        const result = await send(
          `${route}?per_page=${PAGE_SIZE}&page=${page}`,
          { method: "GET", token },
        );
        const list = result.body.items;
        if (result.status !== 200 || !Array.isArray(list)) {
          return fail("pull_comment_failed", result);
        }
        const existing = (list as Record<string, unknown>[]).find(
          (comment) =>
            typeof comment?.body === "string" && comment.body.includes(marker),
        );
        if (existing) return posted(existing);
        if (list.length < PAGE_SIZE) break;
      }
      const result = await send(
        thread === undefined ? route : `${route}/${thread}/replies`,
        { method: "POST", token, body: { body: `${body}\n\n${marker}` } },
      );
      if (result.status === 404 && thread !== undefined) {
        return fail("pull_comment_thread_missing", result);
      }
      if (result.status !== 201) return fail("pull_comment_failed", result);
      return posted(result.body);
    },
    async listRepositories(token, kind) {
      if (kind === "token") {
        const list = repositoryList();
        await list.collect(
          `${GITHUB_API}/user/repos?sort=pushed`,
          token,
          (body) => body.items,
        );
        return list.result();
      }
      const installations = await listInstallations(
        `${GITHUB_API}/user/installations`,
        token,
        (body) => body.installations,
      );
      const list = repositoryList(installations.truncated);
      for (const id of installations.ids) {
        const more = await list.collect(
          `${GITHUB_API}/user/installations/${id}/repositories`,
          token,
          (body) => body.repositories,
        );
        if (!more) break;
      }
      return list.result();
    },
  };
}
