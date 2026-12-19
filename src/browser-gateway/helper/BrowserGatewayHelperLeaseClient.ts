import type {
  BrowserGatewayCoreOwnerLeaseRegistration,
  BrowserGatewayCoreOwnerRegistrationResponse,
} from "../protocol.js";

import type { ReleaseUpdateState } from "../../updates/releaseUpdateTypes.js";

interface BrowserGatewayHelperLeaseClientOptions {
  helperUrl: string;
  clientId: string;
  clientSharedSecret: string;
  log: (message: string) => void;
  coreOwner?: BrowserGatewayCoreOwnerLeaseRegistration;
  renewIntervalMs?: number;
  renewJitterRatio?: number;
  requestTimeoutMs?: number;
  leaseTtlMs?: number;
  random?: () => number;
  onEffectiveOwnerIdChanged?: (ownerId: string) => void;
  productUpdates?: {
    getSnapshot: () => ReleaseUpdateState;
    onCheckRequested: (request: {
      requestId: string;
      expiresAt: number;
    }) => Promise<ReleaseUpdateState | undefined>;
  };
}

export class BrowserGatewayHelperLeaseClient {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private lifecycleGeneration = 0;
  private readonly renewalControllers = new Set<AbortController>();
  private renewal:
    | { lifecycleGeneration: number; promise: Promise<void> }
    | undefined;
  private effectiveOwnerId: string | undefined;
  private deliveredProductUpdateRequestIds = new Map<string, number>();
  private activeProductUpdateRequestId: string | undefined;
  private activeProductUpdateRequestExpiresAt: number | undefined;
  private completedProductUpdateState: ReleaseUpdateState | undefined;

  constructor(
    private readonly options: BrowserGatewayHelperLeaseClientOptions,
  ) {}

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const lifecycleGeneration = ++this.lifecycleGeneration;
    await this.renewLease(lifecycleGeneration);
    this.scheduleRenewal(lifecycleGeneration);
  }

  async refresh(): Promise<void> {
    if (this.renewal) await this.renewal.promise;
    await this.renewLease();
  }

  getEffectiveOwnerId(): string | undefined {
    return this.effectiveOwnerId;
  }

  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    this.lifecycleGeneration += 1;
    this.deliveredProductUpdateRequestIds.clear();
    this.activeProductUpdateRequestId = undefined;
    this.activeProductUpdateRequestExpiresAt = undefined;
    this.completedProductUpdateState = undefined;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    // A fetch abort cannot undo a heartbeat already being handled by the
    // helper. Drain the bounded renewal before releasing, otherwise that late
    // heartbeat can reconnect the owner after the release has completed.
    if (this.renewal) await this.renewal.promise;
    for (const controller of this.renewalControllers) {
      controller.abort();
    }
    this.renewalControllers.clear();

    const requestTimeoutMs = this.options.requestTimeoutMs ?? 5_000;
    const controller = new AbortController();
    const timeoutError = new Error("browser_gateway_helper_release_timeout");
    let deadlineTimer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      deadlineTimer = setTimeout(() => {
        controller.abort();
        reject(timeoutError);
      }, requestTimeoutMs);
    });
    try {
      await Promise.race([
        fetch(`${this.options.helperUrl}/internal/client/release`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.options.clientSharedSecret}`,
          },
          body: JSON.stringify({
            clientId: this.options.clientId,
            ownerId: this.effectiveOwnerId ?? this.options.coreOwner?.ownerId,
            ownerGenerationId: this.options.coreOwner?.ownerGenerationId,
          }),
          signal: controller.signal,
        }),
        deadline,
      ]);
    } catch (error) {
      this.options.log(
        error === timeoutError
          ? `[browser-gateway-helper] release timed out after ${requestTimeoutMs}ms`
          : `[browser-gateway-helper] release failed: ${String(error)}`,
      );
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }

  dispose(): void {
    // VS Code's Disposable contract is synchronous; stop() bounds the detached
    // release request with requestTimeoutMs and suppresses its failures.
    void this.stop();
  }

  private renewLease(
    lifecycleGeneration = this.lifecycleGeneration,
  ): Promise<void> {
    if (!this.isActiveGeneration(lifecycleGeneration)) {
      return Promise.resolve();
    }
    if (this.renewal?.lifecycleGeneration === lifecycleGeneration) {
      return this.renewal.promise;
    }

    const promise = this.performRenewal(lifecycleGeneration).finally(() => {
      if (this.renewal?.promise === promise) this.renewal = undefined;
    });
    this.renewal = { lifecycleGeneration, promise };
    return promise;
  }

  private async performRenewal(lifecycleGeneration: number): Promise<void> {
    const leaseTtlMs = this.options.leaseTtlMs ?? 30_000;
    const requestTimeoutMs = this.options.requestTimeoutMs ?? 5_000;
    const controller = new AbortController();
    const timeoutError = new Error("browser_gateway_helper_renewal_timeout");
    let deadlineTimer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      deadlineTimer = setTimeout(() => {
        controller.abort();
        reject(timeoutError);
      }, requestTimeoutMs);
    });
    this.renewalControllers.add(controller);
    try {
      const response = await Promise.race([
        fetch(`${this.options.helperUrl}/internal/client/lease`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${this.options.clientSharedSecret}`,
          },
          body: JSON.stringify({
            clientId: this.options.clientId,
            ttlMs: leaseTtlMs,
          }),
          signal: controller.signal,
        }),
        deadline,
      ]);
      if (!response.ok) {
        this.options.log(
          `[browser-gateway-helper] lease refresh failed: ${response.status}`,
        );
        return;
      }
      if (!this.isActiveGeneration(lifecycleGeneration)) return;
      await this.renewCoreOwnerRegistration(
        lifecycleGeneration,
        controller.signal,
        deadline,
      );
    } catch (error) {
      if (this.isActiveGeneration(lifecycleGeneration)) {
        this.options.log(
          error === timeoutError
            ? `[browser-gateway-helper] lease refresh timed out after ${requestTimeoutMs}ms`
            : `[browser-gateway-helper] lease refresh error: ${String(error)}`,
        );
      }
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
      this.renewalControllers.delete(controller);
    }
  }

  private scheduleRenewal(lifecycleGeneration: number): void {
    if (!this.isActiveGeneration(lifecycleGeneration) || this.timer) return;
    const renewIntervalMs = this.options.renewIntervalMs ?? 10_000;
    const jitterRatio = Math.max(
      0,
      Math.min(this.options.renewJitterRatio ?? 0.1, 1),
    );
    const random = this.options.random ?? Math.random;
    const jitterMultiplier = 1 + (random() * 2 - 1) * jitterRatio;
    const delayMs = Math.max(0, Math.round(renewIntervalMs * jitterMultiplier));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.renewLease(lifecycleGeneration).finally(() => {
        this.scheduleRenewal(lifecycleGeneration);
      });
    }, delayMs);
  }

  private async renewCoreOwnerRegistration(
    lifecycleGeneration: number,
    signal: AbortSignal,
    deadline: Promise<never>,
  ): Promise<void> {
    const owner = this.options.coreOwner;
    if (!owner || !this.isActiveGeneration(lifecycleGeneration)) return;
    const currentOwner = await this.postCoreOwnerHeartbeat(
      owner,
      signal,
      deadline,
    );
    if (currentOwner || !this.isActiveGeneration(lifecycleGeneration)) return;
    await this.postCoreOwnerRegistration(owner, signal, deadline);
  }

  private isActiveGeneration(lifecycleGeneration: number): boolean {
    return this.running && lifecycleGeneration === this.lifecycleGeneration;
  }

  private async postCoreOwnerHeartbeat(
    owner: BrowserGatewayCoreOwnerLeaseRegistration,
    signal: AbortSignal,
    deadline: Promise<never>,
  ): Promise<boolean> {
    const lifecycleGeneration = this.lifecycleGeneration;
    const response = await Promise.race([
      fetch(`${this.options.helperUrl}/internal/core-owners/heartbeat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.options.clientSharedSecret}`,
        },
        body: JSON.stringify({
          ownerId: this.effectiveOwnerId ?? owner.ownerId,
          ownerGenerationId: owner.ownerGenerationId,
          capabilities: owner.capabilities,
          memoryRuntime: owner.memoryRuntime,
          ...this.getProductUpdateSnapshotFields(),
        }),
        signal,
      }),
      deadline,
    ]);
    if (response.status === 404) return false;
    if (!response.ok) {
      this.options.log(
        `[browser-gateway-helper] core owner heartbeat failed: ${response.status}`,
      );
    }
    if (!response.ok) return false;
    try {
      const body = (await Promise.race([response.json(), deadline])) as {
        productUpdatesSupported?: boolean;
        productUpdateRequest?: { requestId?: unknown; expiresAt?: unknown };
      };
      if (!this.isActiveGeneration(lifecycleGeneration)) return true;
      const request = body.productUpdateRequest;
      const requestId = request?.requestId;
      const expiresAt = request?.expiresAt;
      if (body.productUpdatesSupported === true && !request) {
        this.activeProductUpdateRequestId = undefined;
        this.activeProductUpdateRequestExpiresAt = undefined;
        this.completedProductUpdateState = undefined;
      }
      if (
        this.options.productUpdates &&
        body.productUpdatesSupported === true &&
        typeof requestId === "string" &&
        requestId.trim() &&
        typeof expiresAt === "number" &&
        Number.isFinite(expiresAt) &&
        expiresAt > Date.now() &&
        !this.deliveredProductUpdateRequestIds.has(requestId)
      ) {
        this.queueProductUpdateCheck({ requestId, expiresAt });
      }
    } catch {
      // Older helpers return no request payload. The owner lease remains valid.
    }
    return true;
  }

  private queueProductUpdateCheck(request: {
    requestId: string;
    expiresAt: number;
  }): void {
    const productUpdates = this.options.productUpdates;
    if (!productUpdates) return;
    this.deliveredProductUpdateRequestIds.set(
      request.requestId,
      request.expiresAt,
    );
    const generation = this.lifecycleGeneration;
    setTimeout(() => {
      const ownerId = this.effectiveOwnerId ?? this.options.coreOwner?.ownerId;
      if (
        !this.isActiveGeneration(generation) ||
        request.expiresAt <= Date.now()
      )
        return;
      void productUpdates
        .onCheckRequested(request)
        .then(async (state) => {
          if (
            !state ||
            !this.isActiveGeneration(generation) ||
            request.expiresAt <= Date.now() ||
            ownerId !==
              (this.effectiveOwnerId ?? this.options.coreOwner?.ownerId)
          )
            return;
          this.activeProductUpdateRequestId = request.requestId;
          this.activeProductUpdateRequestExpiresAt = request.expiresAt;
          this.completedProductUpdateState = state;
          await this.refresh();
        })
        .catch((error: unknown) => {
          this.options.log(
            `[browser-gateway-helper] product update check callback failed: ${String(error)}`,
          );
        });
    });
  }

  private getProductUpdateSnapshotFields(): {
    productUpdatesSupported?: boolean;
    productUpdate?: { state: ReleaseUpdateState; requestId?: string };
  } {
    const now = Date.now();
    for (const [
      requestId,
      expiresAt,
    ] of this.deliveredProductUpdateRequestIds) {
      if (expiresAt <= now)
        this.deliveredProductUpdateRequestIds.delete(requestId);
    }
    if (
      this.activeProductUpdateRequestExpiresAt &&
      this.activeProductUpdateRequestExpiresAt <= now
    ) {
      this.activeProductUpdateRequestId = undefined;
      this.activeProductUpdateRequestExpiresAt = undefined;
      this.completedProductUpdateState = undefined;
    }
    const productUpdates = this.options.productUpdates;
    if (!productUpdates) return {};
    return {
      productUpdatesSupported: true,
      productUpdate: {
        state: this.completedProductUpdateState ?? productUpdates.getSnapshot(),
        ...(this.activeProductUpdateRequestId
          ? { requestId: this.activeProductUpdateRequestId }
          : {}),
      },
    };
  }

  private async postCoreOwnerRegistration(
    owner: BrowserGatewayCoreOwnerLeaseRegistration,
    signal: AbortSignal,
    deadline: Promise<never>,
  ): Promise<void> {
    const lifecycleGeneration = this.lifecycleGeneration;
    const response = await Promise.race([
      fetch(`${this.options.helperUrl}/internal/core-owners/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.options.clientSharedSecret}`,
        },
        body: JSON.stringify({
          ...owner,
          ...this.getProductUpdateSnapshotFields(),
        }),
        signal,
      }),
      deadline,
    ]);
    if (!response.ok) {
      this.options.log(
        `[browser-gateway-helper] core owner registration failed: ${response.status}`,
      );
      return;
    }
    try {
      const body = (await Promise.race([
        response.json(),
        deadline,
      ])) as BrowserGatewayCoreOwnerRegistrationResponse;
      if (!this.isActiveGeneration(lifecycleGeneration)) return;
      if (
        body.productUpdatesSupported === true &&
        body.productUpdateRequest &&
        typeof body.productUpdateRequest.requestId === "string" &&
        typeof body.productUpdateRequest.expiresAt === "number" &&
        body.productUpdateRequest.expiresAt > Date.now() &&
        this.options.productUpdates &&
        !this.deliveredProductUpdateRequestIds.has(
          body.productUpdateRequest.requestId,
        )
      ) {
        this.queueProductUpdateCheck(body.productUpdateRequest);
      }
      if (
        body.ok === true &&
        typeof body.effectiveOwnerId === "string" &&
        body.effectiveOwnerId.trim()
      ) {
        const effectiveOwnerId = body.effectiveOwnerId.trim();
        if (effectiveOwnerId !== this.effectiveOwnerId) {
          this.effectiveOwnerId = effectiveOwnerId;
          this.activeProductUpdateRequestId = undefined;
          this.activeProductUpdateRequestExpiresAt = undefined;
          this.completedProductUpdateState = undefined;
          this.options.onEffectiveOwnerIdChanged?.(effectiveOwnerId);
        }
      }
    } catch {
      // Older helpers omit collision metadata; continue with the requested ID.
    }
  }
}
