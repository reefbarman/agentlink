import { useCallback, useEffect, useRef } from "preact/hooks";

import { BROWSER_GATEWAY_ASK_AGENT_OWNER_ID } from "../../browserGatewayAskAgentIdentity";
import { BROWSER_GATEWAY_ASK_AGENT_TAB_ID } from "../../askAgentTabs";
import type {
  BrowserGatewayDetailHandle,
  BrowserGatewayOperationState,
  BrowserGatewayOwnerCheckpoint,
  BrowserGatewayOwnerCommandBody,
  BrowserGatewayOwnerEvent,
} from "../../dataPlane/protocol";
import type { BrowserGatewayDetachedSessionDetail } from "../../BrowserGatewayService";
import type { GatewaySnapshot } from "../BrowserGatewayApp";
import type { BrowserGatewayOwnerInteractionPayload } from "../../dataPlane/interactionPayload";
import {
  RelayConnectionManager,
  type RelaySessionDetailRequest,
} from "./RelayConnectionManager";
import { RelayOwnerStore, type RelayCatalogOwner } from "./RelayOwnerStore";
import {
  parseRelayInteractionPayload,
  RelaySnapshotProjector,
} from "./relaySnapshotProjection";
import { parseSessionDetail } from "../sessionDetailTransport";
import { ASK_AGENT_QUEUE_INTERJECT_CAPABILITY } from "../../askAgentCapabilities";
import type {
  TranscriptBlockDetailRequest,
  TranscriptBlockDetailResponse,
} from "../../dataPlane/transcriptBlockDetail";

export type RelaySourceEventPaintCategory =
  | "text"
  | "progress"
  | "approval"
  | "question"
  | "error"
  | "completion";

export interface RelaySourceEventPaintMarker {
  correlationId: string;
  eventId: string;
  ownerId: string;
  ownerGenerationId: string;
  ownerSequence: number;
  eventKind: string;
  category: RelaySourceEventPaintCategory;
  latencyClass: "text_progress" | "immediate";
  sourceEventAt: number;
}

export interface RelaySourceEventPaintMeasurement extends RelaySourceEventPaintMarker {
  paintedAt: number;
  elapsedMs: number;
}

export function createRelaySourceEventPaintQueue(options: {
  scheduleAfterNextPaint: (callback: () => void) => void;
  record: (measurement: RelaySourceEventPaintMeasurement) => void;
  now?: () => number;
}): (marker: RelaySourceEventPaintMarker) => void {
  const pending: RelaySourceEventPaintMarker[] = [];
  const now = options.now ?? Date.now;
  let scheduled = false;
  return (marker) => {
    pending.push(marker);
    if (scheduled) return;
    scheduled = true;
    options.scheduleAfterNextPaint(() => {
      scheduled = false;
      const markers = pending.splice(0);
      const paintedAt = now();
      for (const queued of markers) {
        options.record({
          ...queued,
          paintedAt,
          elapsedMs: paintedAt - queued.sourceEventAt,
        });
      }
    });
  };
}

export function queueAcceptedRelaySourceEventPaint(
  accepted: boolean,
  marker: RelaySourceEventPaintMarker | undefined,
  queue: ((marker: RelaySourceEventPaintMarker) => void) | undefined,
): void {
  if (accepted && marker) queue?.(marker);
}

interface HydratedRelayInteraction {
  kind: string;
  requestId: string;
  handleId: string;
  payload: BrowserGatewayOwnerInteractionPayload;
}

type RelayInteractionCacheEntry =
  | { state: "pending"; value: Promise<unknown> }
  | { state: "resolved"; value: unknown };

export interface RelayGatewayConnectionOptions {
  enabled: boolean;
  selectedTabId: string;
  selectedTabGeneration: number;
  commitSnapshot: (
    snapshot: GatewaySnapshot,
    tabId: string,
    generation: number,
    sourceEventPaint?: RelaySourceEventPaintMarker,
  ) => boolean;
  setStatus: (status: string) => void;
  onOperation?: (operation: BrowserGatewayOperationState) => void;
}

export type RelayCommandDispatchResult =
  | { handled: false }
  | { handled: true; operation: BrowserGatewayOperationState };

export interface RelaySessionDetailResponse {
  operationId: string;
  ownerId: string;
  ownerGenerationId: string;
  detail: BrowserGatewayDetachedSessionDetail;
}

export interface RelayGatewayConnection {
  blockDetailScopeKey: string | null;
  requestBlockDetail: (
    request: TranscriptBlockDetailRequest,
  ) => Promise<TranscriptBlockDetailResponse>;
  dispatchCommand: (
    command: BrowserGatewayOwnerCommandBody,
    operationId?: string,
  ) => Promise<RelayCommandDispatchResult>;
  requestSessionDetail: (
    request: RelaySessionDetailRequest & { signal?: AbortSignal },
  ) => Promise<RelaySessionDetailResponse | null>;
  /**
   * Discard the selected owner's cached state and rebuild it, asking VS Code
   * for a fresh checkpoint. Returns false when the relay client is inactive.
   */
  resync: () => boolean;
}

export function useRelayGatewayConnection(
  options: RelayGatewayConnectionOptions,
): RelayGatewayConnection {
  const latest = useRef(options);
  latest.current = options;
  const catalogRef = useRef<readonly RelayCatalogOwner[]>([]);
  const managerRef = useRef<RelayConnectionManager | null>(null);

  useEffect(() => {
    if (!options.enabled) return;
    const store = new RelayOwnerStore();
    const projectors = new Map<string, RelaySnapshotProjector>();
    const interactionCache = new Map<string, RelayInteractionCacheEntry>();
    const hydratedInteractions = new Map<string, HydratedRelayInteraction>();
    let checkpointCommitId = 0;
    const manager = new RelayConnectionManager({
      store,
      onCatalog: (catalog) => {
        catalogRef.current = catalog;
        selectCurrentTab(manager, catalog, latest.current.selectedTabId);
      },
      onCheckpoint: (ownerId, ownerGenerationId, checkpoint, sourceEvent) => {
        const commitId = ++checkpointCommitId;
        void commitRelayCheckpoint({
          checkpoint,
          ownerId,
          ownerGenerationId,
          sourceEventPaint: sourceEvent
            ? createRelaySourceEventPaintMarker(sourceEvent)
            : undefined,
          projectors,
          interactionCache,
          hydratedInteractions,
          isCurrent: () => commitId === checkpointCommitId,
          latest,
          catalog: catalogRef,
        });
      },
      onOperation: (operation) => {
        latest.current.onOperation?.(operation);
      },
      onStatus: (status) => {
        latest.current.setStatus(relayStatusLabel(status));
      },
    });
    managerRef.current = manager;
    manager.start();
    return () => {
      checkpointCommitId += 1;
      managerRef.current = null;
      manager.close();
    };
  }, [options.enabled]);

  useEffect(() => {
    if (!options.enabled) return;
    const manager = managerRef.current;
    if (!manager) return;
    selectCurrentTab(manager, catalogRef.current, options.selectedTabId);
  }, [options.enabled, options.selectedTabId, options.selectedTabGeneration]);

  const dispatchCommand = useCallback(
    async (
      command: BrowserGatewayOwnerCommandBody,
      operationId?: string,
    ): Promise<RelayCommandDispatchResult> => {
      if (!latest.current.enabled) return { handled: false };
      const manager = managerRef.current;
      const owner = resolveOwnerForTab(
        catalogRef.current,
        latest.current.selectedTabId,
      );
      const capability = owner?.capabilities.find(
        (candidate) => candidate.capabilityId === command.kind,
      );
      if (
        !manager ||
        !owner ||
        capability?.state !== "enabled" ||
        !manager.isSubscribedTo(owner)
      ) {
        return { handled: false };
      }
      return {
        handled: true,
        operation: await manager.sendCommand({ command, operationId }),
      };
    },
    [],
  );

  const requestSessionDetail = useCallback(
    async (
      request: RelaySessionDetailRequest & { signal?: AbortSignal },
    ): Promise<RelaySessionDetailResponse | null> => {
      const current = latest.current;
      if (!current.enabled) return null;
      const manager = managerRef.current;
      const owner = resolveOwnerForTab(
        catalogRef.current,
        current.selectedTabId,
      );
      const capability = owner?.capabilities.find(
        (candidate) => candidate.capabilityId === "session.detail",
      );
      if (
        !manager ||
        !owner ||
        owner.status !== "connected" ||
        owner.instanceId !== request.instanceId ||
        capability?.state !== "enabled"
      ) {
        return null;
      }

      const selectedTabId = current.selectedTabId;
      const selectedTabGeneration = current.selectedTabGeneration;
      if (!manager.isSubscribedTo(owner)) {
        selectCurrentTab(manager, catalogRef.current, selectedTabId);
        const subscribed = await manager.waitForSubscription(
          owner,
          request.signal,
        );
        if (!subscribed || request.signal?.aborted) return null;
        const afterWaitOptions = latest.current;
        const afterWaitOwner = resolveOwnerForTab(
          catalogRef.current,
          afterWaitOptions.selectedTabId,
        );
        if (
          afterWaitOptions.selectedTabId !== selectedTabId ||
          afterWaitOptions.selectedTabGeneration !== selectedTabGeneration ||
          afterWaitOwner?.ownerId !== owner.ownerId ||
          afterWaitOwner.ownerGenerationId !== owner.ownerGenerationId
        ) {
          return null;
        }
      }

      const { signal: _signal, ...detailRequest } = request;
      const result = await manager.requestSessionDetail(detailRequest);
      const latestOptions = latest.current;
      const latestOwner = resolveOwnerForTab(
        catalogRef.current,
        latestOptions.selectedTabId,
      );
      if (
        latestOptions.selectedTabId !== selectedTabId ||
        latestOptions.selectedTabGeneration !== selectedTabGeneration ||
        latestOwner?.ownerId !== owner.ownerId ||
        latestOwner.ownerGenerationId !== owner.ownerGenerationId ||
        result.handle.ownerId !== owner.ownerId ||
        result.handle.ownerGenerationId !== owner.ownerGenerationId
      ) {
        return null;
      }

      return {
        operationId: result.operationId,
        ownerId: owner.ownerId,
        ownerGenerationId: owner.ownerGenerationId,
        detail: parseRelaySessionDetail(result.content, request),
      };
    },
    [],
  );

  const blockDetailScopeKey = managerRef.current?.blockDetailScopeKey ?? null;
  const expectedTabId = options.selectedTabId;
  const expectedTabGeneration = options.selectedTabGeneration;
  const requestBlockDetail = useCallback(
    async (
      request: TranscriptBlockDetailRequest,
    ): Promise<TranscriptBlockDetailResponse> => {
      const current = latest.current;
      const manager = managerRef.current;
      if (
        current.selectedTabId !== expectedTabId ||
        current.selectedTabGeneration !== expectedTabGeneration ||
        manager?.blockDetailScopeKey !== blockDetailScopeKey
      ) {
        throw new Error("Tool detail selection changed.");
      }
      const owner = resolveOwnerForTab(
        catalogRef.current,
        current.selectedTabId,
      );
      if (
        !current.enabled ||
        !manager ||
        !owner ||
        !manager.isSubscribedTo(owner) ||
        !owner.capabilities.some(
          (capability) =>
            capability.capabilityId === "transcript.block-detail" &&
            capability.state === "enabled",
        )
      ) {
        throw new Error(
          "Tool details are unavailable. Reconnect or update the session owner.",
        );
      }
      const scopeKey = manager.blockDetailScopeKey;
      const result = await manager.requestBlockDetail(request);
      const next = latest.current;
      const nextOwner = resolveOwnerForTab(
        catalogRef.current,
        next.selectedTabId,
      );
      if (
        !next.enabled ||
        managerRef.current !== manager ||
        manager.blockDetailScopeKey !== scopeKey ||
        next.selectedTabId !== current.selectedTabId ||
        next.selectedTabGeneration !== current.selectedTabGeneration ||
        nextOwner?.ownerId !== owner.ownerId ||
        nextOwner.ownerGenerationId !== owner.ownerGenerationId
      ) {
        throw new Error("Tool detail selection changed.");
      }
      return result;
    },
    [blockDetailScopeKey, expectedTabId, expectedTabGeneration],
  );

  const resync = useCallback((): boolean => {
    const manager = managerRef.current;
    if (!latest.current.enabled || !manager) return false;
    selectCurrentTab(manager, catalogRef.current, latest.current.selectedTabId);
    manager.resync({ refreshOwner: true });
    return true;
  }, []);

  return {
    dispatchCommand,
    requestSessionDetail,
    requestBlockDetail,
    blockDetailScopeKey,
    resync,
  };
}

export async function commitRelayCheckpoint(options: {
  checkpoint: BrowserGatewayOwnerCheckpoint;
  ownerId: string;
  ownerGenerationId: string;
  sourceEventPaint?: RelaySourceEventPaintMarker;
  projectors: Map<string, RelaySnapshotProjector>;
  interactionCache: Map<string, RelayInteractionCacheEntry>;
  hydratedInteractions: Map<string, HydratedRelayInteraction>;
  fetch?: typeof globalThis.fetch;
  isCurrent: () => boolean;
  latest: { current: RelayGatewayConnectionOptions };
  catalog: { current: readonly RelayCatalogOwner[] };
  /** Retry count for card-detail downloads; internal. */
  attempt?: number;
  scheduleRetry?: (callback: () => void, delayMs: number) => void;
}): Promise<void> {
  const current = options.latest.current;
  const owner = resolveOwnerForTab(
    options.catalog.current,
    current.selectedTabId,
  );
  if (
    !owner ||
    owner.ownerId !== options.ownerId ||
    owner.ownerGenerationId !== options.ownerGenerationId
  ) {
    return;
  }
  const key = `${options.ownerId}\u0000${options.ownerGenerationId}`;
  let projector = options.projectors.get(key);
  if (!projector) {
    projector = new RelaySnapshotProjector();
    options.projectors.set(key, projector);
  }
  const interaction = options.checkpoint.ui.interaction;
  const handle = interaction?.detailHandle;
  if (!interaction || !handle) {
    options.hydratedInteractions.delete(key);
    current.commitSnapshot(
      withOwnerQueueCapabilities(projector.project(options.checkpoint), owner),
      current.selectedTabId,
      current.selectedTabGeneration,
      options.sourceEventPaint,
    );
    return;
  }
  const detailIsUsable = detailMatchesCheckpoint(handle, options.checkpoint);
  const hydrated = options.hydratedInteractions.get(key);
  // A question request is immutable for its request ID; only its progress
  // (and so the detail handle) changes, e.g. on every keystroke in an answer.
  // Keep showing the last hydrated question while the new detail loads:
  // committing a question-less snapshot unmounted the card on every update and
  // stole focus from the answer field. Other kinds still wait for the rotated
  // detail so a stale approval is never actionable.
  const reusablePayload =
    detailIsUsable &&
    hydrated?.kind === interaction.kind &&
    hydrated.requestId === interaction.requestId &&
    (hydrated.handleId === handle.handleId || interaction.kind === "question")
      ? hydrated.payload
      : null;
  current.commitSnapshot(
    withOwnerQueueCapabilities(
      projector.project(options.checkpoint, reusablePayload),
      owner,
    ),
    current.selectedTabId,
    current.selectedTabGeneration,
  );
  if (!detailIsUsable) {
    options.hydratedInteractions.delete(key);
    current.setStatus("Relay interaction unavailable — reconnecting…");
    return;
  }
  try {
    const detailKey = [
      handle.helperGenerationId,
      handle.ownerId,
      handle.ownerGenerationId,
      handle.handleId,
    ].join("\u0000");
    let cachedDetail = options.interactionCache.get(detailKey);
    if (!cachedDetail) {
      const pendingDetail = fetchRelayInteractionDetail(
        handle,
        options.fetch ?? globalThis.fetch,
      );
      cachedDetail = { state: "pending", value: pendingDetail };
      options.interactionCache.set(detailKey, cachedDetail);
    }
    let value: unknown;
    if (cachedDetail.state === "pending") {
      try {
        value = await cachedDetail.value;
      } catch (error) {
        if (options.interactionCache.get(detailKey) === cachedDetail) {
          options.interactionCache.delete(detailKey);
        }
        throw error;
      }
      if (options.interactionCache.get(detailKey) === cachedDetail) {
        options.interactionCache.set(detailKey, {
          state: "resolved",
          value,
        });
      }
    } else {
      value = cachedDetail.value;
    }
    const payload = parseRelayInteractionPayload(value, interaction);
    if (!options.isCurrent()) return;
    options.hydratedInteractions.set(key, {
      kind: interaction.kind,
      requestId: interaction.requestId,
      handleId: handle.handleId,
      payload,
    });
    if (!detailMatchesCheckpoint(handle, options.checkpoint)) {
      throw new Error("relay_detail_expired_during_hydration");
    }
    const latest = options.latest.current;
    const latestOwner = resolveOwnerForTab(
      options.catalog.current,
      latest.selectedTabId,
    );
    if (
      latestOwner?.ownerId !== options.ownerId ||
      latestOwner.ownerGenerationId !== options.ownerGenerationId
    ) {
      return;
    }
    latest.commitSnapshot(
      withOwnerQueueCapabilities(
        projector.project(options.checkpoint, payload),
        latestOwner,
      ),
      latest.selectedTabId,
      latest.selectedTabGeneration,
      options.sourceEventPaint,
    );
  } catch {
    if (!options.isCurrent()) return;
    if (!detailMatchesCheckpoint(handle, options.checkpoint)) {
      options.hydratedInteractions.delete(key);
      current.setStatus("Relay interaction unavailable — reconnecting…");
      return;
    }
    // A waiting session publishes nothing further, so a single failed card
    // download would otherwise leave the question or approval invisible.
    // Retry with backoff while this checkpoint is still the latest one.
    const attempt = options.attempt ?? 0;
    if (attempt >= RELAY_INTERACTION_DETAIL_RETRY_LIMIT) {
      current.setStatus("Relay interaction unavailable — use Resync to retry");
      return;
    }
    current.setStatus("Relay interaction unavailable — retrying…");
    const schedule =
      options.scheduleRetry ??
      ((callback: () => void, delayMs: number) => {
        globalThis.setTimeout(callback, delayMs);
      });
    schedule(
      () => {
        if (!options.isCurrent()) return;
        void commitRelayCheckpoint({ ...options, attempt: attempt + 1 });
      },
      RELAY_INTERACTION_DETAIL_RETRY_BASE_MS * 2 ** attempt,
    );
  }
}

const RELAY_INTERACTION_DETAIL_RETRY_LIMIT = 5;
const RELAY_INTERACTION_DETAIL_RETRY_BASE_MS = 500;

export function createRelaySourceEventPaintMarker(
  event: BrowserGatewayOwnerEvent,
): RelaySourceEventPaintMarker | undefined {
  const classification = classifyRelaySourceEvent(event);
  if (!classification) return undefined;
  return {
    correlationId: [
      event.helperGenerationId,
      event.ownerId,
      event.ownerGenerationId,
      event.eventId,
    ]
      .map(encodeURIComponent)
      .join("/"),
    eventId: event.eventId,
    ownerId: event.ownerId,
    ownerGenerationId: event.ownerGenerationId,
    ownerSequence: event.ownerSequence,
    eventKind: event.kind,
    ...classification,
    sourceEventAt: event.emittedAt,
  };
}

function classifyRelaySourceEvent(
  event: BrowserGatewayOwnerEvent,
): Pick<RelaySourceEventPaintMarker, "category" | "latencyClass"> | undefined {
  if (
    event.kind === "transcript.message.appended" ||
    event.kind === "transcript.message.upserted"
  ) {
    const message = (
      event.payload as { message: { error?: unknown; finalMarker?: unknown } }
    ).message;
    if (message.error) return { category: "error", latencyClass: "immediate" };
    if (message.finalMarker) {
      return { category: "completion", latencyClass: "immediate" };
    }
    return { category: "text", latencyClass: "text_progress" };
  }
  if (event.kind === "interaction.updated") {
    const interaction = (
      event.payload as {
        interaction: { kind?: string } | null;
      }
    ).interaction;
    if (interaction?.kind === "approval") {
      return { category: "approval", latencyClass: "immediate" };
    }
    if (interaction?.kind === "question") {
      return { category: "question", latencyClass: "immediate" };
    }
    return undefined;
  }
  if (event.kind === "transcript.block.delta") {
    return { category: "text", latencyClass: "text_progress" };
  }
  if (
    event.kind === "foreground.control.updated" ||
    event.kind === "queue.updated" ||
    event.kind === "todo.updated"
  ) {
    return { category: "progress", latencyClass: "text_progress" };
  }
  return undefined;
}

export function parseRelaySessionDetail(
  content: Uint8Array,
  request: RelaySessionDetailRequest,
): BrowserGatewayDetachedSessionDetail {
  return parseSessionDetail(content, request, "relay");
}

async function fetchRelayInteractionDetail(
  handle: BrowserGatewayDetailHandle,
  fetch: typeof globalThis.fetch,
): Promise<unknown> {
  const query = new URLSearchParams({
    handleId: handle.handleId,
    ownerId: handle.ownerId,
    ownerGenerationId: handle.ownerGenerationId,
  });
  const response = await fetch(`/api/relay/details?${query}`, {
    credentials: "same-origin",
  });
  if (!response.ok) throw new Error(`relay_detail_failed_${response.status}`);
  const content = new Uint8Array(await response.arrayBuffer());
  if (content.byteLength !== handle.byteLength) {
    throw new Error("relay_detail_size_mismatch");
  }
  return JSON.parse(new TextDecoder().decode(content));
}

function detailMatchesCheckpoint(
  handle: BrowserGatewayDetailHandle,
  checkpoint: BrowserGatewayOwnerCheckpoint,
): boolean {
  return (
    handle.kind === "interaction" &&
    handle.helperGenerationId === checkpoint.helperGenerationId &&
    handle.ownerId === checkpoint.ownerId &&
    handle.ownerGenerationId === checkpoint.ownerGenerationId &&
    handle.expiresAt > Date.now()
  );
}

/**
 * The relay checkpoint has no field for owner-level queue features, so read
 * "Interject at next break" support from the owner's catalog capabilities, as
 * the direct snapshot path does with `queueInterjectionAvailable`.
 */
export function withOwnerQueueCapabilities(
  snapshot: GatewaySnapshot,
  owner: RelayCatalogOwner,
): GatewaySnapshot {
  const foreground = snapshot.session.foreground;
  if (
    !foreground ||
    !owner.capabilities.some(
      (capability) =>
        capability.capabilityId === ASK_AGENT_QUEUE_INTERJECT_CAPABILITY &&
        capability.state === "enabled",
    )
  ) {
    return snapshot;
  }
  return {
    ...snapshot,
    session: {
      ...snapshot.session,
      foreground: { ...foreground, queueInterjectionAvailable: true },
    },
  };
}

export function resolveOwnerForTab(
  catalog: readonly RelayCatalogOwner[],
  tabId: string,
): RelayCatalogOwner | undefined {
  if (tabId === BROWSER_GATEWAY_ASK_AGENT_TAB_ID) {
    return catalog.find(
      (owner) => owner.ownerId === BROWSER_GATEWAY_ASK_AGENT_OWNER_ID,
    );
  }
  return catalog.find((owner) => owner.instanceId === tabId);
}

function selectCurrentTab(
  manager: RelayConnectionManager,
  catalog: readonly RelayCatalogOwner[],
  tabId: string,
): void {
  const owner = resolveOwnerForTab(catalog, tabId);
  if (!owner || owner.status !== "connected") return;
  manager.selectOwner({
    ownerId: owner.ownerId,
    ownerGenerationId: owner.ownerGenerationId,
  });
}

function relayStatusLabel(
  status: "connecting" | "connected" | "offline" | "reconnecting" | "closed",
): string {
  switch (status) {
    case "connected":
      return "Connected (relay)";
    case "offline":
      return "Offline — waiting for network…";
    case "reconnecting":
      return "Relay disconnected — retrying…";
    case "closed":
      return "Disconnected";
    case "connecting":
      return "Connecting to relay…";
  }
}
