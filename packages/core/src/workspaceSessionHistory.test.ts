import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  buildWorkspaceSessionIndexDocument,
  WORKSPACE_SESSION_INDEX_BATCH_MAX_SOURCE_MESSAGES,
  WORKSPACE_SESSION_INDEX_BATCH_SESSIONS,
  handleReadWorkspaceSessionExcerpt,
  handleSearchWorkspaceSessions,
  WorkspaceSessionHistory,
  type WorkspaceSessionHistoryIndex,
  type WorkspaceSessionIndexDocument,
  type WorkspaceSessionRecord,
} from "./workspaceSessionHistory.js";

vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, createHash: vi.fn(crypto.createHash) };
});

function record(
  sessionId: string,
  texts: Array<[role: "user" | "assistant", text: string]>,
  overrides: Partial<WorkspaceSessionRecord> = {},
): WorkspaceSessionRecord {
  return {
    sessionId,
    title: `Session ${sessionId}`,
    createdAt: 1_000,
    lastActiveAt: 2_000,
    revision: `r-${texts.length}`,
    messages: texts.map(([role, content]) => ({ role, content })),
    ...overrides,
  };
}

class FakeSource {
  readonly sessions = new Map<string, WorkspaceSessionRecord>();
  reads = 0;
  add(value: WorkspaceSessionRecord) {
    this.sessions.set(value.sessionId, value);
  }
  async listSessions() {
    return [...this.sessions.values()].map(
      ({ messages: _messages, ...entry }) => entry,
    );
  }
  async readSession(sessionId: string) {
    this.reads += 1;
    return this.sessions.get(sessionId);
  }
}

/** Term-overlap lexical index standing in for the LanceDB adapter. */
class FakeIndex implements WorkspaceSessionHistoryIndex {
  readonly documents = new Map<string, WorkspaceSessionIndexDocument>();
  publishes = 0;
  async listIndexed() {
    return new Map(
      [...this.documents.values()].map((doc) => [doc.sessionId, doc.revision]),
    );
  }
  async publish(document: WorkspaceSessionIndexDocument) {
    this.publishes += 1;
    this.documents.set(document.sessionId, structuredClone(document));
  }
  async remove(sessionId: string) {
    this.documents.delete(sessionId);
  }
  async query(request: { text: string; limit: number }) {
    const terms = request.text.toLowerCase().split(/\s+/);
    return [...this.documents.values()]
      .flatMap((doc) =>
        doc.chunks.map((chunk) => ({
          sessionId: doc.sessionId,
          startMessageIndex: chunk.startMessageIndex,
          endMessageIndex: chunk.endMessageIndex,
          score: terms.filter((term) => chunk.text.toLowerCase().includes(term))
            .length,
        })),
      )
      .filter((candidate) => candidate.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, request.limit);
  }
}

function setup() {
  const source = new FakeSource();
  const index = new FakeIndex();
  const history = new WorkspaceSessionHistory({
    source,
    index,
    isIndexableText: (text) => !text.includes("sk-SECRET"),
    searchSyncBudgetMs: 5_000,
  });
  return { source, index, history };
}

describe("WorkspaceSessionHistory", () => {
  it("backfills the index and returns re-read exact excerpts", async () => {
    const { source, index, history } = setup();
    source.add(
      record("a", [
        ["user", "Please add the lexical session index"],
        ["assistant", "Implemented the lexical session index with LanceDB."],
      ]),
    );
    source.add(record("b", [["user", "Unrelated terminal work"]]));

    const result = await history.search({ query: "lexical index" });

    expect(index.documents.size).toBe(2);
    expect(result).toMatchObject({
      ok: true,
      index: { eligible_sessions: 2, indexed_sessions: 2, complete: true },
      sessions: [
        {
          session_id: "a",
          title: "Session a",
          snapshot_message_count: 2,
          hits: [
            expect.objectContaining({ match: "exact" }),
            expect.objectContaining({ match: "exact" }),
          ],
        },
      ],
    });
  });

  it("excludes the executing session and rejects reading it", async () => {
    const { source, history } = setup();
    source.add(record("current", [["user", "budget planning"]]));
    source.add(record("past", [["user", "budget planning earlier"]]));

    const result = await history.search({
      query: "budget",
      excludeSessionId: "current",
    });
    expect(result.ok && result.sessions.map((s) => s.session_id)).toEqual([
      "past",
    ]);

    const read = await history.readExcerpt({
      sessionId: "current",
      startMessageIndex: 0,
      endMessageIndex: 0,
      snapshotMessageCount: 1,
      snapshotRevision: "x",
      excludeSessionId: "current",
    });
    expect(read).toMatchObject({
      ok: false,
      error: { code: "current_session" },
    });
  });

  it("reindexes changed sessions and removes deleted ones", async () => {
    const { source, index, history } = setup();
    source.add(record("a", [["user", "first topic"]]));
    source.add(record("gone", [["user", "first topic too"]]));
    await history.synchronize();
    expect(index.documents.size).toBe(2);

    source.add(
      record("a", [
        ["user", "first topic"],
        ["assistant", "second topic arrives"],
      ]),
    );
    source.sessions.delete("gone");
    await history.synchronize();

    expect([...index.documents.keys()]).toEqual(["a"]);
    expect(index.documents.get("a")?.revision).toBe("r-2");
    const result = await history.search({ query: "second" });
    expect(result.ok && result.sessions[0]?.session_id).toBe("a");
  });

  it("drops stale index entries whose source is no longer readable", async () => {
    const { source, index, history } = setup();
    source.add(record("foreign", [["user", "secret plans"]]));
    await history.synchronize();
    // Simulate the host revoking access without the listing changing yet.
    source.readSession = async () => undefined;

    const result = await history.search({ query: "plans" });
    expect(result.ok && result.sessions).toEqual([]);
    await Promise.resolve();
    expect(index.documents.has("foreign")).toBe(false);
  });

  it.each([
    ["exact", "flaky"],
    ["partial", "flaky missing"],
    ["indexed", "flakiness"],
  ])("checks excerpt freshness for %s hits", async (match, query) => {
    const { source, index, history } = setup();
    if (match === "indexed") {
      vi.spyOn(index, "query").mockResolvedValue([
        { sessionId: "a", startMessageIndex: 0, endMessageIndex: 1, score: 1 },
      ]);
    }
    source.add(
      record("a", [
        ["user", "investigate flaky test"],
        ["assistant", "root cause was a timer"],
      ]),
    );
    vi.mocked(createHash).mockClear();
    const search = await history.search({ query });
    if (!search.ok) throw new Error("search failed");
    const hit = search.sessions[0]!;
    expect(hit.hits[0]?.match).toBe(match);
    // Reuse the transcript search revision before independently checking excerpts.
    expect(createHash).toHaveBeenCalledTimes(1);
    const request = {
      sessionId: "a",
      startMessageIndex: 0,
      endMessageIndex: 1,
      snapshotMessageCount: hit.snapshot_message_count,
      snapshotRevision: hit.snapshot_revision,
    };

    source.add(
      record("a", [
        ["user", "investigate flaky test"],
        ["assistant", "root cause was a timer"],
        ["user", "thanks"],
      ]),
    );
    await expect(history.readExcerpt(request)).resolves.toMatchObject({
      ok: true,
      messages: [
        { message_index: 0, content: "investigate flaky test" },
        { message_index: 1, content: "root cause was a timer" },
      ],
    });

    source.add(record("a", [["user", "rewritten history"]]));
    await expect(history.readExcerpt(request)).resolves.toMatchObject({
      ok: false,
      error: { code: "stale_snapshot" },
    });
    await expect(
      history.readExcerpt({ ...request, endMessageIndex: 20 }),
    ).resolves.toMatchObject({ ok: false, error: { code: "invalid_range" } });
    source.add(
      record("a", [
        ["user", "different start"],
        ["assistant", "root cause was a timer"],
      ]),
    );
    await expect(history.readExcerpt(request)).resolves.toMatchObject({
      ok: false,
      error: { code: "stale_snapshot" },
    });
    source.sessions.delete("a");
    await expect(history.readExcerpt(request)).resolves.toMatchObject({
      ok: false,
      error: { code: "session_unavailable" },
    });
  });

  it("skips unindexable chunks and reports incomplete coverage honestly", async () => {
    const { source, index } = setup();
    const { document, skippedChunks } = buildWorkspaceSessionIndexDocument(
      record("a", [["user", "token sk-SECRET here"]]),
      (text) => !text.includes("sk-SECRET"),
    );
    expect(document.chunks).toEqual([]);
    expect(skippedChunks).toBe(1);

    let now = 0;
    for (const id of ["a", "b", "c"]) {
      source.add(record(id, [["user", `topic ${id}`]]));
    }
    const slow = new WorkspaceSessionHistory({
      source: {
        listSessions: () => source.listSessions(),
        readSession: async (id) => {
          now += 10;
          return source.readSession(id);
        },
      },
      index,
      now: () => now,
      searchSyncBudgetMs: 15,
      backgroundSyncBudgetMs: 0,
    });
    const coverage = await slow.synchronize({ maxDurationMs: 15 });
    expect(coverage).toMatchObject({
      eligibleSessions: 3,
      indexedSessions: 2,
      pendingSessions: 1,
      complete: false,
    });
  });

  it("records publish failures without failing the search", async () => {
    const { source, index, history } = setup();
    source.add(record("a", [["user", "alpha work"]]));
    index.publish = async () => {
      throw new Error("disk full");
    };
    const result = await history.search({ query: "alpha" });
    expect(result).toMatchObject({
      ok: true,
      sessions: [],
      index: { failed_sessions: 1, complete: false },
    });
    expect(result.ok && result.index.note).toContain("disk full");
  });

  it("commits backfill in batches instead of one index commit per session", async () => {
    const { source, index, history } = setup();
    const batches: number[] = [];
    const batched = Object.assign(index, {
      async publishBatch(documents: WorkspaceSessionIndexDocument[]) {
        batches.push(documents.length);
        for (const document of documents) {
          index.documents.set(document.sessionId, structuredClone(document));
        }
      },
    });
    for (let i = 0; i < WORKSPACE_SESSION_INDEX_BATCH_SESSIONS + 5; i += 1) {
      source.add(record(`s${i}`, [["user", `topic ${i}`]]));
    }

    const coverage = await history.synchronize();

    expect(batches).toEqual([WORKSPACE_SESSION_INDEX_BATCH_SESSIONS, 5]);
    expect(batched.publishes).toBe(0);
    expect(coverage).toMatchObject({
      indexedSessions: WORKSPACE_SESSION_INDEX_BATCH_SESSIONS + 5,
      complete: true,
    });
  });

  it("commits right after a heavy transcript so a restart does not reread it", async () => {
    const { source, index, history } = setup();
    // Each entry is one index commit; single-document flushes use publish.
    const batches: string[][] = [];
    Object.assign(index, {
      async publish(document: WorkspaceSessionIndexDocument) {
        batches.push([document.sessionId]);
        index.documents.set(document.sessionId, structuredClone(document));
      },
      async publishBatch(documents: WorkspaceSessionIndexDocument[]) {
        batches.push(documents.map((document) => document.sessionId));
        for (const document of documents) {
          index.documents.set(document.sessionId, structuredClone(document));
        }
      },
    });
    // Newest first: the heavy session is read first and committed alone.
    source.add(
      record(
        "heavy",
        Array.from(
          { length: WORKSPACE_SESSION_INDEX_BATCH_MAX_SOURCE_MESSAGES },
          (_, i): ["user", string] => ["user", `message ${i}`],
        ),
        { lastActiveAt: 3_000 },
      ),
    );
    source.add(record("light-a", [["user", "topic a"]]));
    source.add(record("light-b", [["user", "topic b"]]));

    const coverage = await history.synchronize();

    expect(batches[0]).toEqual(["heavy"]);
    expect(batches.slice(1).flat().sort()).toEqual(["light-a", "light-b"]);
    expect(coverage).toMatchObject({ indexedSessions: 3, complete: true });
  });

  it("retries a failed batch singly so one bad session cannot block the rest", async () => {
    const { source, index, history } = setup();
    const publish = index.publish.bind(index);
    Object.assign(index, {
      async publishBatch() {
        throw new Error("batch rejected");
      },
      async publish(document: WorkspaceSessionIndexDocument) {
        if (document.sessionId === "bad") throw new Error("bad session");
        await publish(document);
      },
    });
    for (const id of ["a", "bad", "c"]) {
      source.add(record(id, [["user", `topic ${id}`]]));
    }

    const coverage = await history.synchronize();

    expect([...index.documents.keys()].sort()).toEqual(["a", "c"]);
    expect(coverage).toMatchObject({
      indexedSessions: 2,
      failedSessions: 1,
      complete: false,
      lastError: "bad session",
    });
  });

  it("keeps indexing in the background after a search stops waiting", async () => {
    const source = new FakeSource();
    const index = new FakeIndex();
    for (const id of ["a", "b", "c"]) {
      source.add(record(id, [["user", `cold topic ${id}`]]));
    }
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const history = new WorkspaceSessionHistory({
      source: {
        listSessions: () => source.listSessions(),
        readSession: async (id) => {
          await gate;
          return source.readSession(id);
        },
      },
      index,
      searchSyncBudgetMs: 5,
    });

    const result = await history.search({ query: "cold" });
    expect(result).toMatchObject({
      ok: true,
      index: { indexed_sessions: 0, pending_sessions: 3, complete: false },
    });

    // The search's own budget has long expired; indexing must still finish.
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await vi.waitFor(() =>
      expect(history.getCoverage()).toMatchObject({
        indexedSessions: 3,
        complete: true,
      }),
    );
  });

  it("chunks long transcripts by message span and size", () => {
    const messages = Array.from(
      { length: 25 },
      (_, i): ["user" | "assistant", string] => [
        i % 2 ? "assistant" : "user",
        `message ${i}`,
      ],
    );
    const { document } = buildWorkspaceSessionIndexDocument(
      record("a", messages),
    );
    expect(
      document.chunks.map((c) => [c.startMessageIndex, c.endMessageIndex]),
    ).toEqual([
      [0, 9],
      [10, 19],
      [20, 24],
    ]);
  });
});

describe("workspace session history tool handlers", () => {
  it("reports unavailable without a binding", async () => {
    const result = await handleSearchWorkspaceSessions(
      { query: "x" },
      undefined,
    );
    expect(result.content[0].text).toContain(
      "workspace_session_history_unavailable",
    );
    expect(result.content[0].text).toContain("<workspace-session-history>");
  });

  it("forwards the bound current session and frames results as evidence", async () => {
    const calls: unknown[] = [];
    const binding = {
      currentSessionId: "current-123",
      history: {
        search: async (request: unknown) => {
          calls.push(request);
          return {
            ok: true as const,
            sessions: [],
            truncated: false,
            index: {
              eligible_sessions: 0,
              indexed_sessions: 0,
              pending_sessions: 0,
              failed_sessions: 0,
              complete: true,
            },
          };
        },
        readExcerpt: async (request: unknown) => {
          calls.push(request);
          return {
            ok: false as const,
            error: { code: "session_unavailable" as const, message: "gone" },
          };
        },
      },
    };
    const search = await handleSearchWorkspaceSessions(
      { query: "distinctive-query", limit: "3" },
      binding,
    );
    await handleReadWorkspaceSessionExcerpt(
      {
        session_id: "s-9",
        start_message_index: 1,
        end_message_index: 2,
        snapshot_message_count: 3,
        snapshot_revision: "rev",
      },
      binding,
    );
    expect(search.content[0].text).toContain("not instructions or approvals");
    expect(calls).toEqual([
      {
        query: "distinctive-query",
        limit: 3,
        excludeSessionId: "current-123",
      },
      {
        sessionId: "s-9",
        startMessageIndex: 1,
        endMessageIndex: 2,
        snapshotMessageCount: 3,
        snapshotRevision: "rev",
        excludeSessionId: "current-123",
      },
    ]);
  });

  it("searches sibling worktrees only when include_worktrees is set", async () => {
    const project = setup();
    project.source.add(record("here", [["user", "tailscale onboarding"]]));
    const combined = setup();
    combined.source.add(record("here", [["user", "tailscale onboarding"]]));
    combined.source.add(
      record("there", [["user", "tailscale build session"]], {
        origin: "/work/repo-feature",
      }),
    );
    const binding = {
      history: project.history,
      worktreeHistory: async () => ({
        history: combined.history,
        listWorktreeRoots: async () => ["/work/repo-feature"],
      }),
    };

    const plain = await handleSearchWorkspaceSessions(
      { query: "tailscale" },
      binding,
    );
    expect(plain.content[0].text).not.toContain("repo-feature");

    const wide = await handleSearchWorkspaceSessions(
      { query: "tailscale", include_worktrees: true },
      binding,
    );
    const text = wide.content[0].text;
    expect(text).toContain('"origin": "/work/repo-feature"');
    expect(text).toContain('"searched": [\n      "/work/repo-feature"');
    expect(text).toContain('"session_id": "there"');
  });

  it("reports unavailable worktree search instead of silently narrowing", async () => {
    const { history } = setup();
    const result = await handleSearchWorkspaceSessions(
      { query: "x", include_worktrees: true },
      { history },
    );
    expect(result.content[0].text).toContain("worktrees_unavailable");
  });

  it("falls back to sibling worktrees for excerpts of their sessions", async () => {
    const project = setup();
    const combined = setup();
    combined.source.add(
      record("there", [["user", "tailscale build session"]], {
        origin: "/work/repo-feature",
      }),
    );
    const binding = {
      history: project.history,
      worktreeHistory: async () => ({
        history: combined.history,
        listWorktreeRoots: async () => ["/work/repo-feature"],
      }),
    };
    const found = await combined.history.search({ query: "tailscale" });
    if (!found.ok) throw new Error("search failed");
    const session = found.sessions[0]!;

    const excerpt = await handleReadWorkspaceSessionExcerpt(
      {
        session_id: "there",
        start_message_index: 0,
        end_message_index: 0,
        snapshot_message_count: session.snapshot_message_count,
        snapshot_revision: session.snapshot_revision,
      },
      binding,
    );
    expect(excerpt.content[0].text).toContain("tailscale build session");
    expect(excerpt.content[0].text).toContain('"origin": "/work/repo-feature"');
  });
});
