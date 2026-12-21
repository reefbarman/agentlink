import { FileAgentStateRepository } from "./fileStateRepository.js";
import type {
  AgentPrincipal,
  AgentSessionRecord,
  DurableToolInteractionRecord,
} from "@agentlink/core";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const principal = { tenantId: "tenant-a", subjectId: "subject-a" };
const otherSubject = { ...principal, subjectId: "subject-b" };
const otherTenant = { ...principal, tenantId: "tenant-b" };

function session(
  sessionId: string,
  owner = principal,
  text = sessionId,
): AgentSessionRecord {
  return {
    schemaVersion: 1,
    principal: owner,
    sessionId,
    createdAt: 1,
    updatedAt: 1,
    messages: [{ role: "user", content: text }],
    runState: { phase: "idle" },
  };
}

interface ApprovalScope {
  principal: AgentPrincipal;
  sessionId: string;
  interactionId: string;
}

function approval(
  scope: ApprovalScope,
  fencingToken: string,
): DurableToolInteractionRecord {
  const turnId = `turn-${scope.sessionId}`;
  return {
    ...scope,
    schemaVersion: 1,
    state: "pending",
    turnId,
    expectedSessionRevision: "1",
    createdAt: 2,
    request: {
      interactionId: scope.interactionId,
      kind: "tool_authorization",
      summary: `Approve update for ${scope.sessionId}`,
      toolCallId: "call-a",
      toolName: "update",
      effect: "write",
    },
    continuation: {
      prepared: {
        request: {
          principal: scope.principal,
          sessionId: scope.sessionId,
          input: { text: "update", attachments: undefined },
          model: undefined,
        },
        turnId,
        history: [],
        sessionModel: undefined,
        runtimeDefaultModel: undefined,
        systemPrompt: "test",
        maxOutputTokens: 1,
        reasoningEffort: undefined,
        limits: undefined,
        sessionRevision: "1",
        turnFencingToken: fencingToken,
      },
      iterationMessages: [],
      pendingToolCalls: [],
      reservedToolCalls: [],
      authorizedToolCallIds: [],
      model: {
        model: { providerId: "fixture", modelId: "fixture-model" },
        source: "runtime",
      },
      execution: {
        limits: {
          maxModelCalls: 0,
          maxToolCalls: 0,
          maxElapsedMs: 0,
          maxToolResultBytes: 0,
        },
        modelCalls: 0,
        toolCalls: 0,
        elapsedMs: 0,
        toolResultBytes: 0,
      },
      nextSequence: 1,
    },
  };
}

async function createApproval(
  repository: FileAgentStateRepository,
  scope: ApprovalScope,
  fencingToken: string,
) {
  const record = approval(scope, fencingToken);
  await expect(
    repository.createInteraction({
      record,
      expectedSessionRevision: record.expectedSessionRevision,
      fencingToken,
    }),
  ).resolves.toEqual({
    ok: true,
    interactionRevision: "1",
    sessionRevision: "2",
  });
  return record;
}

function response(
  scope: ApprovalScope,
  fencingToken: string,
  consumedAt: number,
) {
  return {
    ...scope,
    expectedInteractionRevision: "1",
    expectedSessionRevision: "2",
    fencingToken,
    responseId: `response-${scope.sessionId}`,
    decision: "allow" as const,
    consumedAt,
  };
}

async function shardSizes(directory: string) {
  const sizes: number[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const child = path.join(directory, entry.name);
    for (const file of await fs.readdir(child, { withFileTypes: true })) {
      if (file.isFile() && /^[a-f0-9]{64}\.json$/.test(file.name)) {
        sizes.push((await fs.stat(path.join(child, file.name))).size);
      }
    }
  }
  return sizes;
}

describe("per-session file agent state", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "node-host-shards-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it("migrates shared sessions, pending approvals, replay tombstones, and fences", async () => {
    let now = 100;
    const options = { directory, now: () => now };
    const legacy = new FileAgentStateRepository(options);
    const pending = {
      principal,
      sessionId: "pending-session",
      interactionId: "pending-approval",
    };
    const consumed = {
      principal,
      sessionId: "consumed-session",
      interactionId: "consumed-approval",
    };
    const pendingSession = session(pending.sessionId);
    await expect(
      legacy.createSession({ record: pendingSession }),
    ).resolves.toEqual({
      ok: true,
      revision: "1",
    });
    const leaseRequest = {
      principal,
      sessionId: pending.sessionId,
      turnId: `turn-${pending.sessionId}`,
      ownerId: "legacy-owner",
      ttlMs: 10,
    };
    const active = await legacy.acquireTurnLease(leaseRequest);
    if (!active.ok) throw new Error("Expected a legacy lease");
    const { lease } = active;
    const pendingRecord = await createApproval(
      legacy,
      pending,
      lease.fencingToken,
    );

    await expect(
      legacy.createSession({ record: session(consumed.sessionId) }),
    ).resolves.toEqual({ ok: true, revision: "1" });
    await createApproval(legacy, consumed, "1");
    const consumedResponse = response(consumed, "1", now);
    await expect(legacy.consumeInteraction(consumedResponse)).resolves.toEqual({
      ok: true,
      sessionRevision: "3",
    });

    const statePath = path.join(directory, "agent-state.json");
    expect(JSON.parse(await fs.readFile(statePath, "utf8"))).toMatchObject({
      schemaVersion: 2,
    });

    const sharded = new FileAgentStateRepository({
      ...options,
      perSession: true,
    });
    await expect(sharded.readSession(pending)).resolves.toMatchObject({
      ok: true,
      revision: "2",
      fencingToken: lease.fencingToken,
      record: {
        messages: pendingSession.messages,
        pendingInteractionId: pending.interactionId,
        runState: { phase: "suspended", interactionId: pending.interactionId },
      },
    });
    await expect(sharded.readInteraction(pending)).resolves.toMatchObject({
      ok: true,
      sessionRevision: "2",
      interactionRevision: "1",
      record: {
        request: pendingRecord.request,
        continuation: {
          prepared: {
            turnId: lease.turnId,
            turnFencingToken: lease.fencingToken,
          },
        },
      },
    });
    await expect(sharded.readSession(consumed)).resolves.toMatchObject({
      ok: true,
      revision: "3",
      record: {
        runState: {
          phase: "resuming",
          responseId: consumedResponse.responseId,
        },
      },
    });
    await expect(sharded.consumeInteraction(consumedResponse)).resolves.toEqual(
      {
        ok: false,
        reason: "consumed",
      },
    );
    await expect(sharded.validateTurnLease(lease)).resolves.toEqual({
      ok: true,
      expiresAt: lease.expiresAt,
    });
    await expect(
      sharded.saveSession({ record: pendingSession, expectedRevision: "2" }),
    ).resolves.toMatchObject({
      ok: false,
      reason: "stale_fence",
      currentFencingToken: lease.fencingToken,
    });

    const marker = await fs.readFile(statePath, "utf8");
    expect(JSON.parse(marker)).toMatchObject({ schemaVersion: 3 });
    expect(marker).not.toContain(pendingRecord.request.summary);
    await expect(legacy.readSession(pending)).rejects.toThrow();

    now = lease.expiresAt;
    const restarted = new FileAgentStateRepository({
      ...options,
      perSession: true,
    });
    const takeover = await restarted.acquireTurnLease({
      ...leaseRequest,
      ownerId: "new-owner",
    });
    if (!takeover.ok) throw new Error("Expected a takeover lease");
    expect(BigInt(takeover.lease.fencingToken)).toBeGreaterThan(
      BigInt(lease.fencingToken),
    );
    const pendingResponse = response(pending, takeover.lease.fencingToken, now);
    await expect(
      restarted.consumeInteraction(pendingResponse),
    ).resolves.toEqual({
      ok: true,
      sessionRevision: "3",
    });
    await expect(sharded.consumeInteraction(pendingResponse)).resolves.toEqual({
      ok: false,
      reason: "consumed",
    });
  });

  it("preserves independent concurrent writes and serializes same-session CAS", async () => {
    const first = new FileAgentStateRepository({ directory, perSession: true });
    const second = new FileAgentStateRepository({
      directory,
      perSession: true,
    });
    const a = session("session-a");
    const b = session("session-b");
    await expect(
      Promise.all([
        first.createSession({ record: a }),
        second.createSession({ record: b }),
      ]),
    ).resolves.toEqual([
      { ok: true, revision: "1" },
      { ok: true, revision: "1" },
    ]);

    const updatedA = { ...a, updatedAt: 2 };
    const updatedB = { ...b, updatedAt: 3 };
    await expect(
      Promise.all([
        second.saveSession({ record: updatedA, expectedRevision: "1" }),
        first.saveSession({ record: updatedB, expectedRevision: "1" }),
      ]),
    ).resolves.toEqual([
      { ok: true, revision: "2" },
      { ok: true, revision: "2" },
    ]);

    const contenders = [
      { ...a, updatedAt: 4 },
      { ...a, updatedAt: 5 },
    ] as const;
    const race = await Promise.all([
      first.saveSession({ record: contenders[0], expectedRevision: "2" }),
      second.saveSession({ record: contenders[1], expectedRevision: "2" }),
    ]);
    expect(race).toEqual(
      expect.arrayContaining([
        { ok: true, revision: "3" },
        { ok: false, reason: "revision_conflict", currentRevision: "3" },
      ]),
    );
    const restarted = new FileAgentStateRepository({
      directory,
      perSession: true,
    });
    await expect(restarted.readSession(a)).resolves.toEqual({
      ok: true,
      revision: "3",
      record: contenders[race.findIndex((outcome) => outcome.ok)],
    });
    await expect(restarted.readSession(b)).resolves.toEqual({
      ok: true,
      revision: "2",
      record: updatedB,
    });
  });

  it("caps each snapshot and reports the largest committed snapshot, not the aggregate", async () => {
    const maxBytes = 4_096;
    const options = {
      directory,
      perSession: true,
      maxStateBytes: maxBytes,
    } as const;
    const repository = new FileAgentStateRepository(options);
    const larger = session("large", principal, "é".repeat(1_500));
    const smaller = session("small", principal, "x".repeat(2_500));
    await expect(repository.createSession({ record: larger })).resolves.toEqual(
      {
        ok: true,
        revision: "1",
      },
    );
    await expect(
      repository.createSession({ record: smaller }),
    ).resolves.toEqual({
      ok: true,
      revision: "1",
    });

    const sizes = await shardSizes(directory);
    expect(sizes).toHaveLength(2);
    expect(sizes.reduce((total, size) => total + size, 0)).toBeGreaterThan(
      maxBytes,
    );
    const bytes = Math.max(...sizes);
    expect(bytes).toBeLessThan(maxBytes);
    // Disk space is independent of the snapshot cap and can change during a test run.
    const disk = { ...(await fs.statfs(directory)), bsize: 4_096, bavail: 128 };
    vi.spyOn(fs, "statfs").mockResolvedValue(disk);
    const usage = {
      bytes,
      maxBytes,
      perSession: true,
      availableBytes: disk.bavail * disk.bsize,
    };
    await expect(repository.stateUsage()).resolves.toMatchObject(usage);

    await expect(
      repository.saveSession({
        record: session(larger.sessionId, principal, "x".repeat(maxBytes + 1)),
        expectedRevision: "1",
      }),
    ).rejects.toMatchObject({ code: "state_too_large" });
    const restarted = new FileAgentStateRepository(options);
    await expect(restarted.readSession(larger)).resolves.toEqual({
      ok: true,
      revision: "1",
      record: larger,
    });
    await expect(restarted.stateUsage()).resolves.toMatchObject(usage);
  });

  it("lists after a restart without reading full transcripts", async () => {
    const options = { directory, perSession: true };
    const writer = new FileAgentStateRepository(options);
    await writer.createSession({
      record: session("large", principal, "x".repeat(65536)),
    });
    const read = vi.spyOn(fs, "readFile");
    const reader = new FileAgentStateRepository(options);
    expect(await reader.listSessions({ principal })).toMatchObject([
      { sessionId: "large", revision: "1" },
    ]);
    expect(
      read.mock.calls.some(([file]) =>
        /[a-f0-9]{64}\.json$/.test(String(file)),
      ),
    ).toBe(false);
  });

  it("refreshes a warm session index across instances and preserves deletes across restarts", async () => {
    const options = { directory, perSession: true } as const;
    const writer = new FileAgentStateRepository(options);
    const keep = session("keep");
    const remove = { ...session("remove"), updatedAt: 2 };
    await expect(writer.createSession({ record: keep })).resolves.toEqual({
      ok: true,
      revision: "1",
    });
    const observer = new FileAgentStateRepository(options);
    const listing = async (repository: FileAgentStateRepository) =>
      (await repository.listSessions({ principal })).map(
        ({ sessionId, revision }) => [sessionId, revision],
      );
    await expect(listing(observer)).resolves.toEqual([["keep", "1"]]);

    await expect(writer.createSession({ record: remove })).resolves.toEqual({
      ok: true,
      revision: "1",
    });
    await expect(listing(observer)).resolves.toEqual([
      ["remove", "1"],
      ["keep", "1"],
    ]);
    await expect(
      writer.saveSession({
        record: { ...keep, updatedAt: 3 },
        expectedRevision: "1",
      }),
    ).resolves.toEqual({ ok: true, revision: "2" });
    await expect(listing(observer)).resolves.toEqual([
      ["keep", "2"],
      ["remove", "1"],
    ]);

    await expect(
      observer.deleteSession({ ...remove, expectedRevision: "1" }),
    ).resolves.toEqual({ ok: true });
    await expect(listing(writer)).resolves.toEqual([["keep", "2"]]);
    const restarted = new FileAgentStateRepository(options);
    await expect(listing(restarted)).resolves.toEqual([["keep", "2"]]);
    await expect(restarted.readSession(remove)).resolves.toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  it("isolates colliding session and approval IDs by tenant and subject", async () => {
    const now = 100;
    const options = { directory, perSession: true, now: () => now } as const;
    const repository = new FileAgentStateRepository(options);
    const sessionId = "shared-id";
    const interactionId = "shared-approval";
    const records = [
      session(sessionId, principal, "first owner's transcript"),
      session(sessionId, otherSubject, "other subject's transcript"),
      session(sessionId, otherTenant, "other tenant's transcript"),
    ];
    for (const record of records) {
      await expect(repository.createSession({ record })).resolves.toEqual({
        ok: true,
        revision: "1",
      });
      await createApproval(
        repository,
        { principal: record.principal, sessionId, interactionId },
        "1",
      );
    }

    const ownerScope = { principal, sessionId, interactionId };
    await expect(
      repository.consumeInteraction(response(ownerScope, "1", now)),
    ).resolves.toEqual({
      ok: true,
      sessionRevision: "3",
    });
    const restarted = new FileAgentStateRepository(options);
    await expect(
      restarted.deleteSession({
        ...ownerScope,
        expectedRevision: "3",
        fencingToken: "1",
      }),
    ).resolves.toEqual({ ok: true });
    await expect(restarted.listSessions({ principal })).resolves.toEqual([]);
    await expect(restarted.readInteraction(ownerScope)).resolves.toEqual({
      ok: false,
      reason: "not_found",
    });

    for (const record of records.slice(1)) {
      const scope = { principal: record.principal, sessionId, interactionId };
      await expect(restarted.readSession(scope)).resolves.toMatchObject({
        ok: true,
        revision: "2",
        record: { principal: record.principal, messages: record.messages },
      });
      const summaries = await restarted.listSessions({
        principal: record.principal,
      });
      expect(summaries).toHaveLength(1);
      expect(summaries[0]).toMatchObject({
        principal: record.principal,
        sessionId,
      });
      await expect(restarted.readInteraction(scope)).resolves.toMatchObject({
        ok: true,
        interactionRevision: "1",
        sessionRevision: "2",
        record: { principal: record.principal, state: "pending" },
      });
    }
  });
});
