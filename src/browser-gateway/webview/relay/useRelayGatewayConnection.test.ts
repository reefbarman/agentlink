import { describe, expect, it, vi } from "vitest";

import {
  BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
  type BrowserGatewayDetailHandle,
  type BrowserGatewayOwnerCheckpoint,
  type BrowserGatewayOwnerEvent,
  type BrowserGatewayOwnerEventKind,
  type BrowserGatewayOwnerEventPayload,
} from "../../dataPlane/protocol";
import type { GatewaySnapshot } from "../BrowserGatewayApp";
import type { RelayCatalogOwner } from "./RelayOwnerStore";
import { RelaySnapshotProjector } from "./relaySnapshotProjection";
import {
  commitRelayCheckpoint,
  createRelaySourceEventPaintMarker,
  createRelaySourceEventPaintQueue,
  parseRelaySessionDetail,
  queueAcceptedRelaySourceEventPaint,
  type RelayGatewayConnectionOptions,
  type RelaySourceEventPaintMarker,
  type RelaySourceEventPaintMeasurement,
} from "./useRelayGatewayConnection";

const identity = {
  helperGenerationId: "helper-1",
  ownerId: "owner-1",
  ownerGenerationId: "generation-1",
};

function checkpoint(
  handle: BrowserGatewayDetailHandle,
): BrowserGatewayOwnerCheckpoint {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    ...identity,
    checkpointId: "checkpoint-1",
    checkpointSequence: 1,
    emittedAt: 1,
    foreground: {
      sessionId: "session-1",
      title: "Session",
      mode: "code",
      model: "model-1",
      status: "idle",
      streaming: false,
    },
    catalog: {
      projects: [
        {
          projectId: "project-1",
          displayName: "Project",
          availability: "available",
        },
      ],
      sessions: [
        {
          sessionId: "session-1",
          projectId: "project-1",
          title: "Session",
          mode: "code",
          model: "model-1",
          messageCount: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      defaultProjectId: "project-1",
      foregroundSessionId: "session-1",
    },
    transcript: { messages: [], earlierCursor: null, hasEarlier: false },
    ui: {
      interaction: {
        requestId: "approval-1",
        kind: "approval",
        state: "pending",
        summary: "Approval required",
        detailHandle: handle,
      },
      queue: [],
      todos: [],
      operations: [],
    },
    background: [],
    fleet: [],
    diffs: [],
    repository: null,
    theme: { revision: "theme-1", colorScheme: "dark", variables: [] },
    modelCatalogRevision: "models-1",
    capabilities: [],
  };
}

function sourceEvent(
  kind: BrowserGatewayOwnerEventKind,
  payload: BrowserGatewayOwnerEventPayload,
  eventId = `event-${kind}`,
): BrowserGatewayOwnerEvent {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    ...identity,
    ownerSequence: 2,
    eventId,
    kind,
    emittedAt: 123,
    payload,
  };
}

function owner(ownerId = identity.ownerId): RelayCatalogOwner {
  return {
    ownerId,
    ownerGenerationId: identity.ownerGenerationId,
    ownerKind: "vscode",
    displayName: ownerId,
    instanceId: ownerId === identity.ownerId ? "instance-1" : "instance-2",
    scope: {
      kind: "workspace",
      workspaceId: ownerId,
      displayName: ownerId,
    },
    status: "connected",
    capabilities: [],
    lastHeartbeatAt: 1,
  };
}

function createHarness(payload: unknown) {
  const content = new TextEncoder().encode(JSON.stringify(payload));
  const handle: BrowserGatewayDetailHandle = {
    ...identity,
    handleId: "interaction-1",
    kind: "interaction",
    byteLength: content.byteLength,
    expiresAt: Date.now() + 60_000,
    mediaType: "application/json; charset=utf-8",
  };
  const commits: GatewaySnapshot[] = [];
  const latest = {
    current: {
      enabled: true,
      selectedTabId: "instance-1",
      selectedTabGeneration: 1,
      commitSnapshot: vi.fn(
        (
          snapshot: GatewaySnapshot,
          _tabId: string,
          _generation: number,
          _sourceEventPaint?: RelaySourceEventPaintMarker,
        ) => {
          commits.push(snapshot);
          return true;
        },
      ),
      setStatus: vi.fn(),
    } satisfies RelayGatewayConnectionOptions,
  };
  const catalog = { current: [owner()] as readonly RelayCatalogOwner[] };
  return { catalog, commits, content, handle, latest };
}

describe("parseRelaySessionDetail", () => {
  const request = {
    instanceId: "instance-1",
    controllerEpoch: "controller-1",
    tabId: "tab-2",
    sessionId: "session-2",
  };
  const detail = {
    selection: {
      controllerEpoch: request.controllerEpoch,
      tabId: request.tabId,
      sessionId: request.sessionId,
    },
    session: { sessionId: request.sessionId },
    ui: {
      approval: null,
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    },
    revertRecoveryState: null,
  };

  it("parses identity-bound detached session detail", () => {
    expect(
      parseRelaySessionDetail(
        new TextEncoder().encode(JSON.stringify(detail)),
        request,
      ),
    ).toEqual(detail);
  });

  it("rejects malformed JSON and incomplete detached detail", () => {
    expect(() =>
      parseRelaySessionDetail(new TextEncoder().encode("{"), request),
    ).toThrow("relay_session_detail_json_invalid");
    expect(() =>
      parseRelaySessionDetail(
        new TextEncoder().encode(
          JSON.stringify({ selection: detail.selection }),
        ),
        request,
      ),
    ).toThrow("relay_session_detail_payload_invalid");
  });

  it.each([
    ["controller epoch", { controllerEpoch: "controller-stale" }],
    ["tab", { tabId: "tab-stale" }],
    ["selection session", { sessionId: "session-stale" }],
  ])("rejects a mismatched %s", (_label, selection) => {
    expect(() =>
      parseRelaySessionDetail(
        new TextEncoder().encode(
          JSON.stringify({
            ...detail,
            selection: { ...detail.selection, ...selection },
          }),
        ),
        request,
      ),
    ).toThrow("relay_session_detail_identity_mismatch");
  });

  it("rejects a mismatched session payload identity", () => {
    expect(() =>
      parseRelaySessionDetail(
        new TextEncoder().encode(
          JSON.stringify({
            ...detail,
            session: { sessionId: "session-stale" },
          }),
        ),
        request,
      ),
    ).toThrow("relay_session_detail_identity_mismatch");
  });
});

describe("commitRelayCheckpoint", () => {
  it("classifies only the Phase 3 source-event paint categories with priority", () => {
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("transcript.message.upserted", {
          message: {
            messageId: "message-1",
            role: "assistant",
            revision: 2,
            createdAt: 1,
            content: { kind: "inline", text: "failed" },
            blocks: [],
            error: { message: "failed", retryable: false },
            finalMarker: {
              status: "completed",
              source: "engine",
            },
          },
        }),
      ),
    ).toEqual({
      correlationId:
        "helper-1/owner-1/generation-1/event-transcript.message.upserted",
      eventId: "event-transcript.message.upserted",
      ownerId: "owner-1",
      ownerGenerationId: "generation-1",
      ownerSequence: 2,
      eventKind: "transcript.message.upserted",
      category: "error",
      latencyClass: "immediate",
      sourceEventAt: 123,
    });
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("transcript.message.appended", {
          message: {
            messageId: "message-2",
            role: "assistant",
            revision: 1,
            createdAt: 1,
            content: { kind: "inline", text: "done" },
            blocks: [],
            finalMarker: {
              status: "completed",
              source: "engine",
            },
          },
        }),
      ),
    ).toMatchObject({ category: "completion", latencyClass: "immediate" });
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("interaction.updated", {
          interaction: {
            requestId: "approval-1",
            kind: "approval",
            state: "pending",
            summary: "Approve",
          },
        }),
      ),
    ).toMatchObject({ category: "approval", latencyClass: "immediate" });
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("interaction.updated", {
          interaction: {
            requestId: "question-1",
            kind: "question",
            state: "pending",
            summary: "Choose",
          },
        }),
      ),
    ).toMatchObject({ category: "question", latencyClass: "immediate" });
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("transcript.block.delta", {
          messageId: "message-1",
          blockId: "block-1",
          field: "text",
          delta: "x",
          revision: 2,
        }),
      ),
    ).toMatchObject({ category: "text", latencyClass: "text_progress" });
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("queue.updated", { queue: [] }),
      ),
    ).toMatchObject({ category: "progress", latencyClass: "text_progress" });
    expect(
      createRelaySourceEventPaintMarker({
        ...sourceEvent("queue.updated", { queue: [] }),
        ownerId: "owner/with/slashes",
        eventId: "event/with/slashes",
      }),
    ).toMatchObject({
      correlationId:
        "helper-1/owner%2Fwith%2Fslashes/generation-1/event%2Fwith%2Fslashes",
    });
    expect(
      createRelaySourceEventPaintMarker(
        sourceEvent("repository.updated", { repository: null }),
      ),
    ).toBeUndefined();
  });

  it("records accepted coalesced markers only after paint without clamping", () => {
    const scheduled: Array<() => void> = [];
    const measurements: RelaySourceEventPaintMeasurement[] = [];
    const queue = createRelaySourceEventPaintQueue({
      scheduleAfterNextPaint: (callback) => scheduled.push(callback),
      record: (measurement) => measurements.push(measurement),
      now: () => 100,
    });
    const first: RelaySourceEventPaintMarker = {
      correlationId: "first",
      eventId: "event-1",
      ownerId: "owner-1",
      ownerGenerationId: "generation-1",
      ownerSequence: 1,
      eventKind: "transcript.block.delta",
      category: "text",
      latencyClass: "text_progress",
      sourceEventAt: 90,
    };
    const second: RelaySourceEventPaintMarker = {
      correlationId: "second",
      eventId: "event-2",
      ownerId: "owner-1",
      ownerGenerationId: "generation-1",
      ownerSequence: 2,
      eventKind: "queue.updated",
      category: "progress",
      latencyClass: "text_progress",
      sourceEventAt: 110,
    };

    queueAcceptedRelaySourceEventPaint(false, first, queue);
    queueAcceptedRelaySourceEventPaint(true, first, queue);
    queueAcceptedRelaySourceEventPaint(true, second, queue);

    expect(scheduled).toHaveLength(1);
    expect(measurements).toEqual([]);
    scheduled[0]!();
    expect(measurements).toEqual([
      { ...first, paintedAt: 100, elapsedMs: 10 },
      { ...second, paintedAt: 100, elapsedMs: -10 },
    ]);
  });

  it("clears stale interaction UI before hydrating the identity-bound detail", async () => {
    const payload = {
      approval: { id: "approval-1", kind: "command", command: "npm test" },
      question: {
        id: "question-1",
        context: "Continue?",
        questions: [{ id: "continue", type: "yes_no", question: "Continue?" }],
      },
      questionProgress: {
        id: "question-1",
        step: 0,
        answers: { continue: true },
        notes: {},
        origin: "browser",
      },
      formElicitation: null,
      urlElicitation: null,
    };
    const harness = createHarness(payload);
    const fetch = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(harness.content, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    const marker: RelaySourceEventPaintMarker = {
      correlationId: "interaction-event",
      eventId: "event-approval",
      ownerId: "owner-1",
      ownerGenerationId: "generation-1",
      ownerSequence: 2,
      eventKind: "interaction.updated",
      category: "approval",
      latencyClass: "immediate",
      sourceEventAt: 123,
    };
    await commitRelayCheckpoint({
      checkpoint: checkpoint(harness.handle),
      ...identity,
      sourceEventPaint: marker,
      projectors: new Map<string, RelaySnapshotProjector>(),
      interactionCache: new Map(),
      hydratedInteractions: new Map(),
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: harness.latest,
      catalog: harness.catalog,
    });

    expect(harness.commits).toHaveLength(2);
    expect(harness.commits[0]?.ui.approval).toBeNull();
    expect(harness.commits[1]?.ui.approval).toEqual(payload.approval);
    expect(harness.commits[1]?.ui.question).toEqual(payload.question);
    expect(harness.commits[1]?.ui.questionProgress).toEqual(
      payload.questionProgress,
    );
    expect(
      harness.latest.current.commitSnapshot.mock.calls[0]?.[3],
    ).toBeUndefined();
    expect(harness.latest.current.commitSnapshot.mock.calls[1]?.[3]).toBe(
      marker,
    );
    expect(String(fetch.mock.calls[0]?.[0])).toContain(
      "ownerGenerationId=generation-1",
    );
  });

  async function failApprovalDownload() {
    const approval = { id: "approval-1", kind: "command", command: "npm test" };
    const harness = createHarness({
      approval,
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    });
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response(null, { status: 503 }),
    );
    const isCurrent = vi.fn(() => true);
    const scheduleRetry =
      vi.fn<(callback: () => void, delay: number) => void>();
    await commitRelayCheckpoint({
      ...identity,
      checkpoint: checkpoint(harness.handle),
      projectors: new Map(),
      interactionCache: new Map(),
      hydratedInteractions: new Map(),
      latest: harness.latest,
      catalog: harness.catalog,
      fetch,
      isCurrent,
      scheduleRetry,
    });

    async function runRetry(index: number) {
      const [callback] = scheduleRetry.mock.calls[index]!;
      callback();
      // The callback starts hydration without returning its promise.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return { ...harness, approval, fetch, isCurrent, scheduleRetry, runRetry };
  }

  it("recovers a failed approval download without another checkpoint", async () => {
    const { commits, content, approval, fetch, runRetry } =
      await failApprovalDownload();
    expect(commits.at(-1)?.ui.approval).toBeNull();
    fetch.mockResolvedValueOnce(new Response(content));
    await runRetry(0);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[0]).toEqual(fetch.mock.calls[0]?.[0]);
    expect(commits.at(-1)?.ui.approval).toEqual(approval);
  });

  it("skips a scheduled approval retry after the checkpoint is superseded", async () => {
    const { commits, fetch, isCurrent, runRetry } =
      await failApprovalDownload();
    const before = commits.length;
    isCurrent.mockReturnValue(false);
    await runRetry(0);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(commits).toHaveLength(before);
  });

  it("backs off failed approval downloads five times before requesting Resync", async () => {
    const { fetch, latest, scheduleRetry, runRetry } =
      await failApprovalDownload();
    const delays = [500, 1000, 2000, 4000, 8000];
    for (const [index, delay] of delays.entries()) {
      expect(scheduleRetry).toHaveBeenCalledTimes(index + 1);
      expect(scheduleRetry.mock.calls[index]?.[1]).toBe(delay);
      await runRetry(index);
    }
    expect(fetch).toHaveBeenCalledTimes(6);
    expect(scheduleRetry).toHaveBeenCalledTimes(5);
    expect(latest.current.setStatus).toHaveBeenLastCalledWith(
      "Relay interaction unavailable — use Resync to retry",
    );
  });

  it("keeps same-request interaction UI mounted while hydrating a rotated detail", async () => {
    const payload = {
      approval: { id: "approval-1", kind: "command", command: "npm test" },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    };
    const first = createHarness(payload);
    const projectors = new Map<string, RelaySnapshotProjector>();
    const interactionCache = new Map();
    const hydratedInteractions = new Map();
    const fetch = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(first.content, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await commitRelayCheckpoint({
      checkpoint: checkpoint(first.handle),
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: first.latest,
      catalog: first.catalog,
    });

    expect(first.commits).toHaveLength(2);
    expect(first.commits[0]?.ui.approval).toBeNull();
    expect(first.commits[1]?.ui.approval).toEqual(payload.approval);

    const updatedPayload = {
      ...payload,
      approval: { ...payload.approval, command: "npm run lint" },
    };
    const second = createHarness(updatedPayload);
    second.handle.handleId = "interaction-2";
    fetch.mockImplementation(
      async (_input: RequestInfo | URL) =>
        new Response(second.content, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    await commitRelayCheckpoint({
      checkpoint: checkpoint(second.handle),
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: second.latest,
      catalog: second.catalog,
    });

    expect(second.commits).toHaveLength(2);
    expect(second.commits[0]?.ui.approval).toBeNull();
    expect(second.commits[1]?.ui.approval).toEqual(updatedPayload.approval);

    const nextPayload = {
      ...payload,
      approval: { ...payload.approval, id: "approval-2" },
    };
    const next = createHarness(nextPayload);
    next.handle.handleId = "interaction-3";
    fetch.mockImplementation(
      async (_input: RequestInfo | URL) =>
        new Response(next.content, {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const nextCheckpoint = checkpoint(next.handle);
    nextCheckpoint.ui.interaction!.requestId = "approval-2";
    await commitRelayCheckpoint({
      checkpoint: nextCheckpoint,
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: next.latest,
      catalog: next.catalog,
    });

    expect(next.commits).toHaveLength(2);
    expect(next.commits[0]?.ui.approval).toBeNull();
    expect(next.commits[1]?.ui.approval).toEqual(nextPayload.approval);
  });

  it("keeps a question mounted while its progress rotates the detail handle", async () => {
    const question = {
      id: "question-1",
      context: "Tell me more",
      questions: [{ id: "details", type: "text", question: "What happens?" }],
    };
    const progress = (answer: string) => ({
      id: "question-1",
      step: 0,
      answers: { details: answer },
      notes: {},
      origin: "browser",
    });
    const payload = (answer: string) => ({
      approval: null,
      question,
      questionProgress: progress(answer),
      formElicitation: null,
      urlElicitation: null,
    });
    const questionCheckpoint = (handle: BrowserGatewayDetailHandle) => {
      const next = checkpoint(handle);
      next.ui.interaction = {
        ...next.ui.interaction!,
        requestId: "question-1",
        kind: "question",
        summary: "Question pending",
      };
      return next;
    };
    const projectors = new Map<string, RelaySnapshotProjector>();
    const interactionCache = new Map();
    const hydratedInteractions = new Map();
    const first = createHarness(payload("So w"));
    const fetch = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(first.content, { status: 200 }),
    );
    await commitRelayCheckpoint({
      checkpoint: questionCheckpoint(first.handle),
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: first.latest,
      catalog: first.catalog,
    });
    expect(first.commits.at(-1)?.ui.question).toEqual(question);

    const second = createHarness(payload("So wh"));
    second.handle.handleId = "interaction-2";
    fetch.mockImplementation(
      async (_input: RequestInfo | URL) =>
        new Response(second.content, { status: 200 }),
    );
    await commitRelayCheckpoint({
      checkpoint: questionCheckpoint(second.handle),
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: second.latest,
      catalog: second.catalog,
    });

    expect(second.commits).toHaveLength(2);
    // The interim commit keeps the question (and its previous progress)
    // instead of briefly unmounting the card.
    expect(second.commits[0]?.ui.question).toEqual(question);
    expect(second.commits[0]?.session.foreground?.questionRequest).toEqual(
      question,
    );
    expect(second.commits[1]?.ui.questionProgress).toEqual(progress("So wh"));
  });

  it("shares pending interaction hydration across newer checkpoints", async () => {
    const payload = {
      approval: { id: "approval-1", kind: "command", command: "npm test" },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    };
    const harness = createHarness(payload);
    let resolveFetch!: (response: Response) => void;
    const fetch = vi.fn(
      (_input: RequestInfo | URL) =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const projectors = new Map<string, RelaySnapshotProjector>();
    const interactionCache = new Map();
    const hydratedInteractions = new Map();
    let currentCommit = 1;
    const first = commitRelayCheckpoint({
      checkpoint: checkpoint(harness.handle),
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => currentCommit === 1,
      latest: harness.latest,
      catalog: harness.catalog,
    });

    currentCommit = 2;
    const newerCheckpoint = checkpoint(harness.handle);
    newerCheckpoint.checkpointSequence = 2;
    newerCheckpoint.foreground = {
      ...newerCheckpoint.foreground!,
      status: "streaming",
      streaming: true,
    };
    const second = commitRelayCheckpoint({
      checkpoint: newerCheckpoint,
      ...identity,
      projectors,
      interactionCache,
      hydratedInteractions,
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => currentCommit === 2,
      latest: harness.latest,
      catalog: harness.catalog,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    resolveFetch(new Response(harness.content, { status: 200 }));
    await Promise.all([first, second]);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(harness.commits).toHaveLength(3);
    expect(harness.commits[0]?.ui.approval).toBeNull();
    expect(harness.commits[1]?.ui.approval).toBeNull();
    expect(harness.commits[2]?.ui.approval).toEqual(payload.approval);
    expect(harness.commits[2]?.session.foreground?.status).toBe("streaming");
  });

  it("does not commit an interaction detail that expires during hydration", async () => {
    const payload = {
      approval: { id: "approval-1", kind: "command", command: "npm test" },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    };
    const harness = createHarness(payload);
    let resolveFetch!: (response: Response) => void;
    const fetch = vi.fn(
      (_input: RequestInfo | URL) =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const pending = commitRelayCheckpoint({
      checkpoint: checkpoint(harness.handle),
      ...identity,
      projectors: new Map<string, RelaySnapshotProjector>(),
      interactionCache: new Map(),
      hydratedInteractions: new Map(),
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: harness.latest,
      catalog: harness.catalog,
    });

    harness.handle.expiresAt = Date.now() - 1;
    resolveFetch(new Response(harness.content, { status: 200 }));
    await pending;

    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]?.ui.approval).toBeNull();
    expect(harness.latest.current.setStatus).toHaveBeenCalledWith(
      "Relay interaction unavailable — reconnecting…",
    );
  });

  it("does not commit a hydrated interaction after the active tab changes", async () => {
    const payload = {
      approval: { id: "approval-1", kind: "command", command: "npm test" },
      question: null,
      questionProgress: null,
      formElicitation: null,
      urlElicitation: null,
    };
    const harness = createHarness(payload);
    let resolveFetch!: (response: Response) => void;
    const fetch = vi.fn(
      (_input: RequestInfo | URL) =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const marker: RelaySourceEventPaintMarker = {
      correlationId: "superseded-interaction",
      eventId: "event-superseded-approval",
      ownerId: "owner-1",
      ownerGenerationId: "generation-1",
      ownerSequence: 2,
      eventKind: "interaction.updated",
      category: "approval",
      latencyClass: "immediate",
      sourceEventAt: 123,
    };
    const pending = commitRelayCheckpoint({
      checkpoint: checkpoint(harness.handle),
      ...identity,
      sourceEventPaint: marker,
      projectors: new Map<string, RelaySnapshotProjector>(),
      interactionCache: new Map(),
      hydratedInteractions: new Map(),
      fetch: fetch as unknown as typeof globalThis.fetch,
      isCurrent: () => true,
      latest: harness.latest,
      catalog: harness.catalog,
    });

    harness.latest.current.selectedTabId = "instance-2";
    harness.catalog.current = [owner(), owner("owner-2")];
    resolveFetch(new Response(harness.content, { status: 200 }));
    await pending;

    expect(harness.commits).toHaveLength(1);
    expect(harness.commits[0]?.ui.approval).toBeNull();
    expect(
      harness.latest.current.commitSnapshot.mock.calls[0]?.[3],
    ).toBeUndefined();
  });
});
