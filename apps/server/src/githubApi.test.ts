import {
  MAX_REACHABLE_REPOSITORIES,
  createGitHubApi,
  parseGitHubRepository,
} from "./githubApi.js";
import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("parseGitHubRepository", () => {
  it("accepts github.com repositories and nothing else", () => {
    expect(parseGitHubRepository("https://github.com/octo/hello.git")).toEqual({
      owner: "octo",
      name: "hello",
    });
    expect(parseGitHubRepository("https://GitHub.com/octo/hello/")).toEqual({
      owner: "octo",
      name: "hello",
    });
    for (const repository of [
      "http://github.com/octo/hello",
      "https://gitlab.com/octo/hello",
      "https://github.com/octo",
      "https://github.com/octo/hello/tree/main",
      "https://user:pw@github.com/octo/hello",
      "https://github.com:8443/octo/hello",
      "https://github.com/octo/..",
      "not a url",
    ]) {
      expect(parseGitHubRepository(repository)).toBeUndefined();
    }
  });
});

describe("the app's bot", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  const key = { clientId: "Iv1.id", privateKey };
  const NOW = 1_800_000_000_000;

  function fakeApi(answers: Record<string, () => Response>) {
    const seen: { token: string; body: unknown }[] = [];
    const api = createGitHubApi({
      now: () => NOW,
      fetch: async (url, init) => {
        seen.push({
          token: new Headers(init?.headers)
            .get("authorization")!
            .replace("Bearer ", ""),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        const call = `${init?.method} ${String(url).replace("https://api.github.com", "")}`;
        return answers[call]?.() ?? respond(404, { message: "Not Found" });
      },
    });
    return { api, seen };
  }

  it("proves it is the app with a short-lived signature", async () => {
    const { api, seen } = fakeApi({
      "GET /app": () => respond(200, { slug: "agentlink-factory" }),
    });
    expect(await api.bot(key)).toEqual({ login: "agentlink-factory[bot]" });
    const [header, payload, signature] = seen[0]!.token.split(".");
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        publicKey,
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
    const claims = JSON.parse(
      Buffer.from(payload!, "base64url").toString("utf8"),
    ) as { iat: number; exp: number; iss: string };
    expect(claims.iss).toBe("Iv1.id");
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(claims.iat).toBeLessThan(NOW / 1_000);
  });

  it("gets a token for one repository only", async () => {
    const { api, seen } = fakeApi({
      "GET /repos/octo/hello/installation": () => respond(200, { id: 7 }),
      "POST /app/installations/7/access_tokens": () =>
        respond(201, { token: "ghs_one" }),
    });
    expect(await api.botToken(key, { owner: "octo", name: "hello" })).toBe(
      "ghs_one",
    );
    expect(seen[1]!.body).toEqual({ repositories: ["hello"] });
    await expect(
      api.botToken(key, { owner: "octo", name: "other" }),
    ).rejects.toMatchObject({ code: "app_not_installed" });
  });

  it("says when there are more installations than it looks at", async () => {
    const ids = Array.from({ length: 51 }, (_, index) => ({ id: index + 1 }));
    const api = createGitHubApi({
      fetch: async (url) => {
        const { pathname } = new URL(String(url));
        if (pathname === "/app/installations") return respond(200, ids);
        if (pathname.endsWith("/access_tokens")) {
          return respond(201, { token: "ghs_all" });
        }
        return respond(200, { repositories: [] });
      },
    });
    expect((await api.listBotRepositories(key)).truncated).toBe(true);
  });

  it("lists what the app is installed on, skipping suspended installations", async () => {
    const { api, seen } = fakeApi({
      "GET /app/installations?per_page=100&page=1": () =>
        respond(200, [{ id: 7 }, { id: 8, suspended_at: "2026-01-01" }]),
      "POST /app/installations/7/access_tokens": () =>
        respond(201, { token: "ghs_all" }),
      "GET /installation/repositories?per_page=100&page=1": () =>
        respond(200, { repositories: [{ full_name: "octo/hello" }] }),
    });
    expect(await api.listBotRepositories(key)).toEqual({
      repositories: [
        { owner: "octo", name: "hello", private: false, archived: false },
      ],
      truncated: false,
    });
    expect(seen.at(-1)!.token).toBe("ghs_all");
  });
});

describe("GitHub API", () => {
  it("polls the device flow and maps GitHub's answers", async () => {
    const answers = [
      respond(200, { error: "authorization_pending" }),
      respond(200, { error: "slow_down", interval: 10 }),
      respond(200, {
        access_token: "ghu_token",
        expires_in: 28_800,
        refresh_token: "ghr_token",
        refresh_token_expires_in: 15_811_200,
      }),
      respond(200, { error: "access_denied" }),
    ];
    const seen: { url: string; body: string }[] = [];
    const api = createGitHubApi({
      fetch: async (url, init) => {
        seen.push({ url: String(url), body: String(init?.body) });
        return answers.shift()!;
      },
    });
    expect(await api.pollDeviceToken("Iv1.id", "dev")).toEqual({
      kind: "pending",
    });
    expect(await api.pollDeviceToken("Iv1.id", "dev")).toEqual({
      kind: "slow_down",
      interval: 10,
    });
    expect(await api.pollDeviceToken("Iv1.id", "dev")).toEqual({
      kind: "token",
      token: {
        accessToken: "ghu_token",
        expiresIn: 28_800,
        refreshToken: "ghr_token",
        refreshTokenExpiresIn: 15_811_200,
      },
    });
    expect(await api.pollDeviceToken("Iv1.id", "dev")).toEqual({
      kind: "denied",
    });
    expect(seen[0]!.url).toBe("https://github.com/login/oauth/access_token");
    expect(seen[0]!.body).toContain(
      "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code",
    );
    // Device-flow tokens refresh without a client secret.
    expect(seen.some((entry) => entry.body.includes("client_secret"))).toBe(
      false,
    );
  });

  it("opens draft pull requests and reports GitHub's error message", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const answers = [
      respond(201, {
        number: 7,
        html_url: "https://github.com/octo/hello/pull/7",
        draft: true,
      }),
      respond(401, { message: "Bad credentials" }),
      respond(422, { message: "Validation Failed" }),
    ];
    const api = createGitHubApi({
      fetch: async (url, init) => {
        requests.push({ url: String(url), init });
        return answers.shift()!;
      },
    });
    const repository = { owner: "octo", name: "hello" };
    expect(
      await api.createDraftPull("ghu_x", repository, {
        branch: "agentlink/x-1",
        base: "main",
        title: "T",
        body: "B",
      }),
    ).toEqual({
      number: 7,
      url: "https://github.com/octo/hello/pull/7",
      draft: true,
    });
    const sent = JSON.parse(String(requests[0]!.init?.body)) as Record<
      string,
      unknown
    >;
    expect(sent).toMatchObject({ draft: true, head: "agentlink/x-1" });
    expect(requests[0]!.url).toBe(
      "https://api.github.com/repos/octo/hello/pulls",
    );
    await expect(api.user("ghu_x")).rejects.toMatchObject({
      code: "github_unauthorized",
      detail: "Bad credentials",
    });
    await expect(
      api.updatePull("ghu_x", repository, 7, { title: "T", body: "B" }),
    ).rejects.toMatchObject({
      code: "pull_request_failed",
      detail: "Validation Failed",
    });
  });

  const repo = (fullName: string, extra: Record<string, unknown> = {}) => ({
    full_name: fullName,
    private: false,
    archived: false,
    default_branch: "main",
    ...extra,
  });

  it("comments once per key, in the thread it answers, and never reads itself", async () => {
    const repository = { owner: "octo", name: "hello" };
    const comments: Record<string, unknown>[] = [];
    const posts: string[] = [];
    let loseAnswer = true;
    const api = createGitHubApi({
      fetch: async (url, init) => {
        const route = new URL(String(url)).pathname.replace(
          "/repos/octo/hello",
          "",
        );
        if (init?.method === "POST") {
          posts.push(route);
          if (route.includes("/404/")) return respond(404, {});
          const { body } = JSON.parse(String(init.body)) as { body: string };
          const comment = {
            id: 90 + posts.length,
            user: { login: "octo" },
            body,
            html_url: `https://github.com/octo/hello/pull/5#c${posts.length}`,
          };
          comments.push(comment);
          if (loseAnswer) {
            loseAnswer = false;
            throw new Error("socket hang up");
          }
          return respond(201, comment);
        }
        if (route === "/pulls/5") {
          return respond(200, {
            state: "open",
            head: { sha: "a".repeat(40), ref: "factory" },
          });
        }
        if (route.endsWith("/check-runs"))
          return respond(200, { check_runs: [] });
        return respond(200, route === "/issues/5/comments" ? comments : []);
      },
    });
    const comment = {
      key: "0b5c3b1e-7a44-4a55-9d1f-2f6f3c1f0a11",
      body: "Fixed.",
    };
    await expect(
      api.commentOnPull("ghs_x", repository, 5, comment),
    ).rejects.toThrow();
    await expect(
      api.commentOnPull("ghs_x", repository, 5, comment),
    ).resolves.toEqual({ url: "https://github.com/octo/hello/pull/5#c1" });
    expect(posts).toEqual(["/issues/5/comments"]);
    expect((await api.pullActivity("ghs_x", repository, 5)).events).toEqual([]);

    const other = { ...comment, key: "1b5c3b1e-7a44-4a55-9d1f-2f6f3c1f0a11" };
    await api.commentOnPull("ghs_x", repository, 5, { ...other, thread: 11 });
    expect(posts.at(-1)).toBe("/pulls/5/comments/11/replies");
    await expect(
      api.commentOnPull("ghs_x", repository, 5, { ...other, thread: 404 }),
    ).rejects.toMatchObject({ code: "pull_comment_thread_missing" });
  });

  it("lists only what Dependabot opened in the repository, the same after a rebase", async () => {
    const pull = (number: number, change: Record<string, unknown> = {}) => ({
      number,
      html_url: `https://github.com/octo/hello/pull/${number}`,
      title: "build(deps): bump mermaid from 12 to 13",
      body: "Bumps [mermaid](https://x.test) from 12.0.0 to 13.0.0.\nRelease notes",
      updated_at: "2026-12-28T00:00:00Z",
      user: { login: "dependabot[bot]" },
      head: {
        ref: "dependabot/npm_and_yarn/mermaid-13",
        sha: "a".repeat(40),
        repo: { full_name: "Octo/hello" },
      },
      ...change,
    });
    const { head } = pull(1);
    const api = createGitHubApi({
      fetch: async () =>
        respond(200, [
          pull(1),
          pull(2, {
            head: { ...head, sha: "b".repeat(40) },
            body: "[//]: # (dependabot-start)\r\nRebasing\r\n[//]: # (dependabot-end)\r\n\r\nBumps [mermaid](https://x.test) from 12.0.0 to 13.0.0.\r\nNewer notes",
          }),
          pull(3, { user: { login: "someone" } }),
          pull(4, { head: { ...head, repo: { full_name: "fork/hello" } } }),
          pull(5, { head: { ...head, ref: "main" } }),
          pull(6, { user: null }),
          pull(7, {
            body: "Bumps [mermaid](https://x.test) from 12.0.0 to 13.0.1.\nRelease notes",
          }),
          pull(8, { body: "| [a](https://x.test) | `1.0.0` | `1.0.1` |" }),
          pull(9, { body: "| [a](https://x.test) | `1.0.0` | `1.0.2` |" }),
        ]),
    });
    const updates = await api.dependencyUpdates("ghs_x", {
      owner: "octo",
      name: "hello",
    });
    expect(updates.map(({ number }) => number)).toEqual([1, 2, 7, 8, 9]);
    expect(updates[1]!.fingerprint).toBe(updates[0]!.fingerprint);
    expect(new Set(updates.map(({ fingerprint }) => fingerprint)).size).toBe(4);
  });

  it("finds anyone's open pull requests that change the files asked about", async () => {
    const pull = (number: number, login: string) => ({
      number,
      html_url: `https://github.com/octo/hello/pull/${number}`,
      title: `Change ${number}`,
      body: "x".repeat(2_000),
      draft: number === 2,
      user: { login },
    });
    const other = Array.from({ length: 100 }, (_, index) => ({
      filename: `docs/${index}.md`,
      patch: "@@",
    }));
    const requested: string[] = [];
    const api = createGitHubApi({
      fetch: async (url) => {
        const { pathname, search } = new URL(String(url));
        requested.push(`${pathname}${search}`);
        if (pathname.endsWith("/pulls")) {
          return respond(200, [
            pull(1, "someone"),
            pull(2, "factory[bot]"),
            pull(3, "someone"),
          ]);
        }
        if (pathname.endsWith("/1/files")) return respond(200, other.slice(1));
        if (pathname.endsWith("/3/files")) {
          return respond(200, [
            { filename: "src/new.ts", previous_filename: "src/b.ts" },
          ]);
        }
        // Its match is on the second page.
        return respond(
          200,
          search.endsWith("&page=1")
            ? other
            : [
                { filename: "src/b.ts", patch: "+b" },
                { filename: "src/a.ts", patch: "+".repeat(5_000) },
              ],
        );
      },
    });
    const pulls = await api.relatedPulls(
      "ghs_x",
      { owner: "octo", name: "hello" },
      ["src/a.ts", "src/b.ts"],
    );
    expect(requested[0]).toContain("state=open&sort=created&direction=desc");
    expect(pulls).toEqual([
      {
        number: 2,
        url: "https://github.com/octo/hello/pull/2",
        title: "Change 2",
        author: "factory[bot]",
        draft: true,
        description: `${"x".repeat(999)}…`,
        files: [
          { path: "src/a.ts", patch: `${"+".repeat(3_999)}…` },
          { path: "src/b.ts", patch: "+b" },
        ],
      },
      expect.objectContaining({
        number: 3,
        author: "someone",
        files: [{ path: "src/b.ts" }],
      }),
    ]);

    const failing = createGitHubApi({
      fetch: async () => respond(403, { message: "No" }),
    });
    await expect(
      failing.relatedPulls("ghs_x", { owner: "octo", name: "hello" }, ["a"]),
    ).rejects.toMatchObject({ code: "github_pulls_failed" });

    // Nothing more is asked once the caller has gone.
    const gone = new AbortController();
    const asked: string[] = [];
    const stopped = createGitHubApi({
      fetch: async (url) => {
        asked.push(new URL(String(url)).pathname);
        if (asked.length === 2) gone.abort();
        return respond(200, asked.length === 1 ? [pull(1, "a")] : other);
      },
    });
    await expect(
      stopped.relatedPulls(
        "ghs_x",
        { owner: "octo", name: "hello" },
        ["a"],
        gone.signal,
      ),
    ).rejects.toThrow();
    expect(asked).toEqual([
      "/repos/octo/hello/pulls",
      "/repos/octo/hello/pulls/1/files",
    ]);
  });

  it("lists every installation's repositories for an app token, page by page", async () => {
    const urls: string[] = [];
    const page = Array.from({ length: 100 }, (_, index) =>
      repo(`octo/r${index}`),
    );
    const api = createGitHubApi({
      fetch: async (url, init) => {
        const target = String(url);
        urls.push(target);
        expect(new Headers(init?.headers).get("authorization")).toBe(
          "Bearer ghu_x",
        );
        if (target.includes("/user/installations?")) {
          return respond(200, { installations: [{ id: 1 }, { id: 2 }] });
        }
        if (target.includes("/installations/1/repositories")) {
          return respond(200, {
            repositories: target.endsWith("&page=1") ? page : [],
          });
        }
        return respond(200, {
          repositories: [
            repo("reefbarman/site", {
              private: true,
              description: "  My\nwebsite ",
              pushed_at: "2026-10-01T00:00:00Z",
            }),
            { full_name: "bad name/../x" },
            repo("octo/r0"),
          ],
        });
      },
    });
    const listed = await api.listRepositories("ghu_x", "app");
    expect(listed.truncated).toBe(false);
    // The duplicate across installations is listed once; malformed skipped.
    expect(listed.repositories).toHaveLength(101);
    expect(listed.repositories.find((entry) => entry.name === "site")).toEqual({
      owner: "reefbarman",
      name: "site",
      private: true,
      archived: false,
      defaultBranch: "main",
      description: "My website",
      pushedAt: "2026-10-01T00:00:00Z",
    });
    expect(urls).toContain(
      "https://api.github.com/user/installations/1/repositories?per_page=100&page=2",
    );
  });

  it("lists /user/repos for a pasted token and stops at the limit", async () => {
    let served = 0;
    const api = createGitHubApi({
      fetch: async (url) => {
        expect(String(url)).toContain("/user/repos?sort=pushed&per_page=100");
        const items = Array.from({ length: 100 }, () =>
          repo(`octo/n${served++}`),
        );
        return respond(200, items);
      },
    });
    const listed = await api.listRepositories("github_pat_x", "token");
    expect(listed.truncated).toBe(true);
    expect(listed.repositories).toHaveLength(MAX_REACHABLE_REPOSITORIES);
  });

  it("reports why GitHub refused to list", async () => {
    const api = createGitHubApi({
      fetch: async () => respond(403, { message: "Resource not accessible" }),
    });
    await expect(api.listRepositories("ghu_x", "app")).rejects.toMatchObject({
      code: "github_installations_failed",
      detail: "Resource not accessible",
    });
  });

  it("stops reading pages that never end", async () => {
    let calls = 0;
    const api = createGitHubApi({
      fetch: async () => {
        calls += 1;
        // The same full page, over and over.
        return respond(
          200,
          Array.from({ length: 100 }, (_, index) => repo(`octo/same${index}`)),
        );
      },
    });
    const listed = await api.listRepositories("github_pat_x", "token");
    expect(listed).toMatchObject({ truncated: true });
    expect(listed.repositories).toHaveLength(100);
    expect(calls).toBe(11);
  });
});
