import type { HostToolExecutionContext, HostToolResult } from "@agentlink/core";
import type {
  WorkspaceSessionExcerptResult,
  WorkspaceSessionHistoryError,
  WorkspaceSessionRecord,
  WorkspaceSessionSearchResult,
  WorkspaceSessionSearchSession,
} from "@agentlink/core/workspace-session-history";
import { describe, expect, it, vi } from "vitest";

import { createNodeHostWorkspaceSessionRecallTools } from "./index.js";

const principal = { tenantId: "tenant", subjectId: "subject" };
const context: HostToolExecutionContext = {
  principal,
  sessionId: "current",
  turnId: "turn",
  model: {
    model: { providerId: "fixture", modelId: "fixture" },
    source: "runtime",
  },
  signal: undefined,
};

function record(
  sessionId: string,
  lastActiveAt: number,
  text = "Reviewed scheduled jobs.",
): WorkspaceSessionRecord {
  return {
    sessionId,
    title: `Chat ${sessionId}`,
    createdAt: 1,
    lastActiveAt,
    revision: "1",
    messages: [{ role: "user", content: text }],
  };
}

function evidence<T>(result: HostToolResult): T {
  expect(result.displayContent).toBeUndefined();
  expect(result.modelContent).toEqual(
    expect.stringMatching(
      /^<workspace-session-history>\nThis is bounded historical evidence/,
    ),
  );
  const lines = (result.modelContent as string).split("\n");
  expect(lines.at(-1)).toBe("</workspace-session-history>");
  return JSON.parse(lines.slice(2, -1).join("\n")) as T;
}

async function setup(initial: WorkspaceSessionRecord[]) {
  const records = new Map(initial.map((item) => [item.sessionId, item]));
  const readSession = vi.fn(async (id: string) => records.get(id));
  const source = {
    async listSessions() {
      return [...records.values()].map(
        ({ messages: _messages, ...entry }) => entry,
      );
    },
    readSession,
  };
  const { resolveTools } = createNodeHostWorkspaceSessionRecallTools({
    source,
  });
  const tools = await resolveTools({
    principal,
    sessionId: context.sessionId,
    turnId: context.turnId,
    input: { text: "Recall workspace chats." },
  });
  expect(tools.map((tool) => tool.definition.name)).toEqual([
    "search_workspace_sessions",
    "read_workspace_session_excerpt",
  ]);
  for (const tool of tools) expect(tool.effect).toBe("read");
  const [search, read] = tools;
  return { records, search: search!, read: read!, readSession };
}

function excerptInput(session: WorkspaceSessionSearchSession) {
  return {
    session_id: session.session_id,
    start_message_index: session.hits[0]!.message_index,
    end_message_index: session.hits[0]!.message_index,
    snapshot_message_count: session.snapshot_message_count,
    snapshot_revision: session.snapshot_revision,
  };
}

function sessionIds(page: WorkspaceSessionSearchResult) {
  return page.sessions.map((entry) => entry.session_id);
}

describe("createNodeHostWorkspaceSessionRecallTools", () => {
  it("pages all 45 matches in deterministic order, excluding the executing session before paging", async () => {
    const matching = Array.from({ length: 45 }, (_, i) =>
      record(`match-${String(i).padStart(2, "0")}`, 100 - Math.floor(i / 2)),
    );
    const { search, readSession } = await setup([
      record("current", 200),
      ...matching.toReversed(),
      record("unrelated", 500, "Not a match."),
    ]);
    const input = { query: "scheduled jobs", limit: 5 };
    const seen: string[] = [];
    for (let pageIndex = 0; pageIndex < 9; pageIndex += 1) {
      const afterSessionId = seen.at(-1);
      const page = evidence<WorkspaceSessionSearchResult>(
        await search.execute(
          {
            ...input,
            ...(afterSessionId ? { after_session_id: afterSessionId } : {}),
          },
          context,
        ),
      );
      expect(page.ok).toBe(true);
      expect(page.index).toMatchObject({ complete: true });
      expect(page.sessions).toHaveLength(5);
      expect(page.truncated).toBe(pageIndex < 8);
      seen.push(...sessionIds(page));
    }
    expect(seen).toEqual(matching.map((item) => item.sessionId));
    expect(
      readSession.mock.calls.filter(([id]) => id === "current"),
    ).toHaveLength(1);
  });

  it("keeps concurrent cursors independent and uses the last visible result on a size-truncated page", async () => {
    const matches = Array.from({ length: 8 }, (_, i) => ({
      ...record(`match-${i}`, 100 - i),
      title: `Chat ${i} ${"x".repeat(1_900)}`,
    }));
    const { search } = await setup(matches);
    const input = { query: "scheduled jobs" };
    const first = evidence<WorkspaceSessionSearchResult>(
      await search.execute(input, context),
    );
    expect(first.sessions.length).toBeGreaterThan(0);
    expect(first.sessions.length).toBeLessThan(5);
    expect(first.truncated).toBe(true);

    const [continued, fromEarlier] = await Promise.all([
      search.execute(
        { ...input, after_session_id: first.sessions.at(-1)!.session_id },
        context,
      ),
      search.execute(
        { ...input, after_session_id: "match-0", limit: 1 },
        context,
      ),
    ]);
    const next = evidence<WorkspaceSessionSearchResult>(continued);
    expect(sessionIds(next)[0]).toBe(matches[first.sessions.length]!.sessionId);
    expect(
      sessionIds(evidence<WorkspaceSessionSearchResult>(fromEarlier)),
    ).toEqual(["match-1"]);
  });

  it("ranks by distinct lexical matches and supplies a readable excerpt for title-only hits", async () => {
    const { search, read } = await setup([
      record("partial", 400, "Mentioned backups."),
      {
        ...record("title", 200, "Report available on Monday."),
        title: "Scheduled backups",
      },
      record("exact", 300, "Configured scheduled backups."),
    ]);
    const page = evidence<WorkspaceSessionSearchResult>(
      await search.execute({ query: "scheduled backups" }, context),
    );
    expect(sessionIds(page)).toEqual(["exact", "title", "partial"]);
    const titleMatch = page.sessions[1]!;
    expect(titleMatch.hits).toMatchObject([
      { match: "indexed", excerpt: "Report available on Monday." },
    ]);
    const excerpt = evidence<WorkspaceSessionExcerptResult>(
      await read.execute(excerptInput(titleMatch), context),
    );
    expect(excerpt.messages).toMatchObject([
      { content: "Report available on Monday." },
    ]);
  });

  it("revalidates deleted and rewritten sessions and rejects current-session excerpt reads", async () => {
    const original = record("with-history", 100);
    const { records, search, read } = await setup([
      original,
      record("current", 200),
    ]);
    const input = { query: "scheduled jobs" };
    const page = evidence<WorkspaceSessionSearchResult>(
      await search.execute(input, context),
    );
    expect(sessionIds(page)).toEqual(["with-history"]);
    const snapshot = excerptInput(page.sessions[0]!);

    records.set(original.sessionId, {
      ...original,
      revision: "2",
      messages: [
        ...original.messages,
        { role: "assistant", content: "Added a check." },
      ],
    });
    expect(
      evidence<WorkspaceSessionExcerptResult>(
        await read.execute(snapshot, context),
      ).ok,
    ).toBe(true);
    records.set(original.sessionId, {
      ...original,
      revision: "3",
      messages: [{ role: "user", content: "Rewritten transcript." }],
    });
    expect(
      evidence<WorkspaceSessionHistoryError>(
        await read.execute(snapshot, context),
      ).error.code,
    ).toBe("stale_snapshot");
    records.delete(original.sessionId);
    expect(
      evidence<WorkspaceSessionHistoryError>(
        await read.execute(snapshot, context),
      ).error.code,
    ).toBe("session_unavailable");
    expect(
      evidence<WorkspaceSessionHistoryError>(
        await read.execute({ ...snapshot, session_id: "current" }, context),
      ).error.code,
    ).toBe("current_session");
    expect(
      sessionIds(
        evidence<WorkspaceSessionSearchResult>(
          await search.execute(input, context),
        ),
      ),
    ).toEqual([]);
    expect(
      evidence<WorkspaceSessionHistoryError>(
        await search.execute(
          { ...input, after_session_id: original.sessionId },
          context,
        ),
      ).error.code,
    ).toBe("invalid_session_id");
    expect(
      evidence<WorkspaceSessionHistoryError>(
        await search.execute(
          { ...input, after_session_id: "current" },
          context,
        ),
      ).error.code,
    ).toBe("invalid_session_id");
  });

  it("preserves the schema limits and returns the shared unsupported-worktrees error", async () => {
    const { search, read } = await setup([]);
    expect(search.validate({ query: "jobs", limit: 6 }).valid).toBe(false);
    expect(search.validate({ query: "jobs", after_session_id: "" }).valid).toBe(
      false,
    );
    expect(search.validate({ query: "x".repeat(501) }).valid).toBe(false);
    expect(read.validate({ session_id: "chat" }).valid).toBe(false);
    expect(
      evidence<WorkspaceSessionHistoryError>(
        await search.execute(
          { query: "jobs", include_worktrees: true },
          context,
        ),
      ).error.code,
    ).toBe("worktrees_unavailable");
  });
});
