import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
  type BrowserGatewayOwnerCheckpoint,
  type BrowserGatewayOwnerEvent,
} from "../../dataPlane/protocol";
import {
  RelayConnectionManager,
  type RelayEventSource,
} from "./RelayConnectionManager";
import { RelayOwnerStore } from "./RelayOwnerStore";
import {
  encodeTranscriptBlockDetail,
  transcriptBlockContentRevision,
  type TranscriptDisplayBlock,
  type TranscriptBlockDetailRequest,
} from "../../dataPlane/transcriptBlockDetail";

const helperGenerationId = "helper-1";
const ownerId = "owner-1";
const ownerGenerationId = "generation-1";

class EventSourceFixture implements RelayEventSource {
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly listeners = new Map<
    string,
    Array<(event: MessageEvent<string>) => void>
  >();
  closed = false;
  closeCount = 0;

  constructor(readonly url: string) {}

  close(): void {
    this.closed = true;
    this.closeCount += 1;
  }

  addEventListener(
    type: string,
    listener: (event: MessageEvent<string>) => void,
  ): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type: string, value: unknown): void {
    const event = { data: JSON.stringify(value) } as MessageEvent<string>;
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function checkpoint(
  overrides: Partial<BrowserGatewayOwnerCheckpoint> = {},
): BrowserGatewayOwnerCheckpoint {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    ownerId,
    ownerGenerationId,
    checkpointId: "checkpoint-1",
    checkpointSequence: 1,
    emittedAt: 1,
    foreground: null,
    catalog: {
      projects: [],
      sessions: [],
      defaultProjectId: null,
      foregroundSessionId: null,
    },
    transcript: { messages: [], earlierCursor: null, hasEarlier: false },
    ui: { interaction: null, queue: [], todos: [], operations: [] },
    background: [],
    fleet: [],
    diffs: [],
    repository: null,
    theme: { revision: "theme-1", colorScheme: "dark", variables: [] },
    modelCatalogRevision: "models-1",
    capabilities: [],
    ...overrides,
  };
}

function hello(connectionId = "connection-1") {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    browserConnectionId: connectionId,
    csrfNonce: `nonce-${connectionId}`,
    emittedAt: 1,
  };
}

function subscription(
  connectionId = "connection-1",
  subscriptionId = "subscription-1",
) {
  return {
    ok: true,
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    browserConnectionId: connectionId,
    subscriptionId,
    ownerId,
    ownerGenerationId,
  };
}

function checkpointEnvelope(subscriptionId = "subscription-1", sequence = 2) {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    subscriptionId,
    ownerId,
    ownerGenerationId,
    record: {
      kind: "checkpoint",
      relaySequence: 10,
      ownerId,
      ownerGenerationId,
      ownerSequence: sequence,
      emittedAt: sequence,
      checkpoint: checkpoint({
        checkpointId: `checkpoint-${sequence}`,
        checkpointSequence: sequence,
      }),
    },
  };
}

function eventEnvelope(
  event: BrowserGatewayOwnerEvent,
  subscriptionId = "subscription-1",
  relaySequence = event.ownerSequence + 10,
) {
  return {
    protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
    helperGenerationId,
    subscriptionId,
    ownerId,
    ownerGenerationId,
    record: {
      kind: "event",
      relaySequence,
      ownerSequence: event.ownerSequence,
      emittedAt: event.emittedAt,
      event,
    },
  };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

async function flushPromises(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function waitForSubscription(
  manager: RelayConnectionManager,
  owner: { ownerId: string; ownerGenerationId: string },
): Promise<void> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (manager.isSubscribedTo(owner)) return;
    await flushPromises();
  }
  expect(manager.isSubscribedTo(owner)).toBe(true);
}

describe("RelayConnectionManager", () => {
  beforeEach(() => vi.useRealTimers());

  it("reports connected only after a valid authenticated hello", () => {
    const statuses: string[] = [];
    const source = new EventSourceFixture("/api/relay/events");
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: () => source,
      onStatus: (status) => statuses.push(status),
    });

    manager.start();
    expect(statuses.at(-1)).toBe("connecting");
    source.onopen?.({} as Event);
    expect(statuses).not.toContain("connected");

    source.emit("hello", hello());
    expect(statuses.at(-1)).toBe("connected");
    manager.close();
  });

  it("keeps one EventSource across owner selection and applies only the authoritative subscription", async () => {
    const sources: EventSourceFixture[] = [];
    const subscriptionResponse = deferredResponse();
    const fetch = vi.fn(() => subscriptionResponse.promise);
    const checkpoints: BrowserGatewayOwnerCheckpoint[] = [];
    const store = new RelayOwnerStore();
    store.applyCheckpoint(helperGenerationId, {
      kind: "checkpoint",
      relaySequence: 5,
      ownerSequence: 1,
      checkpoint: checkpoint({ checkpointId: "cached" }),
    });
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
      onCheckpoint: (_owner, _generation, value) => checkpoints.push(value),
    });

    manager.start();
    manager.selectOwner({ ownerId, ownerGenerationId });
    expect(sources).toHaveLength(1);
    sources[0]!.emit("catalog", {
      protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
      helperGenerationId: "stale-helper",
      owners: [],
    });
    expect(fetch).not.toHaveBeenCalled();
    sources[0]!.emit("hello", hello());
    await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(1);

    sources[0]!.emit("reset", {
      protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
      helperGenerationId,
      subscriptionId: "temporary-subscription",
      ownerId,
      ownerGenerationId,
      reason: "subscription_changed",
      latestSequence: 1,
    });
    expect(store.getCheckpoint(ownerId, ownerGenerationId)?.checkpointId).toBe(
      "cached",
    );
    sources[0]!.emit(
      "checkpoint",
      checkpointEnvelope("temporary-subscription"),
    );
    sources[0]!.emit("checkpoint", checkpointEnvelope("subscription-1"));
    expect(checkpoints.map((value) => value.checkpointId)).toEqual(["cached"]);
    subscriptionResponse.resolve(jsonResponse(subscription(), 202));
    await waitForSubscription(manager, { ownerId, ownerGenerationId });

    expect(checkpoints).toHaveLength(2);
    expect(checkpoints.at(-1)?.checkpointId).toBe("checkpoint-2");
    expect(sources).toHaveLength(1);
    manager.close();
  });

  it("forwards the exact source event only for newly applied event frames", async () => {
    const sources: EventSourceFixture[] = [];
    const commits: Array<{
      checkpoint: BrowserGatewayOwnerCheckpoint;
      sourceEvent?: BrowserGatewayOwnerEvent;
    }> = [];
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async () => jsonResponse(subscription(), 202)),
      onCheckpoint: (_owner, _generation, value, sourceEvent) =>
        commits.push({ checkpoint: value, sourceEvent }),
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello());
    await flushPromises();
    sources[0]!.emit("checkpoint", checkpointEnvelope("subscription-1", 1));
    const sourceEvent: BrowserGatewayOwnerEvent = {
      protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
      helperGenerationId,
      ownerId,
      ownerGenerationId,
      ownerSequence: 2,
      eventId: "event-2",
      kind: "queue.updated",
      emittedAt: 123,
      payload: { queue: [] },
    };
    sources[0]!.emit(
      "owner.event",
      eventEnvelope(sourceEvent, "stale-subscription"),
    );
    sources[0]!.emit("owner.event", eventEnvelope(sourceEvent));
    sources[0]!.emit(
      "owner.event",
      eventEnvelope(sourceEvent, "subscription-1", 12),
    );
    sources[0]!.emit(
      "owner.event",
      eventEnvelope(
        { ...sourceEvent, ownerSequence: 4, eventId: "event-gap" },
        "subscription-1",
        14,
      ),
    );
    await flushPromises();

    expect(commits).toHaveLength(2);
    expect(commits[0]).toMatchObject({
      checkpoint: { checkpointId: "checkpoint-1" },
      sourceEvent: undefined,
    });
    expect(commits[1]?.sourceEvent).toEqual(sourceEvent);
    expect(commits[1]?.sourceEvent).toMatchObject({
      eventId: "event-2",
      ownerSequence: 2,
      emittedAt: 123,
    });
    manager.close();
  });

  it("commits cached owner state synchronously before posting a new subscription", () => {
    const store = new RelayOwnerStore();
    const cached = checkpoint();
    store.applyCheckpoint(helperGenerationId, {
      kind: "checkpoint",
      relaySequence: 10,
      ownerSequence: 1,
      checkpoint: cached,
    });
    const committed: BrowserGatewayOwnerCheckpoint[] = [];
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => new EventSourceFixture(url),
      fetch: vi.fn() as unknown as typeof globalThis.fetch,
      onCheckpoint: (_owner, _generation, value) => committed.push(value),
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    expect(committed).toEqual([cached]);

    manager.selectOwner({ ownerId, ownerGenerationId });
    expect(committed).toEqual([cached]);
    manager.close();
  });

  it("applies a reset that arrives before the subscription response", async () => {
    const sources: EventSourceFixture[] = [];
    const subscriptionResponse = deferredResponse();
    const store = new RelayOwnerStore();
    // Divergent cache at a higher owner sequence than the helper's baseline.
    store.applyCheckpoint(helperGenerationId, {
      kind: "checkpoint",
      relaySequence: 5,
      ownerSequence: 5,
      checkpoint: checkpoint({ checkpointId: "stale", checkpointSequence: 5 }),
    });
    const committed: BrowserGatewayOwnerCheckpoint[] = [];
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(
        () => subscriptionResponse.promise,
      ) as unknown as typeof globalThis.fetch,
      onCheckpoint: (_owner, _generation, value) => committed.push(value),
    });

    manager.start();
    manager.selectOwner({ ownerId, ownerGenerationId });
    sources[0]!.emit("hello", hello());
    await flushPromises();
    // The helper writes these to the stream before answering the POST.
    sources[0]!.emit("reset", {
      protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
      helperGenerationId,
      subscriptionId: "subscription-1",
      ownerId,
      ownerGenerationId,
      reason: "subscription_changed",
      latestSequence: 2,
    });
    sources[0]!.emit("checkpoint", checkpointEnvelope("subscription-1", 2));
    subscriptionResponse.resolve(jsonResponse(subscription(), 202));
    await waitForSubscription(manager, { ownerId, ownerGenerationId });

    expect(committed.at(-1)?.checkpointId).toBe("checkpoint-2");
    expect(store.getCheckpoint(ownerId, ownerGenerationId)?.checkpointId).toBe(
      "checkpoint-2",
    );
    manager.close();
  });

  it("discards cached state and resubscribes when an event cannot be applied", async () => {
    const sources: EventSourceFixture[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const store = new RelayOwnerStore();
    const committed: BrowserGatewayOwnerCheckpoint[] = [];
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse(
          subscription("connection-1", `subscription-${bodies.length}`),
          202,
        );
      }) as unknown as typeof globalThis.fetch,
      onCheckpoint: (_owner, _generation, value) => committed.push(value),
    });

    manager.start();
    manager.selectOwner({ ownerId, ownerGenerationId });
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    sources[0]!.emit("checkpoint", checkpointEnvelope("subscription-1", 3));
    sources[0]!.emit(
      "owner.event",
      eventEnvelope(
        {
          protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
          helperGenerationId,
          ownerId,
          ownerGenerationId,
          ownerSequence: 4,
          eventId: "event-4",
          kind: "transcript.block.delta",
          emittedAt: 4,
          payload: {
            messageId: "missing",
            blockId: "missing",
            field: "text",
            delta: "x",
            revision: 4,
          },
        } as BrowserGatewayOwnerEvent,
        "subscription-1",
        20,
      ),
    );
    expect(store.getCheckpoint(ownerId, ownerGenerationId)).toBeNull();
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty("refresh");

    // The replacement baseline is older than the discarded cache but applies.
    sources[0]!.emit("checkpoint", {
      ...checkpointEnvelope("subscription-2", 2),
      record: {
        ...checkpointEnvelope("subscription-2", 2).record,
        relaySequence: 30,
      },
    });
    expect(committed.at(-1)?.checkpointId).toBe("checkpoint-2");
    manager.close();
  });

  it("asks VS Code for a fresh checkpoint on manual resync", async () => {
    const sources: EventSourceFixture[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const store = new RelayOwnerStore();
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse(
          subscription("connection-1", `subscription-${bodies.length}`),
          202,
        );
      }) as unknown as typeof globalThis.fetch,
    });

    manager.start();
    manager.selectOwner({ ownerId, ownerGenerationId });
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    sources[0]!.emit("checkpoint", checkpointEnvelope("subscription-1", 3));
    expect(store.getCheckpoint(ownerId, ownerGenerationId)).not.toBeNull();

    manager.resync({ refreshOwner: true });
    expect(store.getCheckpoint(ownerId, ownerGenerationId)).toBeNull();
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    expect(bodies[1]).toMatchObject({ ownerId, refresh: true });
    expect(sources).toHaveLength(1);
    manager.close();
  });

  it("reconnects immediately on manual resync while the stream is down", async () => {
    vi.useFakeTimers();
    const sources: EventSourceFixture[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse(subscription(), 202);
      }) as unknown as typeof globalThis.fetch,
      random: () => 0,
      minimumReconnectMs: 60_000,
      maximumReconnectMs: 60_000,
      checkpointWaitTimeoutMs: 60_000,
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.onerror?.({} as Event);
    expect(sources).toHaveLength(1);
    manager.resync({ refreshOwner: true });
    expect(sources).toHaveLength(2);
    expect(sources[0]?.closed).toBe(true);

    // The owner refresh survives the reconnect.
    sources[1]!.emit("hello", hello("connection-1"));
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ refresh: true });
    manager.close();
  });

  it("asks VS Code for a fresh checkpoint when no baseline arrives", async () => {
    vi.useFakeTimers();
    const sources: EventSourceFixture[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse(
          subscription("connection-1", `subscription-${bodies.length}`),
          202,
        );
      }) as unknown as typeof globalThis.fetch,
      checkpointWaitTimeoutMs: 1_000,
      staleVisibleTimeoutMs: 60_000,
    });

    manager.start();
    manager.selectOwner({ ownerId, ownerGenerationId });
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    expect(bodies).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toMatchObject({ refresh: true });
    manager.close();
  });

  it("recreates EventSource with a qualified cursor after transport failure", async () => {
    vi.useFakeTimers();
    const sources: EventSourceFixture[] = [];
    const store = new RelayOwnerStore();
    store.applyCheckpoint(helperGenerationId, {
      kind: "checkpoint",
      relaySequence: 42,
      ownerSequence: 1,
      checkpoint: checkpoint(),
    });
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async () => jsonResponse(subscription(), 202)),
      random: () => 0,
      minimumReconnectMs: 100,
      maximumReconnectMs: 100,
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    expect(sources[0]?.url).toContain(
      `cursor=${encodeURIComponent(`${helperGenerationId}/${ownerId}/${ownerGenerationId}/42`)}`,
    );
    sources[0]!.emit("hello", hello());
    await flushPromises();
    sources[0]!.onerror?.({} as Event);
    await vi.advanceTimersByTimeAsync(75);

    expect(sources).toHaveLength(2);
    expect(sources[0]?.closed).toBe(true);
    manager.close();
  });

  it("recreates a stalled active stream with its qualified cursor", async () => {
    vi.useFakeTimers();
    const sources: EventSourceFixture[] = [];
    const store = new RelayOwnerStore();
    store.applyCheckpoint(helperGenerationId, {
      kind: "checkpoint",
      relaySequence: 7,
      ownerSequence: 1,
      checkpoint: checkpoint(),
    });
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: vi.fn(async () => jsonResponse(subscription(), 202)),
      staleVisibleTimeoutMs: 1_000,
      minimumReconnectMs: 100,
      maximumReconnectMs: 100,
      random: () => 0,
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello());
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1_075);

    expect(sources).toHaveLength(2);
    expect(sources[0]?.closed).toBe(true);
    expect(sources[1]?.url).toContain(
      `cursor=${encodeURIComponent(`${helperGenerationId}/${ownerId}/${ownerGenerationId}/7`)}`,
    );
    manager.close();
  });

  it("fetches detached detail when terminal completion arrives before the command response", async () => {
    const sources: EventSourceFixture[] = [];
    const commandResponse = deferredResponse();
    const detailContent = new TextEncoder().encode(
      JSON.stringify({ session: { sessionId: "session-2" } }),
    );
    let commandRequest:
      | {
          operationId: string;
          command: {
            kind: string;
            instanceId: string;
            controllerEpoch: string;
            tabId: string;
            sessionId: string;
          };
        }
      | undefined;
    const fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const path = String(input);
        if (path.endsWith("/subscription")) {
          return jsonResponse(subscription(), 202);
        }
        if (path.endsWith("/commands")) {
          commandRequest = JSON.parse(String(init?.body));
          return await commandResponse.promise;
        }
        if (path.startsWith("/api/relay/details?")) {
          return new Response(detailContent, {
            status: 200,
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        throw new Error(`unexpected request: ${path}`);
      },
    );
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => 1_000,
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });

    const detailPromise = manager.requestSessionDetail({
      instanceId: "instance-1",
      controllerEpoch: "controller-1",
      tabId: "tab-2",
      sessionId: "session-2",
    });
    await vi.waitFor(() => expect(commandRequest).toBeDefined());
    const operationId = commandRequest!.operationId;
    const detailHandle = {
      helperGenerationId,
      ownerId,
      ownerGenerationId,
      handleId: "session-detail-1",
      kind: "session",
      byteLength: detailContent.byteLength,
      expiresAt: 2_000,
      mediaType: "application/json; charset=utf-8",
    } as const;
    sources[0]!.emit("relay.operation", {
      protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
      helperGenerationId,
      subscriptionId: "subscription-1",
      ownerId,
      ownerGenerationId,
      operation: {
        operationId,
        kind: "session.detail",
        state: "completed",
        detailHandle,
      },
    });
    commandResponse.resolve(
      jsonResponse(
        {
          ok: true,
          ownerId,
          ownerGenerationId,
          operation: {
            operationId,
            kind: "session.detail",
            state: "accepted",
          },
        },
        202,
      ),
    );

    await expect(detailPromise).resolves.toEqual({
      operationId,
      handle: detailHandle,
      content: detailContent,
    });
    expect(commandRequest?.command).toEqual({
      kind: "session.detail",
      instanceId: "instance-1",
      controllerEpoch: "controller-1",
      tabId: "tab-2",
      sessionId: "session-2",
    });
    expect(
      fetch.mock.calls.filter(([path]) =>
        String(path).startsWith("/api/relay/details?"),
      ),
    ).toHaveLength(1);
    manager.close();
  });

  it.each([false, true])(
    "retrieves block details through authenticated delivery and refreshes evicted handles (%s)",
    async (evictFirst) => {
      const sources: EventSourceFixture[] = [];
      const block: TranscriptDisplayBlock = {
        type: "tool_call",
        id: "tool-1",
        name: "read_file",
        inputJson: '{"path":"private.md"}',
        result: "private output",
        complete: true,
      };
      const request: TranscriptBlockDetailRequest = {
        kind: "transcript.block-detail",
        sessionId: "session-1",
        messageId: "message-1",
        blockId: block.id,
        contentRevision: transcriptBlockContentRevision(block),
      };
      const content = encodeTranscriptBlockDetail(request, block);
      const commands: TranscriptBlockDetailRequest[] = [];
      let reads = 0;
      const fetch = vi.fn(
        async (
          input: RequestInfo | URL,
          init?: RequestInit,
        ): Promise<Response> => {
          const path = String(input);
          if (path.endsWith("/subscription"))
            return jsonResponse(subscription(), 202);
          if (path.endsWith("/commands")) {
            const body = JSON.parse(String(init?.body));
            commands.push(body.command);
            return jsonResponse({
              ok: true,
              ownerId,
              ownerGenerationId,
              operation: {
                operationId: body.operationId,
                kind: request.kind,
                state: "completed",
                detailHandle: {
                  helperGenerationId,
                  ownerId,
                  ownerGenerationId,
                  handleId: `tool-detail-${commands.length}`,
                  kind: "tool",
                  byteLength: content.byteLength,
                  expiresAt: 2_000,
                  mediaType: "application/json; charset=utf-8",
                },
              },
            });
          }
          if (path.startsWith("/api/relay/details?")) {
            expect(init?.credentials).toBe("same-origin");
            reads += 1;
            if (evictFirst && reads === 1)
              return new Response(null, { status: 404 });
            return new Response(Uint8Array.from(content), {
              headers: { "Content-Type": "application/json; charset=utf-8" },
            });
          }
          throw new Error(`unexpected request: ${path}`);
        },
      );
      const manager = new RelayConnectionManager({
        store: new RelayOwnerStore(),
        fetch: fetch as typeof globalThis.fetch,
        now: () => 1_000,
        eventSourceFactory: (url) => {
          const source = new EventSourceFixture(url);
          sources.push(source);
          return source;
        },
      });
      manager.selectOwner({ ownerId, ownerGenerationId });
      manager.start();
      sources[0]!.emit("hello", hello());
      await waitForSubscription(manager, { ownerId, ownerGenerationId });
      await expect(manager.requestBlockDetail(request)).resolves.toMatchObject({
        state: "ready",
        block: { inputJson: block.inputJson, result: block.result },
      });
      expect(commands).toEqual(evictFirst ? [request, request] : [request]);
      manager.close();
    },
  );

  it("reports a caller-addressed send completion before its command response", async () => {
    const sources: EventSourceFixture[] = [];
    const commandResponse = deferredResponse();
    const operations: Array<{
      operationId: string;
      kind: string;
      state: string;
    }> = [];
    let commandRequest: { operationId: string } | undefined;
    const fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const path = String(input);
        if (path.endsWith("/subscription")) {
          return jsonResponse(subscription(), 202);
        }
        if (path.endsWith("/commands")) {
          commandRequest = JSON.parse(String(init?.body));
          return await commandResponse.promise;
        }
        throw new Error(`unexpected request: ${path}`);
      },
    );
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
      onOperation: (operation) => operations.push(operation),
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });

    const sendPromise = manager.sendCommand({
      operationId: "browser-send-1",
      command: {
        kind: "session.send",
        sessionId: "session-2",
        text: "hello",
        detailHandles: [],
      },
    });
    await vi.waitFor(() => expect(commandRequest).toBeDefined());
    expect(commandRequest).toMatchObject({
      operationId: "browser-send-1",
      command: {
        kind: "session.send",
        sessionId: "session-2",
        text: "hello",
      },
    });

    sources[0]!.emit("relay.operation", {
      protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
      helperGenerationId,
      subscriptionId: "subscription-1",
      ownerId,
      ownerGenerationId,
      operation: {
        operationId: "browser-send-1",
        kind: "session.send",
        state: "completed",
      },
    });
    expect(operations.at(-1)).toMatchObject({
      operationId: "browser-send-1",
      kind: "session.send",
      state: "completed",
    });

    commandResponse.resolve(
      jsonResponse(
        {
          ok: true,
          ownerId,
          ownerGenerationId,
          operation: {
            operationId: "browser-send-1",
            kind: "session.send",
            state: "accepted",
          },
        },
        202,
      ),
    );
    await expect(sendPromise).resolves.toMatchObject({
      operationId: "browser-send-1",
      kind: "session.send",
      state: "accepted",
    });
    manager.close();
  });

  it("rejects detached detail when the owner generation changes in flight", async () => {
    const sources: EventSourceFixture[] = [];
    const commandResponse = deferredResponse();
    let operationId = "";
    const fetch = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const path = String(input);
        if (path.endsWith("/subscription")) {
          const generation = JSON.parse(String(init?.body)).ownerGenerationId;
          return jsonResponse(
            { ...subscription(), ownerGenerationId: generation },
            202,
          );
        }
        if (path.endsWith("/commands")) {
          operationId = JSON.parse(String(init?.body)).operationId;
          return await commandResponse.promise;
        }
        throw new Error(`unexpected request: ${path}`);
      },
    );
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    const detailPromise = manager.requestSessionDetail({
      instanceId: "instance-1",
      controllerEpoch: "controller-1",
      tabId: "tab-2",
      sessionId: "session-2",
    });
    await vi.waitFor(() => expect(operationId).not.toBe(""));
    manager.selectOwner({ ownerId, ownerGenerationId: "generation-2" });
    commandResponse.resolve(
      jsonResponse(
        {
          ok: true,
          ownerId,
          ownerGenerationId,
          operation: {
            operationId,
            kind: "session.detail",
            state: "accepted",
          },
        },
        202,
      ),
    );

    await expect(detailPromise).rejects.toThrow("owner_generation_changed");
    expect(
      fetch.mock.calls.filter(([path]) =>
        String(path).startsWith("/api/relay/details?"),
      ),
    ).toHaveLength(0);
    manager.close();
  });

  it("resolves operations when the selected owner generation rolls over", async () => {
    const sources: EventSourceFixture[] = [];
    const operations: Array<{ state: string; message?: string }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/subscription"))
        return jsonResponse(subscription(), 202);
      if (path.endsWith("/commands")) {
        return jsonResponse(
          {
            ok: true,
            ownerId,
            ownerGenerationId,
            operation: {
              operationId: "send-rollover",
              kind: "session.send",
              state: "accepted",
            },
          },
          202,
        );
      }
      throw new Error(`unexpected request: ${path}`);
    });
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
      onOperation: (operation) => operations.push(operation),
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello());
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    await manager.sendCommand({
      operationId: "send-rollover",
      command: {
        kind: "session.send",
        sessionId: "session-1",
        text: "hello",
        detailHandles: [],
      },
    });
    manager.selectOwner({ ownerId, ownerGenerationId: "generation-2" });

    expect(operations.at(-1)).toEqual({
      operationId: "send-rollover",
      kind: "session.send",
      state: "uncertain",
      message: "owner_generation_changed",
    });
    expect(
      fetch.mock.calls.filter(([path]) => String(path).endsWith("/commands")),
    ).toHaveLength(1);
    manager.close();
  });

  it("converges across 100 mixed reconnect, helper-restart, and owner-restart cycles", async () => {
    vi.useFakeTimers();
    const sources: EventSourceFixture[] = [];
    const checkpoints: BrowserGatewayOwnerCheckpoint[] = [];
    const statuses: string[] = [];
    const store = new RelayOwnerStore();
    let currentHelperGenerationId = "helper-cycle-1";
    let currentSubscriptionId = "";
    let subscriptionCount = 0;
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const request = JSON.parse(String(init?.body)) as {
          browserConnectionId: string;
          ownerId: string;
          ownerGenerationId: string;
        };
        currentSubscriptionId = `subscription-cycle-${++subscriptionCount}`;
        return jsonResponse(
          {
            ok: true,
            protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
            helperGenerationId: currentHelperGenerationId,
            browserConnectionId: request.browserConnectionId,
            subscriptionId: currentSubscriptionId,
            ownerId: request.ownerId,
            ownerGenerationId: request.ownerGenerationId,
          },
          202,
        );
      },
    );
    const manager = new RelayConnectionManager({
      store,
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
      random: () => 0,
      minimumReconnectMs: 100,
      maximumReconnectMs: 100,
      onCheckpoint: (_owner, _generation, value) => checkpoints.push(value),
      onStatus: (status) => statuses.push(status),
    });

    let selectedOwnerGenerationId = "";
    manager.start();
    for (let cycle = 1; cycle <= 100; cycle += 1) {
      currentHelperGenerationId = `helper-cycle-${Math.floor((cycle - 1) / 10) + 1}`;
      const ownerGeneration = `generation-cycle-${Math.floor((cycle - 1) / 3) + 1}`;
      if (ownerGeneration !== selectedOwnerGenerationId) {
        selectedOwnerGenerationId = ownerGeneration;
        manager.selectOwner({
          ownerId,
          ownerGenerationId: selectedOwnerGenerationId,
        });
      }

      const source = sources.at(-1)!;
      const connectionId = `connection-cycle-${cycle}`;
      source.emit("hello", {
        protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
        helperGenerationId: currentHelperGenerationId,
        browserConnectionId: connectionId,
        csrfNonce: `nonce-${connectionId}`,
        emittedAt: cycle,
      });
      await waitForSubscription(manager, {
        ownerId,
        ownerGenerationId: selectedOwnerGenerationId,
      });

      const relaySequence = cycle * 10;
      const accepted = checkpoint({
        helperGenerationId: currentHelperGenerationId,
        ownerGenerationId: selectedOwnerGenerationId,
        checkpointId: `checkpoint-cycle-${cycle}`,
        checkpointSequence: cycle,
        emittedAt: cycle,
      });
      source.emit("checkpoint", {
        protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
        helperGenerationId: currentHelperGenerationId,
        subscriptionId: currentSubscriptionId,
        ownerId,
        ownerGenerationId: selectedOwnerGenerationId,
        record: {
          kind: "checkpoint",
          relaySequence,
          ownerSequence: cycle,
          checkpoint: accepted,
        },
      });
      expect(checkpoints.at(-1)?.checkpointId).toBe(
        `checkpoint-cycle-${cycle}`,
      );

      source.onerror?.({} as Event);
      await vi.advanceTimersByTimeAsync(75);
      expect(source.closeCount).toBe(1);
      expect(sources).toHaveLength(cycle + 1);
      expect(sources.at(-1)?.url).toContain(
        `cursor=${encodeURIComponent(
          `${currentHelperGenerationId}/${ownerId}/${selectedOwnerGenerationId}/${relaySequence}`,
        )}`,
      );

      source.emit("checkpoint", {
        protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
        helperGenerationId: currentHelperGenerationId,
        subscriptionId: currentSubscriptionId,
        ownerId,
        ownerGenerationId: selectedOwnerGenerationId,
        record: {
          kind: "checkpoint",
          relaySequence: relaySequence + 1,
          ownerSequence: cycle + 1_000,
          checkpoint: {
            ...accepted,
            checkpointId: `stale-checkpoint-cycle-${cycle}`,
            checkpointSequence: cycle + 1_000,
          },
        },
      });
      expect(checkpoints.at(-1)?.checkpointId).toBe(
        `checkpoint-cycle-${cycle}`,
      );
    }

    manager.close();
    expect(checkpoints).toHaveLength(100);
    expect(subscriptionCount).toBe(100);
    expect(sources).toHaveLength(101);
    expect(sources.every((source) => source.closeCount === 1)).toBe(true);
    expect(statuses.at(-1)).toBe("closed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("re-resolves accepted operations after reconnect without resubmitting commands", async () => {
    vi.useFakeTimers();
    const sources: EventSourceFixture[] = [];
    const operations: Array<{ state: string; message?: string }> = [];
    const fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.endsWith("/subscription")) {
        const connectionId =
          sources.length === 1 ? "connection-1" : "connection-2";
        const subscriptionId =
          sources.length === 1 ? "subscription-1" : "subscription-2";
        return jsonResponse(subscription(connectionId, subscriptionId), 202);
      }
      if (path.endsWith("/commands")) {
        return jsonResponse(
          {
            ok: true,
            ownerId,
            ownerGenerationId,
            operation: {
              operationId: "send-1",
              kind: "session.send",
              state: "accepted",
            },
          },
          202,
        );
      }
      if (path.endsWith("/operations/status")) {
        return jsonResponse({ error: "operation_not_found" }, 404);
      }
      throw new Error(`unexpected request: ${path}`);
    });
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
      random: () => 0,
      minimumReconnectMs: 100,
      maximumReconnectMs: 100,
      onOperation: (operation) => operations.push(operation),
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello("connection-1"));
    await waitForSubscription(manager, { ownerId, ownerGenerationId });
    await manager.sendCommand({
      operationId: "send-1",
      command: {
        kind: "session.send",
        sessionId: "session-1",
        text: "hello",
        detailHandles: [],
      },
    });
    sources[0]!.onerror?.({} as Event);
    await vi.advanceTimersByTimeAsync(75);
    sources[1]!.emit("hello", hello("connection-2"));
    await vi.waitFor(() => {
      expect(operations.at(-1)).toEqual({
        operationId: "send-1",
        kind: "session.send",
        state: "uncertain",
        message: "operation_status_unavailable_do_not_retry",
      });
    });

    expect(
      fetch.mock.calls.filter(([path]) => String(path).endsWith("/commands")),
    ).toHaveLength(1);
    expect(
      fetch.mock.calls.filter(([path]) =>
        String(path).endsWith("/operations/status"),
      ),
    ).toHaveLength(1);
    manager.close();
  });

  it("waitForSubscription resolves true when the subscription completes and false on switch or abort", async () => {
    const sources: EventSourceFixture[] = [];
    let resolveSubscription!: (value: Response) => void;
    const fetch = vi.fn(
      async () =>
        await new Promise<Response>((resolve) => {
          resolveSubscription = resolve;
        }),
    );
    const manager = new RelayConnectionManager({
      store: new RelayOwnerStore(),
      eventSourceFactory: (url) => {
        const source = new EventSourceFixture(url);
        sources.push(source);
        return source;
      },
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    manager.selectOwner({ ownerId, ownerGenerationId });
    manager.start();
    sources[0]!.emit("hello", hello("connection-1"));

    const abortController = new AbortController();
    const abortedWait = manager.waitForSubscription(
      { ownerId, ownerGenerationId },
      abortController.signal,
    );
    const activeWait = manager.waitForSubscription({
      ownerId,
      ownerGenerationId,
    });

    abortController.abort();
    await expect(abortedWait).resolves.toBe(false);

    resolveSubscription(
      jsonResponse(
        {
          ok: true,
          protocolVersion: BROWSER_GATEWAY_DATA_PLANE_PROTOCOL_VERSION,
          helperGenerationId,
          browserConnectionId: "connection-1",
          subscriptionId: "sub-1",
          ownerId,
          ownerGenerationId,
        },
        202,
      ),
    );
    await expect(activeWait).resolves.toBe(true);

    // Already subscribed resolves true immediately.
    await expect(
      manager.waitForSubscription({ ownerId, ownerGenerationId }),
    ).resolves.toBe(true);

    // Switching away resolves pending waiters for the previous owner false.
    const nextOwner = { ownerId: "owner-2", ownerGenerationId: "gen-2" };
    manager.selectOwner(nextOwner);
    const switchedWait = manager.waitForSubscription(nextOwner);
    manager.selectOwner({ ownerId, ownerGenerationId });
    await expect(switchedWait).resolves.toBe(false);

    manager.close();
  });
});
